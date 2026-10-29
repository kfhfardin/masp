import { RegisterRequest } from "@masp/shared"
import { isAgentRecord, type AdapterStore, type AgentRecord, type Json } from "@masp/adapter-core"
import type { StorageLike } from "./types.js"

const AGENTS = "agents/"
const PENDING = "pending/"
const BACKFILL_DONE = "backfillDone"

// AdapterStore over OpenCode's per-plugin ctx.storage. The plugin is long-lived, so the activity throttle
// state can stay in memory.
export class PluginStore implements AdapterStore {
  private readonly lastReported = new Map<string, number>()

  constructor(private readonly storage: StorageLike) {}

  async getAgent(sessionID: string): Promise<AgentRecord | undefined> {
    const v = await this.storage.get(AGENTS + sessionID)
    return isAgentRecord(v) ? v : undefined
  }

  setAgent(sessionID: string, rec: AgentRecord): Promise<void> {
    this.byAgent.set(rec.agentID, sessionID)
    return this.storage.set(AGENTS + sessionID, { agentID: rec.agentID, registeredAt: rec.registeredAt, ...(rec.meta ? { meta: rec.meta } : {}) })
  }

  // Box 6 Part 1: which of this plugin's sessions is an agent (dispatches arrive by agent id). Filled by setAgent
  // and, for records written before this process started, by one scan of agents/ on first miss.
  private readonly byAgent = new Map<string, string>()
  private scanned = false
  async findSession(agentID: string): Promise<string | undefined> {
    const hit = this.byAgent.get(agentID)
    if (hit || this.scanned) return hit
    this.scanned = true
    let after: string | undefined
    do {
      const page = await this.storage.scan({ prefix: AGENTS, after, limit: 100 })
      for (const { key, value } of page.entries) if (isAgentRecord(value)) this.byAgent.set(value.agentID, key.slice(AGENTS.length))
      after = page.next
    } while (after)
    return this.byAgent.get(agentID)
  }

  async getPending(sessionID: string): Promise<RegisterRequest | undefined> {
    const v = await this.storage.get(PENDING + sessionID)
    const parsed = RegisterRequest.safeParse(v)
    return parsed.success ? parsed.data : undefined
  }

  setPending(sessionID: string, req: RegisterRequest): Promise<void> {
    return this.storage.set(PENDING + sessionID, req as unknown as Json)
  }

  removePending(sessionID: string): Promise<void> {
    return this.storage.remove(PENDING + sessionID)
  }

  async scanPending(): Promise<RegisterRequest[]> {
    const out: RegisterRequest[] = []
    let after: string | undefined
    do {
      const page = await this.storage.scan({ prefix: PENDING, after, limit: 100 })
      for (const { value } of page.entries) {
        const parsed = RegisterRequest.safeParse(value)
        if (parsed.success) out.push(parsed.data)
      }
      after = page.next
    } while (after)
    return out
  }

  async getLastReported(sessionID: string): Promise<number | undefined> {
    return this.lastReported.get(sessionID)
  }

  async setLastReported(sessionID: string, at: number | undefined): Promise<void> {
    if (at === undefined) this.lastReported.delete(sessionID)
    else this.lastReported.set(sessionID, at)
  }

  setBackfillDone(at: number, count: number): Promise<void> {
    return this.storage.set(BACKFILL_DONE, { at, count })
  }
}
