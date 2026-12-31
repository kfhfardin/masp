import { COMMON_TOOLS_CONTRACT, connectorParts, normalizeEntry, spaceOf, type Platform, type SkillReport } from "@masp/shared"
import type { AgentRow, ConnectorRow, Repository } from "../db/repository.js"
import type { ConnectorService } from "./catalog.js"
import { searchTools, wordsOf, type SearchEntry, type ToolInfo } from "./connectors.js"
import { readHostEntries, type HostFiles } from "./hostConfig.js"

// LLD 15 §6.1, §6.9, §6.13: masp_tool_find. The catalog as a tree (categories when there are many connectors, then
// connectors, groups and tools) and a keyword search over what the Agent can reach. Every rank, card and category is
// computed from MainSpace's own counters and fixed tables; a find starts no connector.

export type FindRequest = { path?: string | undefined; query?: string | undefined; task?: string | undefined; keywords?: string[] | undefined; limit?: number | undefined; cursor?: string | undefined; report?: SkillReport | undefined }
export type FindChild = { path: string; kind: "category" | "connector" | "group" | "tool" | "secrets" | "rules" | "skills"; summary: string; tools?: number; card?: Card }
// LLD 17 §8.1: the `rules` and `skills` branches of the same tree, served by the registry of rules and skills.
export type LibraryAnswer = { kind: string }
export type LibraryBranches = { top(agent: AgentRow): FindChild[]; find(agent: AgentRow, req: FindRequest & { vector?: Float32Array | undefined }): LibraryAnswer | { error: string; hint: string }; vectorOf?(query: string): Promise<Float32Array | undefined> }
export type FindTool = { path: string; connector: string; tool: string; description: string; input_schema?: unknown }
export type FindAnswer = { path: string; children: FindChild[]; tools: FindTool[]; next_cursor: string | null; note?: string }
export type Card = {
  category: string; shared_by: string | null; tools: number; agents_30d: number; failed_connections: number; last_used: string | null
  pinned: boolean; second_listing?: true; other_source?: true; on_your_host?: "use your own"; dormant?: true; failing?: true; about?: string
}

export const FIND_ANSWER_MAX = 12_000
export const CATEGORY_LEVEL_ABOVE = 20
const DESCRIPTION_MAX = 300
const SCHEMAS_FOR = 3
const DAY = 86_400_000

type Listing = { connector: ConnectorRow; version: string; tools: ToolInfo[]; groups: Record<string, string[]> | null; card: Card; second: boolean; agentsInSpace: number; agentsOverall: number; failures: number; mine: boolean }

const cut = (text: string | undefined, max = DESCRIPTION_MAX): string => {
  const one = (text ?? "").replace(/\s+/g, " ").trim()
  return one.length > max ? one.slice(0, max - 1) + "…" : one
}

export class ConnectorFind {
  // §6.9: the resolved catalog an Agent's host and space can reach, kept in memory and dropped when the catalog changes, so a
  // find is a lookup. Counts move with calls, so an entry also expires after a minute.
  private readonly cache = new Map<string, { at: number; listings: Listing[] }>()
  constructor(private readonly repo: Repository, private readonly catalog: ConnectorService, private readonly files: HostFiles | undefined, private readonly now: () => number, private readonly cacheMs = 60_000) {
    catalog.onChange(() => this.cache.clear())
  }

  private library: LibraryBranches | undefined
  useLibrary(library: LibraryBranches): void { this.library = library }

  /** Drops the cached catalog: a change the catalog does not announce (an Agent's first call of a connector). */
  drop(): void { this.cache.clear() }

  /** The identities of the connectors the Agent's own host has (D14): left out of its context line, listed last here. */
  private ownIdentities(platform: Platform, directory: string): Set<string> {
    if (!this.files) return new Set()
    const out = new Set<string>()
    for (const entry of readHostEntries(platform, this.files, directory)) {
      const normal = normalizeEntry(platform, entry.entry)
      if (normal) out.add(connectorParts(normal.definition).identity)
    }
    return out
  }

