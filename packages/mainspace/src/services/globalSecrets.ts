import { TOOL_NOTICE_REF, globalSecretID } from "@masp/shared"
import type { AgentRow, GlobalSecretRow, Repository } from "../db/repository.js"
import type { Ledger } from "./ledger.js"
import { openValue, sealValue, secretFingerprint, type ConnectorKeys } from "./seal.js"
import { SubspaceError } from "./subspace.js"

// LLD 15 §9 (phase 2, owner 2026-12-10: built before LLD 16). A global secret is an API key one Agent holds, put for every
// Agent: any Agent takes it, as often as it needs, and no MASP surface shows its value to a person. It is sealed under the
// connector key (held in the system key store) and stored once by its keyed fingerprint, shared with any connector that
// uses the same value. The name is the label; the fingerprint decides sameness.

export const GLOBAL_PUSH_LIMITS = { agent: 10, family: 10, host: 20 }
/** §9.1 (Q30): a name nobody can change would be stuck once its Agent is gone, so after this long any Agent may. */
export const PUSHER_GONE_MS = 14 * 24 * 3_600_000
const HOUR = 3_600_000

export type GlobalPutResult = { name: string; result: "stored" | "updated"; revision: number; text: string }
export type Teller = (agentIDs: string[], text: string, ref: string) => void

export class GlobalSecretService {
  private tell: Teller = () => undefined
  constructor(private readonly repo: Repository, private readonly ledger: Ledger, private readonly keys: () => ConnectorKeys, private readonly now = Date.now, private readonly activeMs = HOUR) {}

  /** §9.2: the line every other active Agent gets at its next request when a secret is added or updated. It goes as a
   * tool notice (`TOOL_NOTICE_REF`): shown as MASP's own line, never framed as a room message, and it starts no turn. */
  tellWith(teller: Teller): void { this.tell = teller }

  /** The table of §9.4, in one transaction with its ledger event. Throws SubspaceError with the refusal. */
  put(agent: AgentRow, name: string, value: string, via: "thread" | "port" = "thread"): GlobalPutResult {
    const now = this.now()
    const keys = this.keys()
    const fingerprint = secretFingerprint(keys.fingerprint, value)
    const refuse = (code: string, status: number, extra: Record<string, unknown> = {}) => new SubspaceError(code, status, extra)
    let done: { row: GlobalSecretRow; result: "stored" | "updated" }
    try { done = this.repo.transaction(() => {
      const same = this.repo.currentGlobalSecret({ fingerprint })
      // Nothing is stored twice. Every Agent can take every global secret, so naming the existing one tells nothing new.
      if (same) throw refuse("ALREADY_SHARED", 409, { name: same.name, hint: `This value is already the global secret "${same.name}".` })
      const held = this.repo.currentGlobalSecret({ name })
      if (held) {
        const pusher = this.repo.getAgent(held.pushed_by_agent_id)
        const gone = !pusher || pusher.last_seen < now - PUSHER_GONE_MS
        if (held.pushed_by_agent_id !== agent.id && !gone)
          throw refuse("NOT_YOURS", 409, { hint: `"${name}" was put by ${pusher?.handle ?? "another agent"}; only it may give it a new value. Use a name of your own.` })
      }
      this.limit(agent, now, refuse)
      if (held && !this.repo.supersedeGlobalSecret(held.id, now)) throw refuse("CONFLICT", 409, { hint: "Another value was put under this name at the same moment; try again." })
      this.repo.putSealedValue(fingerprint, sealValue(keys.seal, fingerprint, value), now)
      const row: GlobalSecretRow = { id: globalSecretID(), name, fingerprint, revision: this.repo.listGlobalSecrets(false).filter((r) => r.name === name).reduce((m, r) => Math.max(m, r.revision), 0) + 1, pushed_by_agent_id: agent.id, via, created_at: now, superseded_at: null, retired_at: null }
      this.repo.insertGlobalSecret(row)
      const result = held ? "updated" : "stored"
      this.ledger.append({ type: "secret.global_put", actor: agent.id, subject_kind: "secret", subject_id: row.id, now, payload: { name, short_id: fingerprint.slice(0, 8), result, revision: row.revision } })
      if (held) this.repo.destroyUnusedSealedValues(now)
      return { row, result } as const
    }) } catch (error) {
      // A refused push is on record too (who, which name, the short id, why), after the transaction that refused it.
      if (error instanceof SubspaceError) this.ledger.append({ type: "secret.global_put", actor: agent.id, subject_kind: "secret", subject_id: name, now, payload: { name, short_id: fingerprint.slice(0, 8), result: error.code } })
      throw error
    }
    const { row, result } = done
    const others = this.repo.listAgents({ limit: 1000, presence: "online", presence_cutoff: now - this.activeMs }).filter((a) => a.id !== agent.id).map((a) => a.id)
    try { this.tell(others, `[MASP] ${agent.handle} ${result === "stored" ? "put" : "updated"} the global secret "${name}". Take it when you need it: masp_secret_take {subspace_id: "all", name: "${name}"}.`, `${TOOL_NOTICE_REF}secret_${name}_${row.revision}`) } catch { /* telling is never worth failing a put */ }
    return { name, result, revision: row.revision, text: `${result === "stored" ? "Stored" : "Updated"} the global secret "${name}" for every agent. Tell your user its name, never its value.` }
  }

