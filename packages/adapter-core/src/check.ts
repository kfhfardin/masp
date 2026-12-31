import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { isAbsolute, join, relative, resolve } from "node:path"
import {
  REGISTRY_LIMITS, TASK_STEP, checkAction, checkPrompt, checkTurnEnd, conflictLine, renderCheck, renderVerify, ruleWriteLine, skillNotCurrentLine, stepKindOf,
  type CatalogueEntry, type CatalogueResult, type CheckTexts, type CheckTextsRequest, type KeyTable, type ManifestLine, type RegistryAction, type RuleKeyEntry, type SectionKeyEntry,
} from "@masp/shared"
import { PROJECT_SKILL_ROOTS, RULES_ROOT, USER_SKILL_ROOTS, joinsRegistry, manifestOf, projectDirs, readLibrary, type FoundEntry } from "./library.js"

// LLD 17 §4.4 and §10: the check, as every host's hooks run it. One implementation, so the three hosts decide the same
// thing with the same words; a host only says when (a context starts, a prompt, before and after a tool call, a turn's
// end) and carries the answer its own way. Matching is local, on the keys MainSpace gave; a text is fetched only at a
// match. Nothing here ever stops work: when the keys or MainSpace cannot be reached, nothing is added and the action runs.

// A tool call as a host reports it, reduced to what the check reads.
// `skill`: the skill a host's own skill tool loads, by its name; `read`: the files the call reads (§7.8).
export type ToolCall = { name: string; command?: string; paths: string[]; write: boolean; skill?: string; read?: string[] }

// What this context was handed, kept per session and cleared when its context starts anew (§10).
export type CheckRecord = {
  // Rules given as text, and sections pointed to or injected, by tree path.
  rules: string[]
  pointed: string[]
  // What an action was held back for, once: a rule's path, a section's path, `update:<skill>`, `rulefile:<rule>`.
  held: string[]
  // Rules given in the running turn, for the verifications at its end; `asked` once they were handed over.
  turn: string[]
  asked?: boolean
  // Required sections acted on unread, counted once.
  missed: string[]
  // Lines MASP owes the model at its next step (a revision that was not made current).
  notes: string[]
  // Checks run, and those that found something or could not run (§13).
  run: number
  found: number
  skipped: number
  // Checks that ran after their tool call, on a host whose hook before it may not run yet (§10), and the call the last
  // check before a tool call was for.
  late: number
  pre?: string | undefined
  // The conflicts whose line this context was given.
  conflicts?: string[] | undefined
  // MainSpace was asked whether this context stated a task (§8.1): once, at its first edit or command.
  tasked?: boolean | undefined
  // The skills MainSpace was told this context loaded by its host's own route (§7.8).
  used?: string[] | undefined
  // The counts MainSpace was last told.
  sent?: { run: number; found: number; late: number; skipped: number } | undefined
}

export const emptyRecord = (): CheckRecord => ({ rules: [], pointed: [], held: [], turn: [], missed: [], notes: [], run: 0, found: 0, skipped: 0, late: 0 })

export interface CheckState {
  get(key: string): CheckRecord | undefined
  set(key: string, record: CheckRecord): void
  table(agentID: string): { at: number; table: KeyTable } | undefined
  setTable(agentID: string, cached: { at: number; table: KeyTable }): void
}

export function memoryCheckState(): CheckState {
  const records = new Map<string, CheckRecord>(), tables = new Map<string, { at: number; table: KeyTable }>()
  return { get: (k) => records.get(k), set: (k, r) => { records.set(k, r) }, table: (a) => tables.get(a), setTable: (a, c) => { tables.set(a, c) } }
}