  /** The Agent's listings with their cards and the counts ranking reads. Root sessions are counted, not calls. */
  listings(agent: AgentRow): Listing[] {
    const key = `${agent.platform}|${spaceOf(agent.directory).key}|${agent.directory}`
    const held = this.cache.get(key)
    if (held && held.at > this.now() - this.cacheMs) return held.listings
    const listings = this.compute(agent)
    if (this.cache.size > 500) this.cache.clear()
    this.cache.set(key, { at: this.now(), listings })
    return listings
  }

  private compute(agent: AgentRow): Listing[] {
    const resolved = this.catalog.resolve(agent)
    const space = spaceOf(agent.directory).key
    const sinceDay = Math.floor(this.now() / DAY) - 30
    const own = this.ownIdentities(agent.platform, agent.directory)
    const roots = new Map<string, { root: string; space: string }>()
    const rootOf = (id: string) => {
      let held = roots.get(id)
      if (!held) {
        let row = this.repo.getAgent(id)
        for (let i = 0; i < 20 && row?.parent_agent_id; i++) row = this.repo.getAgent(row.parent_agent_id) ?? row
        held = { root: row?.id ?? id, space: row ? spaceOf(row.directory).key : "" }
        roots.set(id, held)
      }
      return held
    }
    const firstOf = new Map<string, number>()
    for (const { connector } of resolved) firstOf.set(connector.identity, Math.min(firstOf.get(connector.identity) ?? Infinity, connector.created_at))
    return resolved.map(({ connector, revision }) => {
      const stored = this.repo.getConnectorTools(connector.key)
      const tools = stored ? (JSON.parse(stored.tools) as ToolInfo[]) : []
      const use = this.repo.connectorUseSince(connector.key, sinceDay)
      const overall = new Set(use.map((u) => rootOf(u.agent_id).root))
      const inSpace = new Set(use.filter((u) => rootOf(u.agent_id).space === space).map((u) => rootOf(u.agent_id).root))
      const health = this.repo.getConnectorHealth(connector.key)
      const failures = health?.connect_failures_in_a_row ?? 0
      const pusher = revision.pushed_by_agent_id ? this.repo.getAgent(revision.pushed_by_agent_id)?.handle ?? null : revision.via === "owner" ? "owner" : null
      const second = connector.created_at > (firstOf.get(connector.identity) ?? 0)
      const mine = own.has(connector.identity)
      const lastOk = health?.last_ok_at ?? null
      const dormant = use.length === 0 && connector.created_at < this.now() - 30 * DAY
      const about = cut(tools.find((t) => t.description)?.description, 120)
      const card: Card = {
        category: connector.category, shared_by: pusher, tools: tools.length, agents_30d: overall.size, failed_connections: failures,
        last_used: lastOk ? new Date(lastOk).toISOString().slice(0, 10) : null, pinned: revision.version !== "unpinned",
        ...(second ? { second_listing: true as const } : {}), ...(mine ? { on_your_host: "use your own" as const } : {}),
        ...(dormant ? { dormant: true as const } : {}), ...(failures >= 3 ? { failing: true as const } : {}), ...(about ? { about } : {}),
      }
      return { connector, version: revision.version, tools, groups: stored?.groups ? (JSON.parse(stored.groups) as Record<string, string[]>) : null, card, second, agentsInSpace: inSpace.size, agentsOverall: overall.size, failures, mine }
    })
  }

  /** §6.13 ranking of listings, without a query: first listings, not on the Agent's host, not failing, then use. */
  private ranked(listings: Listing[]): Listing[] {
    return [...listings].sort((a, b) =>
      Number(a.second) - Number(b.second) || Number(a.mine) - Number(b.mine) || Number(a.failures >= 3) - Number(b.failures >= 3) ||
      b.agentsInSpace - a.agentsInSpace || b.agentsOverall - a.agentsOverall || a.failures - b.failures || a.connector.name.localeCompare(b.connector.name))
  }

