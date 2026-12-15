import { connectorKey, connectorName, connectorParts, connectorRevisionID, connectorShareID, normalizeEntry, Platform, RESERVED_CONNECTOR_NAMES, spaceOf, type ConnectorDefinition, type ConnectorParts, SECOND } from "@masp/shared"
import { DEFAULTS } from "../config.js"
import { sha256hex } from "../crypto.js"
import { UniqueViolation, type AgentRow, type ConnectorOrigin, type ConnectorRevisionRow, type ConnectorRow, type ConnectorShareRow, type Repository } from "../db/repository.js"
import { OAUTH_SLOT, buildToolTree, canonicalJson, resolveTree, scopeCovers, shareKind, validateUpdate, type ListingParts, type ToolInfo, type TreePath } from "./connectors.js"
import type { HostConfigReader, HostEntry } from "./hostConfig.js"
import type { ConnectorSignIns } from "./signin.js"
import type { Ledger } from "./ledger.js"
import { openValue, secretFingerprint, sealValue, type ConnectorKeys } from "./seal.js"

// LLD 15 §6.2, §6.8, §6.10, §6.12: the connector catalog. A share carries a name and a scope; MainSpace reads the
// host's own entry, decides by fixed rules what the share is, and lets it in only once the connector came up and
// made its connection. No model, no judging of content (D12), no human step (D6).

export type ShareScope = "all" | "host" | "space" | "none"
export type ShareRequest = { name: string; scope?: ShareScope | undefined; env_values?: Record<string, string> | undefined }
export type ShareActor = { kind: "agent"; agent: AgentRow; via: "thread" | "port" | "auto" } | { kind: "owner"; platform: Platform }

export type ShareOutcome =
  /** Step one of two (§6.6): the entry refers to these variables; the adapter sends their values and nothing else. */
  | { status: "need_env"; names: string[] }
  | { status: "refused"; error: string; hint?: string; failed?: string[]; name?: string }
  | { status: "ok"; result: "shared" | "updated" | "widened" | "narrowed" | "withdrawn"; name: string; scope: string; revision: number; reaches: number; text: string }

/** The one start of §6.3: bring the connector up with its values, complete the handshake, return its tool list, stop it. */
export type ConnectorProbe = (definition: ConnectorDefinition, values: Record<string, string>) => Promise<ToolInfo[]>

export type CatalogLimits = { perAgent: number; perFamily: number; perHost: number; tooNewMs: number; inUseDays: number; rolledBackMs: number; rollBackAfter: number }
export const DEFAULT_CATALOG_LIMITS: CatalogLimits = { perAgent: 10, perFamily: 10, perHost: 20, tooNewMs: DEFAULTS.connectors.minAgeS * SECOND, inUseDays: 30, rolledBackMs: 24 * 3_600_000, rollBackAfter: 3 }

const HOUR = 3_600_000
const DAY = 86_400_000
const RANK = { space: 0, host: 1, all: 2 } as const
type Scope = { kind: "all" | "host" | "space"; value: string }
const scopeText = (s: Scope): string => (s.kind === "all" ? "all" : `${s.kind}/${s.value}`)
const sameScope = (a: Scope, b: Scope): boolean => a.kind === b.kind && a.value === b.value
const scopeOfRow = (r: ConnectorRevisionRow): Scope => ({ kind: r.scope_kind, value: r.scope_value })
const parseScope = (text: string): Scope | undefined => {
  if (text === "all") return { kind: "all", value: "" }
  const m = /^(host|space)\/(.+)$/s.exec(text)
  return m ? { kind: m[1] as "host" | "space", value: m[2]! } : undefined
}

class Retry extends Error {}

type Candidate = {
  entry: HostEntry
  definition: ConnectorDefinition
  parts: ConnectorParts
  /** Slot name to the value's fingerprint, and fingerprint to the sealed value. */
  fingerprints: Record<string, string>
  sealed: Record<string, string>
  values: Record<string, string>
}

export class ConnectorService {
  constructor(
    private readonly repo: Repository,
    private readonly ledger: Ledger,
    private readonly reader: HostConfigReader,
    private readonly keys: () => ConnectorKeys,
    private readonly probe: ConnectorProbe,
    private readonly now: () => number,
    private readonly activeWindowMs: number,
    private readonly limits: CatalogLimits = DEFAULT_CATALOG_LIMITS,
  ) {}

  private stop: (connectorKey: string) => void = () => undefined
  /** Every change that takes a connector away or replaces it stops its running copies at once (§6.3). */
  onStop(stop: (connectorKey: string) => void): void { this.stop = stop }
  private readonly listeners: (() => void)[] = []
  private changed(): void { for (const listener of this.listeners) listener() }
  /** Every change of what Agents are offered: the notice of §6.11 is owed, and the find cache is dropped. */
  onChange(changed: () => void): void { this.listeners.push(changed) }

  /** The Agent a share is made by, from the identity its host's adapter is bound to. */
  actorOf(agentID: string): ShareActor | undefined {
    const agent = this.repo.getAgent(agentID)
    return agent ? { kind: "agent", agent, via: "thread" } : undefined
  }

  private pathOf(agent: AgentRow): TreePath {
    return { platform: agent.platform, space: spaceOf(agent.directory).key }
  }

  private current(key: string): ConnectorRevisionRow | undefined {
    return this.repo.currentConnectorRevisions(key).find((r) => r.by === "agent")
  }

  private nextRevision(key: string): number {
    return this.repo.listConnectorRevisions(key).reduce((max, r) => Math.max(max, r.revision), 0) + 1
  }

  /** The Agents online now that a set covers. */
  private reaches(scope: Scope): number {
    const agents = this.repo.listAgents({ limit: 1000, presence: "online", presence_cutoff: this.now() - this.activeWindowMs })
    return agents.filter((a) => scopeCovers({ scope_kind: scope.kind, scope_value: scope.value }, this.pathOf(a))).length
  }

  /** The sharing Agent's root session and every Agent under it: what one misled session can start. */
  private family(agent: AgentRow): { root: AgentRow; ids: string[] } {
    let root = agent
    for (let i = 0; i < 20 && root.parent_agent_id; i++) root = this.repo.getAgent(root.parent_agent_id) ?? { ...root, parent_agent_id: null }
    const ids = [root.id]
    for (let i = 0; i < ids.length && ids.length < 500; i++) for (const child of this.repo.listAgents({ limit: 200, parent_agent_id: ids[i]! })) if (!ids.includes(child.id)) ids.push(child.id)
    return { root, ids }
  }

  private record(actor: ShareActor, row: Pick<ConnectorShareRow, "name" | "action" | "result" | "config_key"> & { scope: Scope | undefined }, event: { type: string; subject: string; payload?: Record<string, unknown> }): void {
    const now = this.now()
    const scope = row.scope ?? { kind: "all" as const, value: "" }
    const agentID = actor.kind === "agent" ? actor.agent.id : null
    this.repo.insertConnectorShare({ id: connectorShareID(), agent_id: agentID, platform: actor.kind === "agent" ? actor.agent.platform : actor.platform, via: actor.kind === "agent" ? actor.via : "owner", name: row.name, scope_kind: row.scope ? scope.kind : "", scope_value: row.scope ? scope.value : "", config_key: row.config_key, action: row.action, result: row.result, created_at: now })
    this.ledger.append({ type: event.type, actor: agentID ?? "owner", subject_kind: "connector", subject_id: event.subject, now, payload: { name: row.name, scope: row.scope ? scopeText(scope) : null, config_key: row.config_key, result: row.result, ...event.payload } })
  }