// For a host whose hooks are one process per event: one small file per session and one per Agent's key table, written whole.
export function fileCheckState(dir: string): CheckState {
  const file = (kind: string, key: string) => join(dir, `${key.replace(/[^\w.-]/g, "_")}.${kind}.json`)
  const read = <T>(path: string): T | undefined => { try { return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) as T : undefined } catch { return undefined } }
  const write = (path: string, value: unknown) => {
    try {
      mkdirSync(dir, { recursive: true })
      const tmp = `${path}.${process.pid}.tmp`
      writeFileSync(tmp, JSON.stringify(value))
      renameSync(tmp, path)
    } catch { /* a lost record costs one repeated line, never the hook */ }
  }
  return {
    get: (k) => { const r = read<CheckRecord>(file("check", k)); return r ? { ...emptyRecord(), ...r } : undefined },
    set: (k, r) => write(file("check", k), r),
    table: (a) => read(file("keys", a)),
    setTable: (a, c) => write(file("keys", a), c),
  }
}

export interface LibraryClient {
  catalogueManifest(agentID: string, entries: ManifestLine[], fresh: boolean): Promise<{ wanted: ManifestLine[] } | undefined>
  catalogueUpload(agentID: string, entries: CatalogueEntry[]): Promise<CatalogueResult[] | undefined>
  keyTable(agentID: string, version?: string): Promise<KeyTable | "same" | undefined>
  checkTexts(agentID: string, request: CheckTextsRequest): Promise<CheckTexts | undefined>
}

const slash = (p: string) => p.replace(/\\/g, "/")
const strings = (v: unknown): string[] => (typeof v === "string" && v ? [v] : Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [])

