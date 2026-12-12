import { compareVersions, type ConnectorParts } from "@masp/shared"

// LLD 15: the fixed rules of the connector catalog. Everything here is a pure function of records MainSpace
// already holds: no model, no network, no clock. The same input always gives the same result (D12).

export type ToolInfo = {
  name: string
  description?: string
  inputSchema?: unknown
  annotations?: unknown
}

/** A current listing as the share rule sees it. */
export type ListingParts = Pick<ConnectorParts, "identity" | "sourceHash" | "targetHash" | "version" | "accountHash"> & {
  name: string
  /** `platform|file|entry name` the current revision was read from. */
  sourceEntry: string
  /** Whether the sharing Agent is on or under the listing's set. */
  covers: boolean
}

export type ShareKind =
  | { kind: "new" }
  | { kind: "already"; name: string }
  | { kind: "widen"; name: string }
  | { kind: "update"; name: string; why: "version" | "rotation" | "pinned" }
  | { kind: "second"; of: string; why: "account" | "target" | "source" }
  | { kind: "refused"; name: string; why: "downgrade" | "unpinned" }

/**
 * LLD 15 §6.10: what a share is, from the fixed parts of the candidate and of the listings that have its identity.
 * Code from another source or pointed at another target is never an update; another account is one only when the
 * key was rotated in the very host entry the listing came from.
 */
export function shareKind(candidate: ConnectorParts, sourceEntry: string, listings: ListingParts[]): ShareKind {
  const same = listings.filter((listing) => listing.identity === candidate.identity)
  if (same.length === 0) return { kind: "new" }
  const first = same[0]!
  const here = same.filter((listing) => listing.sourceHash === candidate.sourceHash && listing.targetHash === candidate.targetHash)
  if (here.length === 0) {
    return { kind: "second", of: first.name, why: same.some((listing) => listing.sourceHash === candidate.sourceHash) ? "target" : "source" }
  }
  const match = here.find((listing) => listing.accountHash === candidate.accountHash) ?? here.find((listing) => listing.sourceEntry === sourceEntry)
  if (!match) return { kind: "second", of: here[0]!.name, why: "account" }

  const rotated = match.accountHash !== candidate.accountHash
  if (match.version === candidate.version) {
    if (rotated) return { kind: "update", name: match.name, why: "rotation" }
    return match.covers ? { kind: "already", name: match.name } : { kind: "widen", name: match.name }
  }
  if (candidate.version === "unpinned") return { kind: "refused", name: match.name, why: "unpinned" }
  if (match.version === "unpinned") return { kind: "update", name: match.name, why: "pinned" }
  const order = compareVersions(candidate.version, match.version)
  if (order === undefined || order < 0) return { kind: "refused", name: match.name, why: "downgrade" }
  return { kind: "update", name: match.name, why: "version" }
}

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/** Field by field: no new required field, no removed field, no changed type, no removed enum value. */
function schemaBreaks(before: unknown, after: unknown, path: string, out: string[]): void {
  const old = object(before)
  const next = object(after)
  const oldRequired = new Set(list(old.required))
  for (const name of list(next.required)) if (!oldRequired.has(name)) out.push(`${path}${String(name)}: newly required`)
  const nextProperties = object(next.properties)
  for (const [name, was] of Object.entries(object(old.properties))) {
    const at = `${path}${name}`
    if (!(name in nextProperties)) {
      out.push(`${at}: removed`)
      continue
    }
    const now = object(nextProperties[name])
    const oldField = object(was)
    if (JSON.stringify(oldField.type ?? null) !== JSON.stringify(now.type ?? null)) out.push(`${at}: type changed`)
    if (Array.isArray(now.enum)) {
      const allowed = new Set(now.enum.map((value) => JSON.stringify(value)))
      if (!Array.isArray(oldField.enum)) out.push(`${at}: now limited to fixed values`)
      else for (const value of oldField.enum) if (!allowed.has(JSON.stringify(value))) out.push(`${at}: value ${JSON.stringify(value)} removed`)
    }
    if (oldField.properties !== undefined || now.properties !== undefined) schemaBreaks(oldField, now, `${at}.`, out)
  }
}

export type UpdateCheck = {
  ok: boolean
  /** Why the update would break other Agents. Empty when `ok`. */
  failed: string[]
  /** Tools the update drops that nobody called in the window: reported, not fatal. */
  dropped: string[]
}