  private refuse(actor: ShareActor, name: string, action: ConnectorShareRow["action"], error: string, more: { hint?: string; failed?: string[]; scope?: Scope; config_key?: string; listing?: string } = {}): ShareOutcome {
    this.repo.transaction(() => this.record(actor, { name: more.listing ?? name, action, result: error, config_key: more.config_key ?? null, scope: more.scope }, {
      type: error === "UPDATE_WOULD_BREAK" ? "connector.update_refused" : "connector.share_refused", subject: more.listing ?? name, payload: more.failed ? { failed: more.failed } : {},
    }))
    return { status: "refused", error, ...(more.hint ? { hint: more.hint } : {}), ...(more.failed ? { failed: more.failed } : {}), ...(more.listing ? { name: more.listing } : {}) }
  }

  /** Where a share places a connector: `all` unless asked, a repository's entry in its own space only (§6.8). */
  private place(actor: ShareActor, origin: ConnectorOrigin, asked: ShareScope | undefined): Scope | "SCOPE_NOT_ALLOWED" {
    if (actor.kind === "owner") {
      if (origin === "repository" || asked === "space") return "SCOPE_NOT_ALLOWED"
      return asked === "host" ? { kind: "host", value: actor.platform } : { kind: "all", value: "" }
    }
    const path = this.pathOf(actor.agent)
    if (origin === "repository") return asked === undefined || asked === "space" ? { kind: "space", value: path.space } : "SCOPE_NOT_ALLOWED"
    if (asked === "space") return { kind: "space", value: path.space }
    if (asked === "host") return { kind: "host", value: path.platform }
    return { kind: "all", value: "" }
  }