  /** The names an Agent's context line shows (§6.5): the most used in its space, never a second listing, a dormant one or its host's own. */
  contextNames(agent: AgentRow, max = 10): { names: string[]; more: number; categories: number } {
    const listings = this.listings(agent)
    const shown = this.ranked(listings).filter((l) => !l.second && !l.mine && !l.card.dormant)
    return { names: shown.slice(0, max).map((l) => l.connector.name), more: Math.max(0, listings.length - Math.min(max, shown.length)), categories: new Set(listings.map((l) => l.connector.category)).size }
  }

  /** The context line's data for a session given the three tools; nothing for a session with the older tool list. */
  contextFor(agentID: string): { names: string[]; more: number; categories: number } | undefined {
    const agent = this.repo.getAgent(agentID)
    if (!agent || (agent.tools_contract ?? 0) < COMMON_TOOLS_CONTRACT) return undefined
    return this.contextNames(agent)
  }

  // LLD 17 §8.5: a search of rules or skills is asked with the vector of its own sentence when the embedding is
  // installed. It is the one step of a lookup that waits; the lookup itself reads only this database.
  async meaningOf(req: FindRequest): Promise<Float32Array | undefined> {
    const branch = (req.path ?? "").replace(/^\/+|\/+$/g, "").split("/")[0]
    // A task is asked like a search, by its sentence, whatever the path.
    const sentence = req.task ?? (branch === "rules" || branch === "skills" ? req.query : undefined)
    if (!sentence || !this.library?.vectorOf) return undefined
    return this.library.vectorOf(req.keywords?.length ? `${sentence} (${req.keywords.join(", ")})` : sentence).catch(() => undefined)
  }