// What a host's tool call is, from its name and input: the command line of a shell call, and the files a write names
// (a patch names them in its own text). Reads are not checked against paths. Pure.
export function toolCallOf(name: string, input: unknown): ToolCall {
  const i = (input && typeof input === "object" ? input : {}) as Record<string, unknown>
  const kind = stepKindOf(name)
  const command = kind === "command" ? (Array.isArray(i.command) ? strings(i.command).join(" ") : strings(i.command)[0] ?? strings(i.cmd)[0]) : undefined
  const paths = kind === "edit" ? [...strings(i.file_path), ...strings(i.filePath), ...strings(i.path), ...strings(i.notebook_path)] : []
  if (kind === "edit") for (const text of [...strings(i.patch), ...strings(i.input), ...strings(i.command), ...strings(i.patchText)]) for (const m of text.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)) paths.push(m[1]!.trim())
  // §7.8: a host's own skill tool (Claude Code's Skill, OpenCode's skill) and a file read, so a skill loaded that way counts.
  const skill = /^skill$/i.test(name) ? strings(i.skill)[0] ?? strings(i.name)[0] : undefined
  const read = kind === "read" ? [...strings(i.file_path), ...strings(i.filePath), ...strings(i.path)] : command ? [...command.matchAll(/[^\s"'`]*SKILL\.md/g)].map((m) => m[0]) : []
  return { name, ...(command ? { command } : {}), paths: [...new Set(paths)], write: kind === "edit", ...(skill ? { skill } : {}), ...(read.length ? { read } : {}) }
}

// §7.8: the registry skills one call loads by the host's own route: a skill tool by name, or a read of a SKILL.md, by
// the folder that holds it. Only skills the key table knows.
export function skillsLoaded(call: ToolCall, table: KeyTable): string[] {
  const names = [...(call.skill ? [call.skill.split(":").at(-1)!] : []), ...(call.read ?? []).filter((p) => /(^|[\\/])SKILL\.md$/i.test(p)).map((p) => p.replace(/\\/g, "/").split("/").at(-2) ?? "")]
  return [...new Set(names.flatMap((n) => table.skills?.filter((s) => s.name === n).map((s) => s.path) ?? []))]
}

type Targets = { actions: RegistryAction[]; skills: string[]; ruleFiles: string[] }

// The actions one tool call is, for the matcher: its command, each file it writes (relative to the space), the tool
// itself, and for a write inside a skill folder or the rules folder, which skill or rule is being changed.
export function actionsOf(call: ToolCall, dir: string, home: string, table: KeyTable): Targets {
  const out: Targets = { actions: [], skills: [], ruleFiles: [] }
  if (call.command) out.actions.push({ kind: "command", text: call.command })
  const roots = projectDirs(dir).filter((d) => resolve(d) !== resolve(home))
  const under = (base: string, path: string) => { const rel = relative(base, path); return rel && !rel.startsWith("..") && !isAbsolute(rel) ? slash(rel) : undefined }
  for (const raw of call.write ? call.paths : []) {
    const path = resolve(dir, raw)
    const rel = under(resolve(dir), path)
    out.actions.push({ kind: "path", path: rel ?? slash(path) })
    for (const base of [...roots.map((r) => join(r, RULES_ROOT)), join(home, RULES_ROOT)]) {
      const rule = under(base, path)
      if (rule && /\.md$/i.test(rule)) out.ruleFiles.push(`rules/${rule.replace(/\.md$/i, "")}`)
    }
    for (const base of [...roots.flatMap((r) => PROJECT_SKILL_ROOTS.map((s) => join(r, s))), ...USER_SKILL_ROOTS.map((s) => join(home, s))]) {
      const inside = under(base, path)
      if (!inside) continue
      // The skill is the nearest folder above the file that has (or is about to get) a SKILL.md; its name is the one its
      // file gives it, else the folder's.
      const parts = inside.split("/").slice(0, -1)
      let folder = parts.length ? parts.join("/") : ""
      for (let n = parts.length; n >= 1; n--) if (existsSync(join(base, ...parts.slice(0, n), "SKILL.md"))) { folder = parts.slice(0, n).join("/"); break }
      if (!folder) continue
      let name = folder.split("/").at(-1)!
      try {
        const text = readFileSync(join(base, folder, "SKILL.md"), "utf8")
        if (!joinsRegistry(text)) continue
        name = /^name:[ \t]*["']?([a-z0-9][a-z0-9-]{0,63})["']?[ \t]*$/m.exec(text)?.[1] ?? name
      } catch { /* a new skill: the folder's name */ }
      const tree = table.skills?.find((s) => s.name === name)?.path ?? `skills/${name}`
      if (!out.skills.includes(tree)) { out.skills.push(tree); out.actions.push({ kind: "update", skill: tree }) }
    }
  }
  const target = call.command ?? call.paths[0]
  out.actions.push({ kind: "tool", name: call.name, ...(target ? { target } : {}) })
  return out
}

export type CheckOutcome = { text: string; hold: boolean }
const NOTHING: CheckOutcome = { text: "", hold: false }
const uniq = <T extends { path: string }>(list: T[]) => list.filter((e, i) => list.findIndex((o) => o.path === e.path) === i)

export interface LibraryHooksDeps {
  client: LibraryClient
  state: CheckState
  home: string
  now?: () => number
  // How long the keys are used before MainSpace is asked whether they changed (§4.4: within 5 seconds).
  freshMs?: number
}

export class LibraryHooks {
  private readonly now: () => number
  constructor(private readonly deps: LibraryHooksDeps) { this.now = deps.now ?? Date.now }

  private record(key: string): CheckRecord { return this.deps.state.get(key) ?? emptyRecord() }

  // The hook before a tool call says which call it checked, so the hook after it knows the check already ran.
  markChecked(key: string, call: string): void { this.deps.state.set(key, { ...this.record(key), pre: call }) }
  takeChecked(key: string, call: string): boolean {
    const record = this.record(key)
    if (record.pre === undefined) return false
    this.deps.state.set(key, { ...record, pre: undefined })
    return record.pre === call
  }

  // §9.1: at every start the adapter tells MainSpace what its host can read, by manifest, and sends only what MainSpace
  // asks for. `fresh` says the context is new, so nothing handed over before is in it. `written` names files the Agent
  // itself just wrote. Returns what MainSpace made of the entries it took.
  async start(key: string, agentID: string, dir: string, fresh: boolean, written: string[] = []): Promise<CatalogueResult[]> {
    // A new context holds nothing that was handed over before; the counts of the checks go on.
    if (fresh) { const old = this.record(key); this.deps.state.set(key, { ...emptyRecord(), run: old.run, found: old.found, late: old.late, skipped: old.skipped, sent: old.sent }) }
    const sent = await this.send(agentID, dir, fresh, written)
    // A start is also when the keys are asked for again, whatever their age: the owner may have confirmed a rule since.
    if (sent.reached) await this.table(agentID, true).catch(() => undefined)
    return sent.results
  }

  // The folder watch's catalogue (§4.4): the same manifest and uploads with no start. `unchanged` is asked once the
  // folders are read; when it says no, nothing is sent. Returns nothing when the folders changed meanwhile or MainSpace
  // did not take everything, so the watch tries again.
  async catalogue(agentID: string, dir: string, unchanged?: () => boolean): Promise<CatalogueResult[] | undefined> {
    const sent = await this.send(agentID, dir, false, [], unchanged)
    return sent.reached && sent.whole ? sent.results : undefined
  }

  private async send(agentID: string, dir: string, fresh: boolean, written: string[], unchanged?: () => boolean): Promise<{ results: CatalogueResult[]; reached: boolean; whole: boolean }> {
    const results: CatalogueResult[] = []
    let whole = true
    try {
      const read = readLibrary({ dir, home: this.deps.home })
      if (unchanged && !unchanged()) return { results, reached: false, whole: false }
      const answer = await this.deps.client.catalogueManifest(agentID, manifestOf(read), fresh)
      if (!answer) return { results, reached: false, whole: false }
      const wanted = new Set(answer.wanted.map((w) => `${w.kind}:${w.scope}:${w.key}`))
      const mine = (entry: FoundEntry) => written.some((file) => entry.sources.some((source) => slash(file) === source || slash(file).startsWith(`${source}/`)))
      const entries = read.entries.filter((e) => wanted.has(`${e.kind}:${e.scope}:${e.kind === "rule" ? e.path : e.name}`)).map((e): CatalogueEntry => ({
        kind: e.kind, scope: e.scope, key: e.kind === "rule" ? e.path : e.name, sha256: e.sha256, text: e.text, sources: e.sources.slice(0, 20),
        ...(e.kind === "skill" ? { files: e.files.slice(0, 300).map((f) => ({ path: f.path, ...(f.text !== undefined ? { text: f.text } : {}) })) } : {}),
        ...(mine(e) ? { written: true } : {}),
      }))
      // A few entries a request, well inside the body limit.
      let batch: CatalogueEntry[] = [], size = 0
      const send = async () => {
        if (batch.length) { const taken = await this.deps.client.catalogueUpload(agentID, batch); if (taken) results.push(...taken); else whole = false }
        batch = []; size = 0
      }
      for (const entry of entries) {
        const cost = entry.text.length + (entry.files ?? []).reduce((n, f) => n + (f.text?.length ?? 0), 0)
        if (batch.length >= 20 || size + cost > 1_000_000) await send()
        batch.push(entry); size += cost
      }
      await send()
      return { results, reached: true, whole }
    } catch { return { results, reached: false, whole: false } }
  }

  // The keys of the Agent's set. Used as they are for a few seconds, then MainSpace is asked whether they changed.
  async table(agentID: string, force = false): Promise<KeyTable | undefined> {
    const cached = this.deps.state.table(agentID)
    if (cached && !force && this.now() - cached.at < (this.deps.freshMs ?? 5_000)) return cached.table
    const answer = await this.deps.client.keyTable(agentID, cached?.table.version)
    if (answer === "same" && cached) { this.deps.state.setTable(agentID, { at: this.now(), table: cached.table }); return cached.table }
    if (answer && answer !== "same") { this.deps.state.setTable(agentID, { at: this.now(), table: answer }); return answer }
    return cached?.table
  }

  // Before a tool call (§6.4, §6.5, §7.5 to §7.7). `canHold` is false where the host cannot refuse the call (a check that
  // runs after it): then everything is handed over and nothing is held back. At a context's first edit or command it
  // also asks, once, whether the context stated a task (§8.1), and gives TASK_STEP when it had not; not while the Agent's
  // set holds nothing a task could bring.
  async before(key: string, agentID: string, dir: string, call: ToolCall, canHold = true): Promise<CheckOutcome> {
    if (stepKindOf(call.name) === "masp") return NOTHING
    const record = this.record(key)
    const table = await this.table(agentID).catch(() => undefined)
    if (!table) { this.deps.state.set(key, { ...record, skipped: record.skipped + 1 }); return NOTHING }
    record.run++
    if (!canHold) record.late++
    const { actions, skills, ruleFiles } = actionsOf(call, dir, this.deps.home, table)
    const seen = { rules: new Set(record.rules), sections: new Set(record.pointed) }
    let rules: RuleKeyEntry[] = [], sections: SectionKeyEntry[] = [], named: string[] = [], more = 0
    for (const action of actions) {
      const check = checkAction(table, action, seen)
      // A skill being changed: the update rules it cites come first, then those that match it (§7.7).
      const cited = action.kind === "update" ? (table.skills?.find((s) => s.path === action.skill)?.update ?? []).flatMap((path) => table.rules.filter((r) => r.path === path && !seen.rules.has(path))) : []
      rules = uniq([...rules, ...cited, ...check.rules])
      sections = uniq([...sections, ...check.sections])
      named = [...new Set([...named, ...check.rulePaths])]
      more += check.moreRules
    }
    named = [...rules.slice(REGISTRY_LIMITS.rulesPerAction).map((r) => r.path), ...named].filter((p, i, all) => all.indexOf(p) === i && !rules.slice(0, REGISTRY_LIMITS.rulesPerAction).some((r) => r.path === p))
    more += Math.max(0, named.length - REGISTRY_LIMITS.rulePathsPerAction)
    named = named.slice(0, REGISTRY_LIMITS.rulePathsPerAction)
    rules = rules.slice(0, REGISTRY_LIMITS.rulesPerAction)
    sections = sections.slice(0, REGISTRY_LIMITS.skillLinesPerAction)
    // Two rules marked as a possible conflict come together, with one line, once in a context (§9.2).
    const met = (table.conflicts ?? []).filter((c) => !(record.conflicts ?? []).includes(c.id) && rules.some((r) => r.path === c.a || r.path === c.b))
    for (const c of met) for (const path of [c.a, c.b]) {
      const other = rules.some((r) => r.path === path) || record.rules.includes(path) ? undefined : table.rules.find((r) => r.path === path)
      if (other) rules.push(other)
    }
    const ruleWrites = ruleFiles.filter((p) => !p.startsWith("rules/settled/") && !record.held.includes(`rulefile:${p}`))
    // A required section this context was already held back for: acted on again, read or not.
    const again = table.sections.filter((s) => s.required && record.held.includes(s.path) && !record.missed.includes(s.path) && !sections.some((x) => x.path === s.path) && actions.some((a) => checkAction({ ...table, rules: [], sections: [s] }, a, { rules: new Set(), sections: new Set() }).sections.length))
    const notes = record.notes
    const holds = table.rules.length > 0 || table.sections.length > 0 || (table.skills?.length ?? 0) > 0
    const askTask = holds && !record.tasked && (call.write || call.command !== undefined)
    const used = skillsLoaded(call, table).filter((p) => !(record.used ?? []).includes(p))
    if (!rules.length && !sections.length && !named.length && !ruleWrites.length && !again.length && !notes.length && !askTask && !used.length) { this.deps.state.set(key, record); return NOTHING }

    const updating = skills.length > 0 && rules.length > 0
    const holdRules = canHold ? rules.filter((r) => (r.enforce || updating) && !record.held.includes(r.path)) : []
    let holdSections = canHold ? sections.filter((s) => s.required && !s.derived && !record.held.includes(s.path)) : []
    const asked = rules.length || sections.length || again.length || askTask || used.length
    const texts = asked ? await this.deps.client.checkTexts(agentID, {
      ...(askTask ? { stated: true as const } : {}),
      ...(used.length ? { used } : {}),
      ...(rules.length ? { rules: rules.map((r) => r.path) } : {}),
      ...(sections.some((s) => s.inject && !s.derived) ? { inject: sections.filter((s) => s.inject && !s.derived).map((s) => s.path) } : {}),
      ...(sections.some((s) => !(s.inject && !s.derived)) ? { sections: sections.filter((s) => !(s.inject && !s.derived)).map((s) => s.path) } : {}),
      ...(holdRules.some((r) => r.enforce) ? { enforced: holdRules.filter((r) => r.enforce).map((r) => r.path) } : {}),
      ...(holdSections.length ? { blocked: holdSections.map((s) => s.path) } : {}),
      ...(again.length ? { missed: again.map((s) => s.path) } : {}),
      ...(met.length ? { conflicts: met.map((c) => c.id) } : {}),
    }).catch(() => undefined) : { texts: {}, read: [] }
    if (!texts) { this.deps.state.set(key, { ...record, skipped: record.skipped + 1 }); return NOTHING }
    // A section this context has already read is neither pointed to nor held back for.
    const read = new Set(texts.read)
    record.pointed.push(...sections.filter((s) => read.has(s.path)).map((s) => s.path))
    sections = sections.filter((s) => !read.has(s.path))
    holdSections = holdSections.filter((s) => !read.has(s.path))
    record.missed.push(...again.map((s) => s.path))

    const told = met.filter((c) => texts.conflicts?.[c.id])
    const lines = [renderCheck({ rules, rulePaths: named, moreRules: more, sections, hold: false }, texts.texts, texts.wholes), ...told.map((c) => conflictLine("rules", c.a, c.b, texts.conflicts![c.id]!.asker)), ...ruleWrites.map(ruleWriteLine), ...notes, texts.stated === false ? TASK_STEP : ""].filter(Boolean)
    const delivered = rules.filter((r) => texts.texts[r.path]).map((r) => r.path)
    const hold = canHold && (holdRules.some((r) => texts.texts[r.path]) || holdSections.length > 0 || ruleWrites.length > 0)
    this.deps.state.set(key, {
      ...record, notes: [], used: [...(record.used ?? []), ...used], found: record.found + (lines.length ? 1 : 0), conflicts: [...(record.conflicts ?? []), ...told.map((c) => c.id)], tasked: record.tasked || askTask,
      rules: [...record.rules, ...delivered], turn: [...record.turn, ...delivered], pointed: [...record.pointed, ...sections.map((s) => s.path)],
      held: [...record.held, ...(hold ? [...holdRules.map((r) => r.path), ...holdSections.map((s) => s.path), ...ruleWrites.map((p) => `rulefile:${p}`), ...(updating ? skills.map((s) => `update:${s}`) : [])] : [])],
    })
    return { text: lines.join("\n"), hold }
  }

  // After a tool call that wrote into a rules or skill folder: the change is catalogued at once, as the Agent's own, and
  // what MainSpace did not make current is owed to the model at its next step (§7.7, §9.1).
  async after(key: string, agentID: string, dir: string, call: ToolCall): Promise<void> {
    if (!call.write || !call.paths.length) return
    const table = this.deps.state.table(agentID)?.table ?? { version: "", rules: [], sections: [] }
    const { skills, ruleFiles } = actionsOf(call, dir, this.deps.home, table)
    if (!skills.length && !ruleFiles.length) return
    const results = await this.start(key, agentID, dir, false, call.paths.map((p) => resolve(dir, p)))
    const owed = results.filter((r) => r.kind === "skill" && (r.outcome === "failed" || r.outcome === "conflict" || r.outcome === "refused" || r.outcome === "waiting")).map((r) => skillNotCurrentLine(table.skills?.find((s) => s.name === r.key)?.path ?? `skills/${r.key}`, r.reason ?? r.outcome))
    if (owed.length) { const record = this.record(key); this.deps.state.set(key, { ...record, notes: [...record.notes, ...owed].slice(-5) }) }
  }

  // When a task arrives (§6.4, §7.5): the entries whose `words` the prompt says, and the start of a new turn.
  async prompt(key: string, agentID: string, text: string): Promise<string> {
    const record = { ...this.record(key), turn: [], asked: false }
    const table = await this.table(agentID).catch(() => undefined)
    if (!table) { this.deps.state.set(key, record); return "" }
    const check = checkPrompt(table, text, { rules: new Set(record.rules), sections: new Set(record.pointed) })
    const notes = record.notes
    if (!check.rules.length && !check.sections.length && !check.rulePaths.length && !notes.length) { this.deps.state.set(key, record); return "" }
    const texts = check.rules.length || check.sections.length ? await this.deps.client.checkTexts(agentID, { ...(check.rules.length ? { rules: check.rules.map((r) => r.path) } : {}), ...(check.sections.length ? { sections: check.sections.map((s) => s.path) } : {}) }).catch(() => undefined) : { texts: {}, read: [] }
    if (!texts) { this.deps.state.set(key, record); return "" }
    const sections = check.sections.filter((s) => !texts.read.includes(s.path)).map((s) => ({ ...s, inject: false }))
    const delivered = check.rules.filter((r) => texts.texts[r.path]).map((r) => r.path)
    this.deps.state.set(key, { ...record, notes: [], rules: [...record.rules, ...delivered], turn: delivered, pointed: [...record.pointed, ...check.sections.map((s) => s.path)] })
    return [renderCheck({ ...check, sections }, texts.texts, texts.wholes), ...notes].filter(Boolean).join("\n")
  }

  // Before a turn ends (§6.5): what must be true of the work, for the rules whose case came up in it. Once per turn.
  // It is also when MainSpace is told how many checks ran since it was last told: one request a turn, and none when
  // nothing was checked. That request also asks whether the Agent owes a report on the skills of its task (§7.8).
  async end(key: string, agentID: string): Promise<string> {
    const record = this.record(key)
    const table = !record.asked && record.turn.length ? await this.table(agentID).catch(() => undefined) : undefined
    const end = table ? checkTurnEnd(table, new Set(record.turn)) : { verify: [], more: [] }
    const text = renderVerify(end)
    const sent = record.sent ?? { run: 0, found: 0, late: 0, skipped: 0 }
    const counts = { run: record.run - sent.run, found: record.found - sent.found, late: record.late - sent.late, skipped: record.skipped - sent.skipped }
    const some = counts.run > 0 || counts.found > 0 || counts.late > 0 || counts.skipped > 0
    const told = text || some ? await this.deps.client.checkTexts(agentID, { ending: true, ...(text ? { verified: end.verify.map((v) => v.path) } : {}), ...(some ? { counts } : {}) }).catch(() => undefined) : undefined
    this.deps.state.set(key, { ...record, asked: record.asked || Boolean(table), ...(told && some ? { sent: { run: record.run, found: record.found, late: record.late, skipped: record.skipped } } : {}) })
    return [text, told?.remind ?? ""].filter(Boolean).join("\n")
  }
}

// Where a host's adapter keeps the check's records, beside its other files.
export const checkDir = (adapterDir: string): string => join(adapterDir, "library")