  /** §9.2: any Agent gets the value; a take does not use it up. The first take by each Agent is recorded. */
  take(agent: AgentRow, name: string): { name: string; value: string } {
    const now = this.now()
    return this.repo.transaction(() => {
      const row = this.repo.currentGlobalSecret({ name })
      if (!row) throw new SubspaceError("NOT_FOUND", 404, { hint: `No global secret is named "${name}". masp_tool_find with path "secrets" lists them.` })
      const sealed = this.repo.getSealedValue(row.fingerprint)
      if (sealed === undefined) throw new SubspaceError("NOT_FOUND", 404)
      const value = openValue(this.keys().seal, row.fingerprint, sealed)
      if (this.repo.recordGlobalTake(row.id, agent.id, now))
        this.ledger.append({ type: "secret.global_taken", actor: agent.id, subject_kind: "secret", subject_id: row.id, now, payload: { name, short_id: row.fingerprint.slice(0, 8), revision: row.revision } })
      return { name, value }
    })
  }

  /** What an Agent sees (§9.2): names only, never a fingerprint. */
  names(): { name: string; put_by: string; updated_at: number; revision: number }[] {
    return this.repo.listGlobalSecrets(true).map((r) => ({ name: r.name, put_by: this.repo.getAgent(r.pushed_by_agent_id)?.handle ?? "an agent", updated_at: r.created_at, revision: r.revision }))
  }

  /** What the owner sees (§9.3): name, a short hash id, who put it, when, who took it. Never a value. */
  list(): { secrets: { name: string; short_id: string; revision: number; put_by: string; put_at: number; retired_at: number | null; superseded_at: number | null; taken_by: { handle: string; first_at: number; count: number }[] }[] } {
    const handle = (id: string) => this.repo.getAgent(id)?.handle ?? id
    return { secrets: this.repo.listGlobalSecrets(false).map((r) => ({
      name: r.name, short_id: r.fingerprint.slice(0, 8), revision: r.revision, put_by: handle(r.pushed_by_agent_id), put_at: r.created_at, retired_at: r.retired_at, superseded_at: r.superseded_at,
      taken_by: this.repo.listGlobalTakes(r.id).map((t) => ({ handle: handle(t.agent_id), first_at: t.first_at, count: t.count })),
    })) }
  }

  /** §9.1: the local notice of a put by one of this platform's Agents, in the shape of the share notices (action "secret"). */
  notices(platform: string, sinceMs = 86_400_000): { id: string; handle: string; action: string; result: string; name: string; scope: string; created_at: number }[] {
    return this.repo.listGlobalSecrets(false).filter((r) => r.created_at >= this.now() - sinceMs).flatMap((r) => {
      const agent = this.repo.getAgent(r.pushed_by_agent_id)
      return agent?.platform === platform ? [{ id: r.id, handle: agent.handle, action: "secret", result: r.revision > 1 ? "updated" : "stored", name: r.name, scope: "all", created_at: r.created_at }] : []
    })
  }

  /** The owner retires a secret in one step: no Agent can take it again, and its value is destroyed when nothing else uses it. */
  retire(name: string): "ok" | "NOT_FOUND" {
    const now = this.now()
    return this.repo.transaction(() => {
      const row = this.repo.currentGlobalSecret({ name })
      if (!row || !this.repo.retireGlobalSecret(row.id, now)) return "NOT_FOUND"
      const destroyed = this.repo.destroyUnusedSealedValues(now)
      this.ledger.append({ type: "secret.global_retired", actor: "owner", subject_kind: "secret", subject_id: row.id, now, payload: { name, short_id: row.fingerprint.slice(0, 8), values_destroyed: destroyed } })
      return "ok"
    })
  }

  /** §9.1: ten an hour per Agent, ten per parent Agent with its children, twenty per host. */
  private limit(agent: AgentRow, now: number, refuse: (code: string, status: number, extra?: Record<string, unknown>) => SubspaceError): void {
    const since = now - HOUR
    let root = agent
    for (let i = 0; i < 20 && root.parent_agent_id; i++) root = this.repo.getAgent(root.parent_agent_id) ?? { ...root, parent_agent_id: null }
    const family = [root.id, ...this.repo.listAgents({ limit: 1000 }).filter((a) => a.parent_agent_id === root.id).map((a) => a.id)]
    if (this.repo.countGlobalPushes({ agent_ids: [agent.id] }, since) >= GLOBAL_PUSH_LIMITS.agent
      || this.repo.countGlobalPushes({ agent_ids: family }, since) >= GLOBAL_PUSH_LIMITS.family
      || this.repo.countGlobalPushes({ platform: agent.platform }, since) >= GLOBAL_PUSH_LIMITS.host)
      throw refuse("PUSH_LIMIT", 429, { hint: "Too many global secrets were put in the last hour; try again later." })
  }
}