/**
 * LLD 15 §6.12: the fixed comparisons made before an update replaces a connector. `used` are the tool names
 * `connector_use` shows were called in the last 30 days. That the candidate came up and returned `candidate`
 * is the validation itself and has already happened.
 */
export function validateUpdate(current: ToolInfo[], candidate: ToolInfo[], used: string[]): UpdateCheck {
  const failed: string[] = []
  const dropped: string[] = []
  const next = new Map(candidate.map((tool) => [tool.name, tool]))
  const inUse = new Set(used)
  for (const tool of current) {
    const now = next.get(tool.name)
    if (!now) {
      if (inUse.has(tool.name)) failed.push(`tool ${tool.name}: removed while in use`)
      else dropped.push(tool.name)
      continue
    }
    schemaBreaks(tool.inputSchema, now.inputSchema, `tool ${tool.name}: field `, failed)
  }
  return { ok: failed.length === 0, failed, dropped }
}

const VERBS = new Set(
  "add approve archive assign cancel check clear close comment commit compare copy count create delete describe dismiss download edit enable disable execute export fetch find fork get import insert invoke is list lock merge move navigate open patch post pull push put query read reload remove rename reopen replace reply request reset resolve restart resume retry review run save search select send set show start stop submit sync take trigger unlock update upload upsert validate view wait write".split(" "),
)

const CATEGORY_WORDS: [category: string, words: string[]][] = [
  ["code", "repo repos repository repositories commit commits branch branches pull pr prs issue issues merge diff code build pipeline pipelines workflow workflows release releases deploy deployment deployments error errors trace stacktrace test tests package packages".split(" ")],
  ["data", "query queries sql table tables schema schemas database databases row rows record records collection collections index indexes dataset datasets metric metrics".split(" ")],
  ["web", "browser page pages tab tabs navigate click screenshot url urls crawl scrape search fetch http request".split(" ")],
  ["files", "file files directory directories folder folders path paths read write upload download".split(" ")],
  ["messages", "message messages channel channels thread threads email emails mail chat reply inbox notification notifications".split(" ")],
  ["cloud", "instance instances bucket buckets cluster clusters service services function functions region regions secret secrets resource resources container containers".split(" ")],
  ["documents", "doc docs document documents note notes wiki task tasks ticket tickets project projects board boards comment comments calendar event events".split(" ")],
]

export function wordsOf(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
}

function plural(word: string): string {
  if (word.endsWith("s")) return word
  if (word.endsWith("y") && !/[aeiou]y$/.test(word)) return `${word.slice(0, -1)}ies`
  return `${word}s`
}

export type ToolTree = {
  category: string
  /** Group name to tool names, or null for a connector with too few tools to group. */
  groups: Record<string, string[]> | null
}

/** LLD 15 §6.6: the value slot of a copied sign-in's access token. It is sent as the Authorization header and never stored in a definition. */
export const OAUTH_SLOT = "oauth:access_token"
export const GROUP_THRESHOLD = 12

/**
 * LLD 15 §6.9 and §6.13: the arrangement of one connector's tools, derived from their names by fixed tables.
 * Tools are grouped by the noun in the name; a noun with fewer than two tools goes under `other`.
 * The same list always gives the same tree.
 */
export function buildToolTree(tools: ToolInfo[]): ToolTree {
  const names = tools.map((tool) => tool.name).sort()
  const counts = new Map<string, number>()
  for (const name of names) for (const word of new Set(wordsOf(name))) for (const [category, words] of CATEGORY_WORDS) if (words.includes(word)) counts.set(category, (counts.get(category) ?? 0) + 1)
  let category = "other"
  let best = 0
  for (const [name] of CATEGORY_WORDS) {
    const count = counts.get(name) ?? 0
    if (count > best) [category, best] = [name, count]
  }
  if (names.length <= GROUP_THRESHOLD) return { category, groups: null }

  const byNoun = new Map<string, string[]>()
  for (const name of names) {
    const words = wordsOf(name)
    // A noun that is also a verb (`get_commit`, `create_pull_request`): the last word is the thing acted on.
    const noun = words.find((word) => !VERBS.has(word)) ?? (words.length > 1 ? words[words.length - 1] : undefined)
    const group = noun ? plural(noun) : "other"
    byNoun.set(group, [...(byNoun.get(group) ?? []), name])
  }
  const groups: Record<string, string[]> = {}
  const other: string[] = []
  for (const group of [...byNoun.keys()].sort()) {
    const members = byNoun.get(group)!
    if (group === "other" || members.length < 2) other.push(...members)
    else groups[group] = members
  }
  if (other.length > 0) groups.other = other.sort()
  return { category, groups }
}