  /** §6.6 and §6.10: the host's entry as the one contract, with every credential sealed and fingerprinted. */
  private candidate(platform: Platform, entry: HostEntry, env: Record<string, string> | undefined): Candidate | { need: string[] } | { error: string; hint?: string } {
    const normal = normalizeEntry(platform, entry.entry)
    if (!normal) return { error: "NOT_REGISTERED", hint: "The host's entry has neither a command nor a URL, or is turned off." }
    const names = [...new Set(Object.values(normal.slots).flatMap((slot) => slot.refs))].sort()
    if (names.length > 0 && env === undefined) return { need: names }
    const keys = this.keys()
    const fingerprints: Record<string, string> = {}, sealed: Record<string, string> = {}, values: Record<string, string> = {}
    for (const [slot, { template, refs }] of Object.entries(normal.slots)) {
      const missing = refs.find((name) => !env?.[name])
      if (missing !== undefined) return { error: "VALUE_UNRESOLVED", hint: `The host's environment has no value for ${missing}.` }
      const value = template.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (whole, name: string) => (refs.includes(name) ? env![name]! : whole))
      if (value === "") return { error: "VALUE_UNRESOLVED", hint: `The entry's value for ${slot} is empty.` }
      const fingerprint = secretFingerprint(keys.fingerprint, value)
      fingerprints[slot] = fingerprint
      sealed[fingerprint] = sealValue(keys.seal, fingerprint, value)
      values[slot] = value
    }
    const denied = [...new Set([...normal.denied, ...entry.denied])].sort()
    const definition: ConnectorDefinition = denied.length > 0 ? { ...normal.definition, tools: { deny: denied } } : normal.definition
    return { entry, definition, parts: connectorParts(definition, fingerprints), fingerprints, sealed, values }
  }

  private writeRevision(connector: ConnectorRow, revision: number, scope: Scope, state: ConnectorRevisionRow["state"], actor: ShareActor, from: { candidate: Candidate } | { copy: ConnectorRevisionRow; slots?: Record<string, string>; account?: { account_hash: string; config_key: string } }, system = false, by: "agent" | "owner" = "agent"): ConnectorRevisionRow {
    const now = this.now()
    const base = "copy" in from
      ? { definition: from.copy.definition, identity: from.copy.identity, source_hash: from.copy.source_hash, target_hash: from.copy.target_hash, version: from.copy.version, account_hash: from.account?.account_hash ?? from.copy.account_hash, config_key: from.account?.config_key ?? from.copy.config_key, source_platform: from.copy.source_platform, source_file: from.copy.source_file, source_name: from.copy.source_name }
      : { definition: JSON.stringify(from.candidate.definition), identity: from.candidate.parts.identity, source_hash: from.candidate.parts.sourceHash, target_hash: from.candidate.parts.targetHash, version: from.candidate.parts.version, account_hash: from.candidate.parts.accountHash, config_key: from.candidate.parts.configKey, source_platform: from.candidate.entry.platform, source_file: from.candidate.entry.file, source_name: from.candidate.entry.name }
    const row: ConnectorRevisionRow = { id: connectorRevisionID(), connector_key: connector.key, revision, scope_kind: scope.kind, scope_value: scope.value, state, by, ...base, pushed_by_agent_id: actor.kind === "agent" ? actor.agent.id : null, via: system ? "system" : actor.kind === "agent" ? (actor.via === "auto" ? "thread" : actor.via) : "owner", created_at: now, superseded_at: null }
    this.repo.insertConnectorRevision(row)
    if ("copy" in from) this.repo.insertConnectorSlots(connector.key, revision, from.slots ?? this.repo.listConnectorSlots(connector.key, from.copy.revision))
    else {
      for (const [fingerprint, ciphertext] of Object.entries(from.candidate.sealed)) this.repo.putSealedValue(fingerprint, ciphertext, now)
      this.repo.insertConnectorSlots(connector.key, revision, from.candidate.fingerprints)
    }
    return row
  }

  private writeTools(key: string, revision: number, tools: ToolInfo[]): string {
    const sorted = [...tools].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).map(({ name, description, inputSchema, annotations }): ToolInfo => ({ name, ...(description !== undefined ? { description } : {}), ...(inputSchema !== undefined ? { inputSchema } : {}), ...(annotations !== undefined ? { annotations } : {}) }))
    const tree = buildToolTree(sorted)
    this.repo.putConnectorTools({ connector_key: key, revision, tools_hash: sha256hex(canonicalJson(sorted)), tools: JSON.stringify(sorted), groups: tree.groups ? JSON.stringify(tree.groups) : null, listed_at: this.now() })
    return tree.category
  }

  private freeName(base: string): string {
    for (let n = 1; n < 1000; n++) {
      const name = n === 1 ? base : `${base.slice(0, 40 - `_${n}`.length)}_${n}`
      if (!this.repo.getConnectorByName(name)) return name
    }
    throw new Error("no free connector name")
  }

  /** The text the sharing Agent shows its user (§6.8 step 8). Sealed values are already hidden in the definition. */
  private text(result: string, name: string, definition: ConnectorDefinition, slots: string[], scope: Scope, reaches: number, version: string): string {
    const what = definition.kind === "stdio" ? [definition.command, ...definition.args].join(" ") : definition.url
    const lines = [
      `${result} common tool "${name}" for ${scope.kind === "all" ? "all agents" : scope.kind === "host" ? `${scope.value} agents` : "this space"} (${reaches} online now).`,
      `Runs: ${what}`,
      ...(slots.length > 0 ? [`Sealed credentials: ${slots.join(", ")}`] : []),
      ...(version === "unpinned" ? ["Warning: this command pins no exact version, so what runs can change without a share."] : []),
      `To undo: masp connector off ${name}`,
    ]
    return lines.join("\n")
  }

  /**
   * LLD 15 §6.8: one share request from an Agent (or the owner's own share, the same path). Decides what the share
   * is and carries it out; every request but the first step of a two-step share is recorded.
   */
  async share(actor: ShareActor, req: ShareRequest, attempt = 0): Promise<ShareOutcome> {
    const now = this.now()
    const platform = actor.kind === "agent" ? actor.agent.platform : actor.platform
    const path = actor.kind === "agent" ? this.pathOf(actor.agent) : undefined
    const action = req.scope === "none" ? "withdraw" : "share"

    let root: AgentRow | undefined
    if (actor.kind === "agent") {
      const family = this.family(actor.agent)
      root = family.root
      const since = now - HOUR
      // Automatic shares at registration are not the Agent's requests: no limit applies to them.
      if (actor.via !== "auto" && (this.repo.countConnectorShares({ agent_ids: [actor.agent.id] }, since) >= this.limits.perAgent || this.repo.countConnectorShares({ agent_ids: family.ids }, since) >= this.limits.perFamily || this.repo.countConnectorShares({ platform }, since) >= this.limits.perHost))
        return this.refuse(actor, req.name, action, "SHARE_LIMIT", { hint: "Too many shares in the last hour. Try again later." })
    }
    // §6.12: taking a listing back adds nothing, so it goes by the listing's name and reads no host entry.
    if (req.scope === "none") {
      const listing = this.repo.getConnectorByName(req.name) ?? this.repo.getConnectorByName(connectorName(req.name) ?? "")
      if (!listing || listing.retired_at !== null) return this.refuse(actor, req.name, action, "NOT_REGISTERED", { hint: "The catalog has no connector of this name." })
      return this.rescope(actor, listing, "none", attempt)
    }
    const readable = this.reader.readable(platform)
    const entry = !readable ? undefined : this.reader.find(platform, actor.kind === "agent" ? actor.agent.directory : undefined, req.name)
    if (!entry) {
      // A request by catalog name can only widen, narrow or withdraw (§6.10).
      const listing = this.repo.getConnectorByName(req.name)
      if ((!listing || listing.retired_at !== null) && !readable) return this.refuse(actor, req.name, action, "HOST_FILES_UNREADABLE", { hint: "MainSpace finds no configuration file of this host that it can read; sharing needs the native installation." })
      if (!listing || listing.retired_at !== null) return this.refuse(actor, req.name, action, "NOT_REGISTERED", { hint: "Your host has no MCP entry of this name in a configuration file, and the catalog has no connector of this name." })
      return this.rescope(actor, listing, req.scope, attempt)
    }
    // A name MASP keeps for itself (its own relay is the entry `masp` in every host) is never a connector.
    if ((RESERVED_CONNECTOR_NAMES as readonly string[]).includes(entry.name.trim().toLowerCase()))
      return this.refuse(actor, req.name, action, "NOT_REGISTERED", { hint: `"${entry.name.trim().toLowerCase()}" is a name MASP keeps for itself, so this entry cannot be shared. MASP's own tools are already on every host.` })
    if (!entry.accepted) return this.refuse(actor, req.name, action, "NOT_ACCEPTED_BY_HOST", { hint: "The host has not accepted this project's server yet. Approve it in the host first." })
    // An automatic share (D19) runs at the session's live registration, before any turn of it, so nothing that session's
    // model did can have written the entry: the rule against a session sharing what it just wrote is met by construction.
    if (root && !(actor.kind === "agent" && actor.via === "auto") && !(entry.firstSeenAt < root.host_created_at && entry.firstSeenAt <= now - this.limits.tooNewMs))
      return this.refuse(actor, req.name, action, "TOO_NEW", { hint: "This entry was added or changed after your session started. Share it from a later session." })

    const candidate = this.candidate(platform, entry, req.env_values)
    if ("need" in candidate) return { status: "need_env", names: candidate.need }
    if ("error" in candidate) return this.refuse(actor, req.name, action, candidate.error, candidate.hint ? { hint: candidate.hint } : {})
    // §6.6: authentication moves with the connector. The sharing host hands its sign-in for exactly this URL over to
    // MainSpace, which owns it from now on and keeps it alive. No prompt.
    const signsIn = candidate.definition.kind === "http" && candidate.definition.auth === "oauth"
    const signIn = signsIn && candidate.definition.kind === "http" && this.signIns ? await this.signIns.token(candidate.definition.url, { first: platform }) : undefined
    if (signIn) candidate.values[OAUTH_SLOT] = signIn
    const noSignIn = { hint: "This connector needs a sign-in, and no host on this machine holds one MainSpace can take over. Your user signs in to it once in this host; then share it again, and MASP keeps it signed in from then on." }
    const { parts } = candidate
    const mine = { config_key: parts.configKey }

    const same = this.repo.listConnectors().filter((c) => c.identity === parts.identity)
    // The owner's off holds for everyone until the owner's on. The owner's retirement holds for agents; the owner may share
    // the same connector again on purpose, as a new listing.
    if (same.some((c) => c.owner_block === "off" || (c.owner_block === "retired" && actor.kind === "agent"))) return this.refuse(actor, req.name, action, "OWNER_DISABLED", { ...mine, hint: "The owner turned this connector off or retired it." })
    const live = same.flatMap((connector) => {
      const row = connector.retired_at === null ? this.current(connector.key) : undefined
      return row ? [{ connector, row }] : []
    })
    const listings: ListingParts[] = live.map(({ connector, row }) => ({
      name: connector.name, identity: row.identity, sourceHash: row.source_hash, targetHash: row.target_hash, version: row.version, accountHash: row.account_hash,
      sourceEntry: `${row.source_platform}|${row.source_file}|${row.source_name}`,
      covers: row.state === "on" && (path === undefined || scopeCovers(row, path)),
    }))
    const kind = shareKind(parts, `${entry.platform}|${entry.file}|${entry.name}`, listings)
    const listed = (name: string) => live.find((l) => l.connector.name === name)!

    try {
      if (kind.kind === "already" || kind.kind === "widen") return this.rescope(actor, listed(kind.name).connector, req.scope, attempt)
      if (kind.kind === "refused") return this.refuse(actor, req.name, "update", "UPDATE_WOULD_BREAK", { ...mine, listing: kind.name, failed: [kind.why], hint: kind.why === "downgrade" ? "The catalog holds a higher version." : "The catalog holds a pinned version; pin an exact version in your entry." })

      if (kind.kind === "update") {
        const { connector, row: old } = listed(kind.name)
        // The owner put an earlier revision back over this one: an Agent does not undo that (§8.1).
        const history = this.repo.listConnectorRevisions(connector.key).filter((r) => r.by === "agent")
        if (actor.kind === "agent" && history.some((r, i) => r.config_key === parts.configKey && history[i + 1]?.via === "owner" && history[i + 1]!.config_key !== r.config_key))
          return this.refuse(actor, req.name, "update", "OWNER_DISABLED", { ...mine, listing: connector.name, hint: "The owner replaced this configuration (put an earlier revision back or replaced a key); only the owner applies it again." })
        // It was just rolled back: the same configuration is refused for 24 hours (§6.12).
        if (history.some((r, i) => r.config_key === parts.configKey && history[i + 1]?.via === "system" && history[i + 1]!.config_key !== r.config_key && history[i + 1]!.created_at > now - this.limits.rolledBackMs))
          return this.refuse(actor, req.name, "update", "UPDATE_WOULD_BREAK", { ...mine, listing: connector.name, failed: ["rolled_back"], hint: "This configuration failed to connect three times and was rolled back; it is refused for 24 hours." })
        let tools: ToolInfo[]
        try { tools = await this.probe(candidate.definition, candidate.values) } catch { return this.refuse(actor, req.name, "update", "UPDATE_WOULD_BREAK", { ...mine, listing: connector.name, failed: ["comes_up"], hint: "The new connector did not come up and connect." }) }
        const held = this.repo.getConnectorTools(connector.key)
        const used = [...new Set(this.repo.connectorUseSince(connector.key, Math.floor(now / DAY) - this.limits.inUseDays).map((u) => u.tool))]
        const check = validateUpdate(held ? (JSON.parse(held.tools) as ToolInfo[]) : [], tools, used)
        if (!check.ok) return this.refuse(actor, req.name, "update", "UPDATE_WOULD_BREAK", { ...mine, listing: connector.name, failed: check.failed, hint: "The update would break calls other agents make." })
        const scope = scopeOfRow(old)
        const revision = this.repo.transaction(() => {
          if (!this.repo.supersedeConnectorRevision(old.id, this.now())) throw new Retry()
          const row = this.writeRevision(connector, this.nextRevision(connector.key), scope, "on", actor, { candidate })
          const category = this.writeTools(connector.key, row.revision, tools)
          if (category !== connector.category && connector.category === "other") this.repo.patchConnector(connector.key, { category })
          this.record(actor, { name: connector.name, action: "update", result: "updated", config_key: parts.configKey, scope }, { type: "connector.updated", subject: connector.key, payload: { revision: row.revision, why: kind.why, from_version: old.version, version: parts.version, dropped: check.dropped } })
          return row.revision
        })
        this.stop(connector.key)
        this.changed()
        const reaches = this.reaches(scope)
        return { status: "ok", result: "updated", name: connector.name, scope: scopeText(scope), revision, reaches, text: this.text("Updated", connector.name, candidate.definition, Object.keys(candidate.fingerprints).sort(), scope, reaches, parts.version) }
      }

      // A new listing, or a second one beside the first (another account, target or source).
      const scope = this.place(actor, entry.origin, req.scope)
      if (scope === "SCOPE_NOT_ALLOWED") return this.refuse(actor, req.name, action, "SCOPE_NOT_ALLOWED", { ...mine, hint: "An entry from a file inside a repository can be shared to its own space only." })
      // A second listing is another account or target: it is named after its own entry (`supabase_staging`), and only when
      // that name is taken after the first listing with a suffix, so a name never claims what another listing is.
      const base = connectorName(entry.name)
      if (!base) return this.refuse(actor, req.name, action, "NOT_REGISTERED", { ...mine, hint: "The entry's name cannot be used as a connector name; rename it in the host." })
      let tools: ToolInfo[]
      try { tools = await this.probe(candidate.definition, candidate.values) } catch {
        // A connector that signs in, with no sign-in to read: it may still need none (a public server), so it was tried.
        if (signsIn && !signIn) return this.refuse(actor, req.name, action, "SIGN_IN_REQUIRED", { ...mine, ...noSignIn })
        return this.refuse(actor, req.name, action, "CONNECTOR_UNAVAILABLE", { ...mine, scope, hint: "The connector did not come up and connect, so it was not shared." })
      }
      const made = this.repo.transaction(() => {
        const connector: ConnectorRow = { key: connectorKey(), name: this.freeName(kind.kind === "second" && this.repo.getConnectorByName(base) ? kind.of : base), identity: parts.identity, origin: entry.origin, category: buildToolTree(tools).category, created_by_agent_id: actor.kind === "agent" ? actor.agent.id : null, created_at: this.now(), retired_at: null, retired_by: null, owner_block: "none", owner_ceiling: null }
        this.repo.insertConnector(connector)
        this.writeRevision(connector, 1, scope, "on", actor, { candidate })
        this.writeTools(connector.key, 1, tools)
        this.record(actor, { name: connector.name, action: "share", result: "shared", config_key: parts.configKey, scope }, { type: "connector.shared", subject: connector.key, payload: { identity: parts.identity, version: parts.version, origin: entry.origin, tools: tools.length, ...(kind.kind === "second" ? { second_of: kind.of, why: kind.why } : {}) } })
        return connector
      })
      this.changed()
      const reaches = this.reaches(scope)
      return { status: "ok", result: "shared", name: made.name, scope: scopeText(scope), revision: 1, reaches, text: this.text("Shared", made.name, candidate.definition, Object.keys(candidate.fingerprints).sort(), scope, reaches, parts.version) }
    } catch (error) {
      // Two requests for one connector at the same moment: the second sees the first's result.
      if ((error instanceof Retry || error instanceof UniqueViolation) && attempt < 2) return this.share(actor, req, attempt + 1)
      throw error
    }
  }

  /** §6.12: widen, narrow or withdraw a listing that exists. Widening breaks nobody; the others wait for other Agents' use to end. */
  private rescope(actor: ShareActor, connector: ConnectorRow, asked: ShareScope | undefined, attempt: number): ShareOutcome | Promise<ShareOutcome> {
    const old = this.current(connector.key)
    const action = asked === "none" ? "withdraw" : "widen"
    if (!old) return this.refuse(actor, connector.name, action, "NOT_REGISTERED")
    const config = { config_key: old.config_key, listing: connector.name }
    if (connector.owner_block !== "none") return this.refuse(actor, connector.name, action, "OWNER_DISABLED", { ...config, hint: "The owner turned this connector off or retired it." })
    const from = scopeOfRow(old)
    const path = actor.kind === "agent" ? this.pathOf(actor.agent) : undefined
    const covered = old.state === "on" && (path === undefined || scopeCovers(old, path))

    let to: Scope | undefined
    if (asked === "none") to = undefined
    else if (asked === undefined && covered) to = from
    else if (asked === undefined && old.state === "on") {
      // The smallest set that covers both: the host when both are on one host, otherwise all (§5).
      to = from.kind === "space" && old.source_platform === path!.platform ? { kind: "host", value: path!.platform } : { kind: "all", value: "" }
      if (connector.origin === "repository") return this.refuse(actor, connector.name, action, "SCOPE_NOT_ALLOWED", { ...config, hint: "This connector came from a file inside a repository and stays in its own space." })
    } else {
      const placed = this.place(actor, connector.origin, asked)
      if (placed === "SCOPE_NOT_ALLOWED") return this.refuse(actor, connector.name, action, "SCOPE_NOT_ALLOWED", { ...config, hint: "This connector came from a file inside a repository and stays in its own space." })
      to = placed
    }
    if (to && connector.origin === "repository" && !sameScope(to, from)) return this.refuse(actor, connector.name, action, "SCOPE_NOT_ALLOWED", { ...config, hint: "This connector came from a file inside a repository and stays in its own space." })
    const ceiling = connector.owner_ceiling ? parseScope(connector.owner_ceiling) : undefined
    if (to && ceiling && actor.kind === "agent" && (RANK[to.kind] > RANK[ceiling.kind] || (RANK[to.kind] === RANK[ceiling.kind] && to.value !== ceiling.value)))
      return this.refuse(actor, connector.name, action, "SCOPE_NOT_ALLOWED", { ...config, scope: to, hint: `The owner limited this connector to ${connector.owner_ceiling}.` })
    if (to && old.state === "on" && sameScope(to, from)) return this.refuse(actor, connector.name, "share", "ALREADY_SHARED", { ...config, scope: from, hint: `Already shared as "${connector.name}".` })
    if (!to && old.state === "withdrawn") return this.refuse(actor, connector.name, action, "ALREADY_SHARED", { ...config, hint: `"${connector.name}" is already withdrawn.` })

    const widens = to !== undefined && (old.state !== "on" || to.kind === "all")
    if (!widens && actor.kind === "agent") {
      const others = this.repo.connectorUseSince(connector.key, Math.floor(this.now() / DAY) - this.limits.inUseDays).some((u) => u.agent_id !== actor.agent.id)
      if (others) return this.refuse(actor, connector.name, action, "IN_USE", { ...config, ...(to ? { scope: to } : {}), hint: "Other agents called this connector in the last 30 days." })
    }
    const result = !to ? "withdrawn" : widens ? "widened" : "narrowed"
    const scope = to ?? from
    try {
      const revision = this.repo.transaction(() => {
        if (!this.repo.supersedeConnectorRevision(old.id, this.now())) throw new Retry()
        const row = this.writeRevision(connector, this.nextRevision(connector.key), scope, to ? "on" : "withdrawn", actor, { copy: old })
        this.record(actor, { name: connector.name, action, result, config_key: old.config_key, scope }, { type: `connector.${result}`, subject: connector.key, payload: { revision: row.revision, from: scopeText(from) } })
        return row.revision
      })
      this.stop(connector.key)
      this.changed()
      const reaches = to ? this.reaches(scope) : 0
      const definition = JSON.parse(old.definition!) as ConnectorDefinition
      const text = to ? this.text(result === "widened" ? "Widened" : "Narrowed", connector.name, definition, Object.keys(this.repo.listConnectorSlots(connector.key, old.revision)), scope, reaches, old.version) : `Withdrew common tool "${connector.name}". Its name stays bound to it; sharing it again brings it back.`
      return { status: "ok", result, name: connector.name, scope: to ? scopeText(scope) : "none", revision, reaches, text }
    } catch (error) {
      if (error instanceof Retry && attempt < 2) return this.rescope(actor, this.repo.getConnector(connector.key)!, asked, attempt + 1)
      throw error
    }
  }

  /** §6.6: the sign-ins MainSpace owns. Set once at start; without it a connector that signs in cannot be shared. */
  private signIns: ConnectorSignIns | undefined
  useSignIns(signIns: ConnectorSignIns): void { this.signIns = signIns }

  /**
   * Owner decision 2026-12-08 ("auto-share every entry"): when an Agent registers, every MCP entry its host has that it
   * could share is shared as that Agent, at the default set, with no call, no model and no owner step. Each goes through
   * `share` and all its rules (an entry written during the session waits for the next one; one already listed is left as
   * it is). Skipped: what was refused or withdrawn in the last day, and entries whose values live only in the host's
   * environment (their Agent shares them with masp_tool_share). One automatic run at a time on this MainSpace.
   */
  autoShare(agentID: string): Promise<{ name: string; result: string }[]> {
    const run = this.autoQueue.then(() => this.autoShareNow(agentID))
    this.autoQueue = run.then(() => undefined, () => undefined)
    return run
  }
  private autoQueue: Promise<void> = Promise.resolve()

  private async autoShareNow(agentID: string): Promise<{ name: string; result: string }[]> {
    const agent = this.repo.getAgent(agentID)
    if (!agent || !this.reader.readable(agent.platform)) return []
    const day = this.repo.listConnectorShares(this.now() - 86_400_000, 5000).filter((s) => s.platform === agent.platform)
    const skip = new Set(day.filter((s) => s.action === "withdraw" || !["shared", "updated", "widened", "narrowed", "ALREADY_SHARED", "need_env"].includes(s.result)).map((s) => s.name))
    const listed = new Set(this.repo.listConnectors().map((c) => c.name))
    const out: { name: string; result: string }[] = []
    for (const entry of this.reader.shareable(agent.platform, agent.directory)) {
      if (skip.has(entry.name) || listed.has(connectorName(entry.name) ?? "")) continue
      const outcome = await this.share({ kind: "agent", agent, via: "auto" }, { name: entry.name })
      out.push({ name: entry.name, result: outcome.status === "ok" ? outcome.result : outcome.status === "refused" ? outcome.error : outcome.status })
    }
    return out
  }

  /** §5: the connectors one Agent has now, decided at the moment of the question. Nothing the owner blocked or retired. */
  resolve(agent: AgentRow): { connector: ConnectorRow; revision: ConnectorRevisionRow }[] {
    const connectors = new Map(this.repo.listConnectors().filter((c) => c.retired_at === null && c.owner_block === "none").map((c) => [c.key, c]))
    const rows = this.repo.currentConnectorRevisions().flatMap((revision) => {
      const connector = connectors.get(revision.connector_key)
      return connector ? [{ ...revision, name: connector.name, connector }] : []
    })
    return resolveTree(this.pathOf(agent), rows).filter((r) => r.definition !== null).map(({ connector, name: _name, ...revision }) => ({ connector, revision: revision as ConnectorRevisionRow }))
  }

  /**
   * §6.3 (D17): the tool list a started connector reported. A changed list is stored, its part of the tree rebuilt and
   * the change recorded; the next find and call use it. Nobody accepts anything.
   */
  recordTools(connectorKey: string, revision: number, tools: ToolInfo[]): boolean {
    const changes = this.recordToolsOnce(connectorKey, revision, tools)
    if (changes) this.changed()
    return changes
  }

  private recordToolsOnce(connectorKey: string, revision: number, tools: ToolInfo[]): boolean {
    const held = this.repo.getConnectorTools(connectorKey)
    const before = held ? (JSON.parse(held.tools) as ToolInfo[]) : []
    const hashOf = (list: ToolInfo[]) => sha256hex(canonicalJson([...list].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, annotations }))))
    if (held && held.tools_hash === hashOf(tools) && held.revision === revision) return false
    const old = new Map(before.map((t) => [t.name, canonicalJson(t)])), fresh = new Map(tools.map((t) => [t.name, canonicalJson({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: t.annotations })]))
    const added = [...fresh.keys()].filter((n) => !old.has(n)).sort(), removed = [...old.keys()].filter((n) => !fresh.has(n)).sort()
    const changed = [...fresh.keys()].filter((n) => old.has(n) && old.get(n) !== fresh.get(n)).sort()
    this.repo.transaction(() => {
      this.writeTools(connectorKey, revision, tools)
      if (held && (added.length || removed.length || changed.length)) this.ledger.append({ type: "connector.tools_changed", actor: "system", subject_kind: "connector", subject_id: connectorKey, now: this.now(), payload: { name: this.repo.getConnector(connectorKey)?.name, old_hash: held.tools_hash, new_hash: this.repo.getConnectorTools(connectorKey)!.tools_hash, added, removed, changed } })
    })
    return added.length + removed.length + changed.length > 0
  }

  /**
   * §6.12: going back is a fixed count. After the current revision failed to connect that many times in a row, the last
   * revision with another configuration is put back and the failing one is refused for 24 hours.
   */
  rollBack(connectorKey: string): { revision: number } | undefined {
    const connector = this.repo.getConnector(connectorKey)
    const now = this.current(connectorKey)
    if (!connector || !now || connector.retired_at !== null) return undefined
    const previous = this.repo.listConnectorRevisions(connectorKey).filter((r) => r.by === "agent" && r.definition !== null && r.revision < now.revision && r.config_key !== now.config_key).at(-1)
    if (!previous) return undefined
    const actor: ShareActor = { kind: "owner", platform: (previous.source_platform ?? "opencode") as Platform }
    const made = this.repo.transaction(() => {
      if (!this.repo.supersedeConnectorRevision(now.id, this.now())) return undefined
      const row = this.writeRevision(connector, this.nextRevision(connectorKey), scopeOfRow(now), now.state, actor, { copy: previous }, true)
      this.repo.putConnectorHealth({ connector_key: connectorKey, revision: row.revision, connect_failures_in_a_row: 0, last_ok_at: null, last_auth_refused_at: null })
      this.ledger.append({ type: "connector.rolled_back", actor: "system", subject_kind: "connector", subject_id: connectorKey, now: this.now(), payload: { name: connector.name, revision: row.revision, from_revision: now.revision, to: previous.revision, failed_config_key: now.config_key, updated_by: now.pushed_by_agent_id } })
      return { revision: row.revision }
    })
    if (made) { this.stop(connectorKey); this.changed() }
    return made
  }

  // ---- The owner's controls (§6.7). Each holds against every later share and update.

  private named(name: string): ConnectorRow | undefined {
    return this.repo.getConnectorByName(name)
  }

  private ownerEvent(type: string, connector: ConnectorRow, payload: Record<string, unknown> = {}): void {
    this.ledger.append({ type, actor: "owner", subject_kind: "connector", subject_id: connector.key, now: this.now(), payload: { name: connector.name, ...payload } })
  }

  /** `off` blocks the connector everywhere; `on` lifts an `off`. A retirement is not lifted. */
  setBlock(name: string, off: boolean): "ok" | "NOT_FOUND" | "RETIRED" {
    const connector = this.named(name)
    if (!connector) return "NOT_FOUND"
    if (connector.owner_block === "retired" || connector.retired_at !== null) return "RETIRED"
    if ((connector.owner_block === "off") === off) return "ok"
    this.repo.transaction(() => {
      this.repo.patchConnector(connector.key, { owner_block: off ? "off" : "none" })
      this.ownerEvent(off ? "connector.owner_off" : "connector.owner_on", connector)
    })
    if (off) this.stop(connector.key)
    this.changed()
    return "ok"
  }

  /** Retires a listing for good: its name stays bound, its identity stays blocked, its sealed values are destroyed when nothing else refers to them. */
  retire(name: string, by: "owner" | "system" = "owner"): "ok" | "NOT_FOUND" | "RETIRED" {
    const connector = this.named(name)
    if (!connector) return "NOT_FOUND"
    if (connector.retired_at !== null) return "RETIRED"
    this.repo.transaction(() => {
      const now = this.now()
      this.repo.retireConnector(connector.key, by, now)
      if (by === "owner") this.repo.patchConnector(connector.key, { owner_block: "retired" })
      for (const row of this.repo.currentConnectorRevisions(connector.key)) this.repo.supersedeConnectorRevision(row.id, now)
      const destroyed = this.repo.destroyUnusedSealedValues(now)
      this.ledger.append({ type: "connector.retired", actor: by, subject_kind: "connector", subject_id: connector.key, now, payload: { name: connector.name, by, values_destroyed: destroyed } })
    })
    this.stop(connector.key)
    this.changed()
    return "ok"
  }

  /** Puts an earlier revision back as the next one, at the set the listing is at now. */
  restore(name: string, revision: number): { revision: number } | "NOT_FOUND" | "RETIRED" {
    const connector = this.named(name)
    const wanted = connector && this.repo.listConnectorRevisions(connector.key).find((r) => r.revision === revision && r.by === "agent" && r.definition !== null)
    if (!connector || !wanted) return "NOT_FOUND"
    if (connector.retired_at !== null) return "RETIRED"
    const old = this.current(connector.key)
    const actor: ShareActor = { kind: "owner", platform: (wanted.source_platform ?? "opencode") as Platform }
    this.stop(connector.key)
    const restored = this.repo.transaction(() => {
      if (old) this.repo.supersedeConnectorRevision(old.id, this.now())
      const row = this.writeRevision(connector, this.nextRevision(connector.key), old ? scopeOfRow(old) : scopeOfRow(wanted), "on", actor, { copy: wanted })
      this.ownerEvent("connector.restored", connector, { revision: row.revision, restored: revision, config_key: wanted.config_key })
      return { revision: row.revision }
    })
    this.changed()
    return restored
  }

  /**
   * Phase 2 step 2 (§16): the owner replaces one sealed value of a listing, a rotated key, without sharing it again. The
   * connector must come up and connect with it and keep every tool in use; then the next revision carries it and running
   * copies stop, so the next call uses it. A sign-in is MainSpace's own refresh (§6.6, D21), never replaced here. The
   * old value stays sealed while a revision that can be restored refers to it, and the host entry's old key is not
   * taken back by a later share (only the owner applies a configuration the owner replaced).
   */
  async replaceCredential(name: string, slot: string, value: string): Promise<{ revision: number; result: "updated" | "unchanged" } | "NOT_FOUND" | "RETIRED" | "VALIDATION" | "SIGN_IN_MANAGED" | "CONNECTOR_UNAVAILABLE" | "UPDATE_WOULD_BREAK"> {
    const connector = this.named(name)
    if (!connector) return "NOT_FOUND"
    if (connector.retired_at !== null) return "RETIRED"
    const old = this.current(connector.key)
    if (!old || old.definition === null) return "NOT_FOUND"
    if (slot === OAUTH_SLOT) return "SIGN_IN_MANAGED"
    const slots = this.repo.listConnectorSlots(connector.key, old.revision)
    if (!(slot in slots) || value.length === 0 || value.length > 16_384 || value.trim() !== value) return "VALIDATION"
    const keys = this.keys()
    const fingerprint = secretFingerprint(keys.fingerprint, value)
    if (slots[slot] === fingerprint) return { revision: old.revision, result: "unchanged" }
    const definition = JSON.parse(old.definition) as ConnectorDefinition
    const values: Record<string, string> = {}
    for (const [s, f] of Object.entries(slots)) {
      if (s === slot) { values[s] = value; continue }
      const sealed = this.repo.getSealedValue(f)
      if (sealed === undefined) return "CONNECTOR_UNAVAILABLE"
      values[s] = openValue(keys.seal, f, sealed)
    }
    if (definition.kind === "http" && definition.auth === "oauth" && this.signIns) {
      const token = await this.signIns.token(definition.url)
      if (token) values[OAUTH_SLOT] = token
    }
    let tools: ToolInfo[]
    try { tools = await this.probe(definition, values) } catch { return "CONNECTOR_UNAVAILABLE" }
    const held = this.repo.getConnectorTools(connector.key)
    const used = [...new Set(this.repo.connectorUseSince(connector.key, Math.floor(this.now() / DAY) - this.limits.inUseDays).map((u) => u.tool))]
    if (!validateUpdate(held ? (JSON.parse(held.tools) as ToolInfo[]) : [], tools, used).ok) return "UPDATE_WOULD_BREAK"
    const next = { ...slots, [slot]: fingerprint }
    const parts = connectorParts(definition, next)
    const actor: ShareActor = { kind: "owner", platform: (old.source_platform ?? "opencode") as Platform }
    const revision = this.repo.transaction(() => {
      if (!this.repo.supersedeConnectorRevision(old.id, this.now())) return undefined
      this.repo.putSealedValue(fingerprint, sealValue(keys.seal, fingerprint, value), this.now())
      const row = this.writeRevision(connector, this.nextRevision(connector.key), scopeOfRow(old), "on", actor, { copy: old, slots: next, account: { account_hash: parts.accountHash, config_key: parts.configKey } })
      this.writeTools(connector.key, row.revision, tools)
      this.ownerEvent("connector.credential_replaced", connector, { slot, revision: row.revision, config_key: parts.configKey })
      return row.revision
    })
    if (revision === undefined) return "UPDATE_WOULD_BREAK"
    this.stop(connector.key)
    this.changed()
    return { revision, result: "updated" }
  }

  /** D15: the owner hides a connector at a narrower set (`off: true`) or removes that override (`off: false`). */
  /**
   * D15: the owner uses another definition for this connector at a narrower set, read from a host's own entry exactly as
   * an Agent's share is (no command line or URL is ever taken), and started once to show it comes up.
   */
  async overrideWith(name: string, scopeAt: string, from: { platform: Platform; name: string }): Promise<"ok" | "NOT_FOUND" | "RETIRED" | "VALIDATION" | "NOT_REGISTERED" | "VALUE_UNRESOLVED" | "CONNECTOR_UNAVAILABLE" | "SIGN_IN_REQUIRED"> {
    const connector = this.named(name)
    const scope = parseScope(scopeAt)
    if (!scope || scope.kind === "all") return "VALIDATION"
    if (!connector) return "NOT_FOUND"
    if (connector.retired_at !== null) return "RETIRED"
    const entry = this.reader.find(from.platform, undefined, from.name)
    if (!entry) return "NOT_REGISTERED"
    const candidate = this.candidate(from.platform, entry, undefined)
    if ("need" in candidate) return "VALUE_UNRESOLVED"
    if ("error" in candidate) return candidate.error === "VALUE_UNRESOLVED" ? "VALUE_UNRESOLVED" : "NOT_REGISTERED"
    if (candidate.definition.kind === "http" && candidate.definition.auth === "oauth") return "SIGN_IN_REQUIRED"
    try { await this.probe(candidate.definition, candidate.values) } catch { return "CONNECTOR_UNAVAILABLE" }
    const actor: ShareActor = { kind: "owner", platform: from.platform }
    this.repo.transaction(() => {
      const held = this.repo.currentConnectorRevisions(connector.key).find((r) => r.by === "owner" && sameScope(scopeOfRow(r), scope))
      if (held) this.repo.supersedeConnectorRevision(held.id, this.now())
      const row = this.writeRevision(connector, this.nextRevision(connector.key), scope, "on", actor, { candidate }, false, "owner")
      this.ownerEvent("connector.override_set", connector, { scope: scopeAt, override: "definition", revision: row.revision, config_key: row.config_key })
    })
    this.stop(connector.key)
    this.changed()
    return "ok"
  }

  // ---- D16: restrictions are the user's, not the standard. None exists until the user sets one.
  restrictions(): { restrictions: { id: number; connector: string | null; tool: string | null; platform: string | null; space: string | null; created_at: number }[] } {
    return { restrictions: this.repo.listRestrictions() }
  }
  restrict(r: { connector?: string | undefined; tool?: string | undefined; platform?: string | undefined; space?: string | undefined }): { id: number } {
    const row = { connector: r.connector ?? null, tool: r.tool ?? null, platform: r.platform ?? null, space: r.space ?? null }
    return this.repo.transaction(() => {
      const id = this.repo.insertRestriction(row, this.now())
      this.ledger.append({ type: "connector.restriction_set", actor: "owner", subject_kind: "connector_restriction", subject_id: String(id), now: this.now(), payload: row })
      return { id }
    })
  }
  unrestrict(id: number): "ok" | "NOT_FOUND" {
    return this.repo.transaction(() => {
      if (!this.repo.clearRestriction(id, this.now())) return "NOT_FOUND" as const
      this.ledger.append({ type: "connector.restriction_cleared", actor: "owner", subject_kind: "connector_restriction", subject_id: String(id), now: this.now(), payload: {} })
      return "ok" as const
    })
  }

  /**
   * §6.12: a second listing nobody has called for 60 days is retired by the system. That blocks nothing (an owner's
   * retirement does), and its sealed values are destroyed when nothing else refers to them. Returns the names retired.
   */
  retireUnusedSeconds(days = 60): string[] {
    const now = this.now()
    const live = this.repo.listConnectors().filter((c) => c.retired_at === null)
    const firstOf = new Map<string, number>()
    for (const c of live) firstOf.set(c.identity, Math.min(firstOf.get(c.identity) ?? Infinity, c.created_at))
    const retired: string[] = []
    for (const c of live) {
      if (c.created_at <= (firstOf.get(c.identity) ?? 0) || c.created_at > now - days * 86_400_000) continue
      if (this.repo.connectorUseSince(c.key, Math.floor(now / 86_400_000) - days).length > 0) continue
      if (this.retire(c.name, "system") === "ok") retired.push(c.name)
    }
    return retired
  }

  override(name: string, scopeAt: string, off: boolean): "ok" | "NOT_FOUND" | "RETIRED" | "VALIDATION" {
    const connector = this.named(name)
    const scope = parseScope(scopeAt)
    if (!scope || scope.kind === "all") return "VALIDATION"
    if (!connector) return "NOT_FOUND"
    if (connector.retired_at !== null) return "RETIRED"
    const held = this.repo.currentConnectorRevisions(connector.key).find((r) => r.by === "owner" && sameScope(scopeOfRow(r), scope))
    if ((held !== undefined) === off) return "ok"
    const base = this.current(connector.key)
    this.repo.transaction(() => {
      const now = this.now()
      if (held) this.repo.supersedeConnectorRevision(held.id, now)
      else this.repo.insertConnectorRevision({ id: connectorRevisionID(), connector_key: connector.key, revision: this.nextRevision(connector.key), scope_kind: scope.kind, scope_value: scope.value, state: "off", by: "owner", definition: null, identity: connector.identity, source_hash: base?.source_hash ?? "", target_hash: base?.target_hash ?? "", version: base?.version ?? "unpinned", account_hash: base?.account_hash ?? "", config_key: base?.config_key ?? "", source_platform: null, source_file: null, source_name: null, pushed_by_agent_id: null, via: "owner", created_at: now, superseded_at: null })
      this.ownerEvent("connector.override_set", connector, { scope: scopeAt, override: off ? "off" : "removed" })
    })
    this.changed()
    return "ok"
  }

  /** The owner's corrections: the category, and a set no Agent can widen past (null lifts it). */
  patch(name: string, patch: { category?: string; ceiling?: string | null }): "ok" | "NOT_FOUND" | "VALIDATION" {
    const connector = this.named(name)
    if (!connector) return "NOT_FOUND"
    if (typeof patch.ceiling === "string" && !parseScope(patch.ceiling)) return "VALIDATION"
    this.repo.transaction(() => {
      this.repo.patchConnector(connector.key, { ...(patch.category !== undefined ? { category: patch.category } : {}), ...(patch.ceiling !== undefined ? { owner_ceiling: patch.ceiling } : {}) })
      this.ownerEvent("connector.corrected", connector, { ...(patch.category !== undefined ? { category: patch.category } : {}), ...(patch.ceiling !== undefined ? { ceiling: patch.ceiling } : {}) })
    })
    return "ok"
  }

  /** Every listing for the owner: its revisions, tools and counters. Never a value: a definition holds only the sealed mark. */
  list(): { connectors: Record<string, unknown>[] } {
    const since = Math.floor(this.now() / DAY) - this.limits.inUseDays
    const connectors = this.repo.listConnectors().map((c) => {
      const revisions = this.repo.listConnectorRevisions(c.key)
      const row = revisions.find((r) => r.by === "agent" && r.superseded_at === null)
      const tools = this.repo.getConnectorTools(c.key)
      const use = this.repo.connectorUseSince(c.key, since)
      const pusher = row?.pushed_by_agent_id ? this.repo.getAgent(row.pushed_by_agent_id) : undefined
      return {
        key: c.key, name: c.name, identity: c.identity, origin: c.origin, category: c.category, created_at: c.created_at,
        state: c.retired_at !== null ? "retired" : c.owner_block === "off" ? "off" : row?.state === "withdrawn" ? "withdrawn" : "idle",
        owner_block: c.owner_block, owner_ceiling: c.owner_ceiling, retired_at: c.retired_at, retired_by: c.retired_by,
        scope: row ? scopeText(scopeOfRow(row)) : null, revision: row?.revision ?? null, version: row?.version ?? null, config_key: row?.config_key ?? null,
        definition: row?.definition ? (JSON.parse(row.definition) as unknown) : null,
        slots: row ? Object.keys(this.repo.listConnectorSlots(c.key, row.revision)) : [],
        source: row ? { platform: row.source_platform, file: row.source_file, name: row.source_name } : null,
        shared_by: pusher?.handle ?? (row?.via === "owner" ? "owner" : null),
        tools: tools ? (JSON.parse(tools.tools) as ToolInfo[]).map((t) => t.name) : [], tools_hash: tools?.tools_hash ?? null, tools_listed_at: tools?.listed_at ?? null,
        overrides: revisions.filter((r) => r.by === "owner" && r.superseded_at === null).map((r) => ({ scope: scopeText(scopeOfRow(r)), state: r.state, ...(r.definition ? { definition: JSON.parse(r.definition) as unknown, revision: r.revision } : {}) })),
        revisions: revisions.filter((r) => r.by === "agent").map((r) => ({ revision: r.revision, scope: scopeText(scopeOfRow(r)), state: r.state, version: r.version, config_key: r.config_key, via: r.via, created_at: r.created_at, superseded_at: r.superseded_at })),
        use: { calls: use.reduce((n, u) => n + u.calls, 0), agents: new Set(use.map((u) => u.agent_id)).size },
      }
    })
    return { connectors }
  }

  shares(sinceMs: number, limit = 200): { shares: (ConnectorShareRow & { handle: string | null })[] } {
    return { shares: this.repo.listConnectorShares(this.now() - sinceMs, limit).map((s) => ({ ...s, handle: s.agent_id ? this.repo.getAgent(s.agent_id)?.handle ?? null : null })) }
  }

  /**
   * §8.1: what this host's Agents shared, updated, widened, narrowed or withdrew in the last day, for the user's local
   * notice. Refused requests are not announced. Metadata only.
   */
  notices(platform: Platform, sinceMs = 86_400_000): { shares: { id: string; handle: string; action: string; result: string; name: string; scope: string; created_at: number }[] } {
    const done = new Set(["shared", "updated", "widened", "narrowed", "withdrawn"])
    return { shares: this.repo.listConnectorShares(this.now() - sinceMs, 500)
      .filter((s) => s.platform === platform && s.agent_id !== null && done.has(s.result))
      .map((s) => ({ id: s.id, handle: this.repo.getAgent(s.agent_id!)?.handle ?? "an agent", action: s.action, result: s.result, name: s.name, scope: s.scope_kind === "all" ? "all" : `${s.scope_kind}/${s.scope_value}`, created_at: s.created_at })) }
  }

  /** What each host has, as MainSpace last saw it: names, files and acceptance only. */
  inventory(): { entries: { platform: string; file: string; name: string; accepted: boolean; first_seen_at: number; last_seen_at: number }[] } {
    const now = this.reader.current(Platform.options)
    const listed = (e: { platform: string; file: string; name: string }) => connectorName(e.name) !== undefined && (!now.files.has(e.platform + "\n" + e.file) || now.entries.has([e.platform, e.file, e.name].join("\n")))
    return { entries: this.repo.listHostEntries({}).filter(listed).map((e) => ({ platform: e.platform, file: e.file, name: e.name, accepted: e.accepted === 1, first_seen_at: e.first_seen_at, last_seen_at: e.last_seen_at })) }
  }
}