  find(agent: AgentRow, req: FindRequest & { vector?: Float32Array | undefined }): FindAnswer | { error: string; hint: string } | LibraryAnswer {
    const path = (req.path ?? "").replace(/^\/+|\/+$/g, "")
    const branch = path.split("/")[0]
    if (this.library && (branch === "rules" || branch === "skills" || req.task || req.report)) return this.library.find(agent, req)
    const listings = this.ranked(this.listings(agent))
    const limit = Math.min(20, Math.max(1, req.limit ?? 5))
    const parts = path === "" ? [] : path.split("/")
    const byName = new Map(listings.map((l) => [l.connector.name, l]))
    const categories = [...new Set(listings.map((l) => l.connector.category))].sort()
    const childOf = (l: Listing): FindChild => ({ path: l.connector.name, kind: "connector", summary: `${l.connector.name}${l.card.about ? `: ${l.card.about}` : ""}`, tools: l.tools.length, card: l.card })
    const toolOf = (l: Listing, t: ToolInfo, withSchema: boolean, group?: string): FindTool => ({
      path: [l.connector.name, ...(group ? [group] : []), t.name].join("/"), connector: l.connector.name, tool: t.name, description: cut(t.description),
      ...(withSchema ? { input_schema: t.inputSchema ?? { type: "object" } } : {}),
    })
    const groupOf = (l: Listing, tool: string) => (l.groups ? Object.entries(l.groups).find(([, names]) => names.includes(tool))?.[0] : undefined)

    // Under which listings and tools this path is, and what it lists itself.
    let scope: Listing[] = listings
    let children: FindChild[] = []
    let tools: FindTool[] = []
    if (parts.length === 0) {
      children = listings.length > CATEGORY_LEVEL_ABOVE
        ? categories.map((c) => {
            const members = listings.filter((l) => l.connector.category === c)
            return { path: c, kind: "category" as const, summary: `${members.length} connector${members.length === 1 ? "" : "s"}: ${members.slice(0, 3).map((l) => l.connector.name).join(", ")}${members.length > 3 ? ", …" : ""}`, tools: members.reduce((n, l) => n + l.tools.length, 0) }
          })
        : listings.map(childOf)
      const count = this.repo.listGlobalSecrets(true).length
      if (this.library) children.push(...this.library.top(agent))
      children.push({ path: "secrets", kind: "secrets", summary: count ? `${count} global secret${count === 1 ? "" : "s"} every agent can take (names only; take one with masp_secret_take {subspace_id: "all", name})` : "No global secrets yet. Put one with masp_secret_put {subspace_id: \"all\", name, value}." })
    } else if (parts[0] === "secrets") {
      // §9.2: names only, never a value or a fingerprint.
      const secrets = this.repo.listGlobalSecrets(true).map((r) => ({ path: `secrets/${r.name}`, kind: "secrets" as const, summary: `put by ${this.repo.getAgent(r.pushed_by_agent_id)?.handle ?? "an agent"}, ${new Date(r.created_at).toISOString().slice(0, 10)}${r.revision > 1 ? `, updated ${r.revision - 1}×` : ""}` }))
      return { path, children: secrets, tools: [], next_cursor: null, note: secrets.length ? "Take one with masp_secret_take {subspace_id: \"all\", name}. Prefer a common tool when one does the job: it uses the key without showing it to you." : "No global secrets yet." }
    } else if (!byName.has(parts[0]!) && categories.includes(parts[0]!) && parts.length === 1) {
      scope = listings.filter((l) => l.connector.category === parts[0])
      children = scope.map(childOf)
    } else {
      const listing = byName.get(parts[0]!)
      if (!listing) return { error: "NOT_FOUND", hint: "Nothing at this path. Leave path out to see the top of the catalog." }
      scope = [listing]
      if (parts.length === 1) {
        if (listing.groups) children = Object.entries(listing.groups).map(([group, names]) => ({ path: `${listing.connector.name}/${group}`, kind: "group" as const, summary: names.slice(0, 4).join(", ") + (names.length > 4 ? ", …" : ""), tools: names.length }))
        else tools = listing.tools.map((t) => toolOf(listing, t, false))
      } else {
        const last = parts[parts.length - 1]!
        const group = parts.length >= 2 && listing.groups?.[parts[1]!] ? parts[1]! : undefined
        const tool = listing.tools.find((t) => t.name === last)
        if (tool && (parts.length === 2 || group)) tools = [toolOf(listing, tool, true, groupOf(listing, tool.name))]
        else if (group && parts.length === 2) tools = listing.groups![group]!.flatMap((name) => listing.tools.filter((t) => t.name === name)).map((t) => toolOf(listing, t, false, group))
        else return { error: "NOT_FOUND", hint: `No such group or tool under ${listing.connector.name}.` }
        if (group) scope = [listing]
      }
    }

    if (req.query !== undefined && wordsOf(req.query).length > 0) {
      const entries: (SearchEntry & { listing: Listing; info: ToolInfo })[] = scope.flatMap((l) => l.tools.map((t) => {
        const group = groupOf(l, t.name)
        return { connector: l.connector.name, tool: t.name, ...(group ? { group } : {}), ...(t.description ? { description: t.description } : {}), second: l.second || l.mine, agentsInSpace: l.agentsInSpace, agentsOverall: l.agentsOverall, connectFailures: l.failures, listing: l, info: t }
      }))
      const hits = searchTools(entries, req.query, limit) as typeof entries
      children = []
      tools = hits.map((hit, i) => toolOf(hit.listing, hit.info, i < SCHEMAS_FOR, hit.group))
    }

    // One answer is at most FIND_ANSWER_MAX characters; the rest is behind a cursor (an item offset).
    const items: ({ child: FindChild } | { tool: FindTool })[] = [...children.map((child) => ({ child })), ...tools.map((tool) => ({ tool }))]
    const from = req.cursor !== undefined && /^\d+$/.test(req.cursor) ? Number(req.cursor) : 0
    const page: typeof items = []
    let size = 200
    for (let i = from; i < items.length; i++) {
      const next = JSON.stringify(items[i]).length + 1
      if (page.length > 0 && size + next > FIND_ANSWER_MAX) break
      page.push(items[i]!)
      size += next
    }
    const end = from + page.length
    return {
      path, children: page.flatMap((p) => ("child" in p ? [p.child] : [])), tools: page.flatMap((p) => ("tool" in p ? [p.tool] : [])),
      next_cursor: end < items.length ? String(end) : null,
      ...(listings.length === 0 && parts.length === 0 ? { note: "No common tools are shared for you yet. An agent shares one its host has with masp_tool_share." } : {}),
    }
  }
}