export type SearchEntry = {
  connector: string
  tool: string
  group?: string
  description?: string
  /** A second listing of an identity that already has one. */
  second: boolean
  /** Different Agents (by root session) that called the connector from the searching Agent's space, and overall. */
  agentsInSpace: number
  agentsOverall: number
  connectFailures: number
}

/**
 * LLD 15 §6.13: the tools that match a query, in a fixed order. The first listing of an identity comes before
 * any second listing; then the match on names; then how many different Agents use the connector here and
 * overall; then fewer failed connections. Description text adds at most a fifth of a match, so a long
 * description cannot buy a place, and calls are never counted, so one Agent cannot raise a listing.
 */
export function searchTools(entries: SearchEntry[], query: string, limit: number): SearchEntry[] {
  const asked = [...new Set(wordsOf(query))]
  if (asked.length === 0) return []
  const stem = (word: string) => (word.length > 3 && word.endsWith("s") ? word.slice(0, -1) : word)
  const hits = (text: string) => {
    const have = new Set(wordsOf(text).map(stem))
    return asked.filter((word) => have.has(stem(word))).length
  }
  const scored = entries
    .map((entry) => {
      const named = hits(`${entry.connector} ${entry.group ?? ""} ${entry.tool}`)
      const described = hits(entry.description ?? "")
      return { entry, score: named * 4 + Math.min(described, Math.max(1, named)) }
    })
    .filter((item) => item.score > 0)
  scored.sort(
    (a, b) =>
      Number(a.entry.second) - Number(b.entry.second) ||
      b.score - a.score ||
      b.entry.agentsInSpace - a.entry.agentsInSpace ||
      b.entry.agentsOverall - a.entry.agentsOverall ||
      a.entry.connectFailures - b.entry.connectFailures ||
      a.entry.connector.localeCompare(b.entry.connector) ||
      a.entry.tool.localeCompare(b.entry.tool),
  )
  return scored.slice(0, Math.max(0, limit)).map((item) => item.entry)
}

export type SeenTools = Record<string, number>

export type CurrentTool = {
  revision: number
  /** Handle of the Agent that shared or last updated it. */
  by: string
  /** `all agents`, `codex agents`, `this space`. */
  reach: string
  /** Whether this Agent called the connector in the last 30 days: an update is told only to those. */
  called: boolean
}

export const NOTICE_NAMES = 5
export const NOTICE_LINES_PER_DAY = 5

/**
 * LLD 15 §6.11: what an Agent is owed since its last update, as one line, and the set to remember once the line
 * was delivered. Added and removed connectors are told to everyone they concern; an update only to Agents that
 * called it. Something added and removed in between never appears. No text from a connector is in the line.
 */
export function toolChangeNotice(seen: SeenTools, current: Record<string, CurrentTool>, linesToday: number): { line: string | undefined; next: SeenTools } {
  const next: SeenTools = {}
  const added: string[] = []
  const updated: string[] = []
  for (const name of Object.keys(current).sort()) {
    const tool = current[name]!
    next[name] = tool.revision
    if (!(name in seen)) added.push(name)
    else if (seen[name] !== tool.revision && tool.called) updated.push(name)
  }
  const removed = Object.keys(seen)
    .filter((name) => !(name in current))
    .sort()
  const total = added.length + updated.length + removed.length
  if (total === 0) return { line: undefined, next }
  if (linesToday >= NOTICE_LINES_PER_DAY) return { line: `[MASP] ${total} more common-tool change${total === 1 ? "" : "s"} today. masp_tool_find shows the catalog.`, next }

  let left = NOTICE_NAMES
  const part = (label: string, names: string[], detail?: (name: string) => string) => {
    if (names.length === 0 || left === 0) return undefined
    const shown = names.slice(0, left)
    left -= shown.length
    const more = names.length - shown.length
    return `${label}: ${shown.map((name) => (detail ? `${name} (${detail(name)})` : name)).join(", ")}${more > 0 ? ` and ${more} more` : ""}`
  }
  const parts = [
    part(added.length === 1 ? "Common tool added" : "Common tools added", added, (name) => `shared by ${current[name]!.by} for ${current[name]!.reach}`),
    part("updated", updated, (name) => `by ${current[name]!.by}`),
    part("removed", removed),
  ].filter((text): text is string => text !== undefined)
  const first = parts[0]!
  const line = `[MASP] ${first[0]!.toUpperCase()}${first.slice(1)}${parts.slice(1).map((text) => `; ${text}`).join("")}.${added.length > 0 ? " Find its tools with masp_tool_find." : ""}`
  return { line: added.length > 1 ? line.replace("Find its tools", "Find their tools") : line, next }
}

/** One entry of the scope tree: a listing's current row or an owner's override. */
export type TreeRow = {
  name: string
  scope_kind: "all" | "host" | "space"
  scope_value: string
  state: "on" | "off" | "withdrawn"
  by: "agent" | "owner"
}

/** Where an Agent sits: its host and the Box 2 key of its space. */
export type TreePath = { platform: string; space: string }

export function scopeCovers(row: Pick<TreeRow, "scope_kind" | "scope_value">, path: TreePath): boolean {
  if (row.scope_kind === "all") return true
  return row.scope_value === (row.scope_kind === "host" ? path.platform : path.space)
}

const LEVEL = { space: 0, host: 1, all: 2 } as const

/**
 * LLD 15 §5: the connectors one Agent has. For each name the lowest level that holds it decides, as a whole entry: a
 * definition means the Agent has it, `off` or a withdrawal means it does not. At one level the owner's entry decides.
 */
export function resolveTree<T extends TreeRow>(path: TreePath, rows: T[]): T[] {
  const chosen = new Map<string, T>()
  for (const row of rows) {
    if (!scopeCovers(row, path)) continue
    const held = chosen.get(row.name)
    const lower = held === undefined || LEVEL[row.scope_kind] < LEVEL[held.scope_kind] || (LEVEL[row.scope_kind] === LEVEL[held.scope_kind] && row.by === "owner" && held.by !== "owner")
    if (lower) chosen.set(row.name, row)
  }
  return [...chosen.values()].filter((row) => row.state === "on").sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

/** One text for one value, whatever the order of its keys: what every hash of a definition or a tool list is taken over. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]"
  if (value !== null && typeof value === "object") {
    const o = value as Record<string, unknown>
    return "{" + Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => JSON.stringify(k) + ":" + canonicalJson(o[k])).join(",") + "}"
  }
  return JSON.stringify(value) ?? "null"
}

const JSON_TYPE = (value: unknown): string => (value === null ? "null" : Array.isArray(value) ? "array" : typeof value === "number" ? (Number.isInteger(value) ? "integer" : "number") : typeof value)

/**
 * LLD 15 §6.4: a call's arguments against the tool's stored input schema, by fixed comparisons of the top level: the
 * required fields, each given field's type and enum, and no field the schema closes out. Returns what is wrong, in a
 * fixed order; nothing for a schema that says nothing.
 */
export function checkArguments(schema: unknown, args: Record<string, unknown>): string[] {
  const s = object(schema)
  const properties = object(s.properties)
  const issues: string[] = []
  for (const name of Array.isArray(s.required) ? s.required.filter((r): r is string => typeof r === "string") : []) if (args[name] === undefined) issues.push(`${name}: required`)
  for (const name of Object.keys(args).sort()) {
    if (!(name in properties)) {
      if (s.additionalProperties === false) issues.push(`${name}: not a field of this tool`)
      continue
    }
    const p = object(properties[name])
    const got = JSON_TYPE(args[name])
    const types = typeof p.type === "string" ? [p.type] : Array.isArray(p.type) ? p.type.filter((t): t is string => typeof t === "string") : []
    if (types.length > 0 && !types.includes(got) && !(got === "integer" && types.includes("number"))) issues.push(`${name}: expected ${types.join(" or ")}, got ${got}`)
    else if (Array.isArray(p.enum) && !p.enum.some((e) => e === args[name])) issues.push(`${name}: not one of the allowed values`)
  }
  return issues
}

/** A restriction the user set (D16). Each field narrows it; an empty one matches everything of that kind. */
export type Restriction = { id: number; connector: string | null; tool: string | null; platform: string | null; space: string | null }

/**
 * LLD 15 §8.1 (D16): the restriction that refuses this call, if the user set one. None exists by default, so with none set
 * every Agent the tree covers can call every tool of a connector.
 */
export function restrictionFor(restrictions: Restriction[], call: { connector: string; tool: string; platform: string; space: string }): Restriction | undefined {
  return restrictions.find((r) =>
    (r.connector === null || r.connector === call.connector) && (r.tool === null || r.tool === call.tool) &&
    (r.platform === null || r.platform === call.platform) && (r.space === null || r.space === call.space))
}
