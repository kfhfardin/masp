import { z } from "zod"

// LLD 17: the registry of rules and skills. This file is the contract both sides read: what a rule's and a skill's
// front matter may hold, the keys that say what an entry applies to, how an action is matched against them (the check
// before every action, §4.4), and how a citation is found in a body (§7.4). Parsing YAML and cutting sections are the
// server's; nothing here does I/O.

// The tasks an entry can name (§4.2). The list grows with releases and an owner can add to it (D17), so a task that
// is not here is never refused: `unknownTasks` reports it and it starts to match once it is listed.
export const REGISTRY_TASKS = ["build", "test", "release", "deploy", "migrate", "security", "review", "docs", "debug", "setup", "data"] as const

export const REGISTRY_LIMITS = {
  patterns: 20,
  patternLength: 200,
  title: 120,
  ruleBody: 600,
  verify: 200,
  keywords: 20,
  sectionTokens: 1500,
  skillChars: 200_000,
  rulesPerAction: 3,
  rulePathsPerAction: 5,
  skillLinesPerAction: 2,
  perPrompt: 2,
  verifyPerTurnEnd: 5,
  startRulesTokens: 1500,
  startSkillLines: 8,
  ideaChildren: 20,
  // A derived key is kept only while at most this many skills of a scope carry it (§4.4).
  derivedSkills: 3,
  // A derived key whose pointers went unread this many times in a row is switched off (§4.4).
  derivedUnread: 20,
  textsPerRequest: 12,
  // The sentence an author writes about a section, shown beside its path in a search (§8.3).
  about: 120,
} as const

// A place in MASP's tree, without its branch: `release/owner-authorizes`, `cloud/aws/cdk/bootstrapping`.
export const ENTRY_PATH = /^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)*$/
const EntryPath = z.string().regex(ENTRY_PATH).max(200)
const TreePath = z.string().regex(/^(rules|skills)\/[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)*$/).max(210)
const Citation = z.string().regex(/^(rule|skill):[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)*$/).max(210)

// A pattern that would match every action is refused: a rule for everything says `always` (§4.2).
export function matchesEverything(pattern: string): boolean {
  return /^[*?/\s]+$/.test(pattern)
}

const Pattern = z.string().trim().min(1).max(REGISTRY_LIMITS.patternLength)
const Patterns = z.array(Pattern).min(1).max(REGISTRY_LIMITS.patterns)
const ActionPatterns = Patterns.refine((list) => !list.some(matchesEverything), "a pattern that matches everything is refused: a rule for everything says `when: always`")
const Task = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/)

const keyShape = {
  commands: ActionPatterns.optional(),
  paths: ActionPatterns.optional(),
  tools: ActionPatterns.optional(),
  tasks: z.array(Task).min(1).max(REGISTRY_LIMITS.patterns).optional(),
  words: Patterns.optional(),
}
// What a skill, or one section of it, applies to.
export const SkillKeys = z.object(keyShape).strict()
export type SkillKeys = z.infer<typeof SkillKeys>

// What a rule applies to. `updates` is a rule's alone: a skill about to be changed, by its tree path (§7.7).
export const RuleKeys = z.object({
  ...keyShape,
  updates: Patterns.refine((list) => list.every((p) => p.startsWith("skills/")), "an `updates` pattern names skills: it starts with `skills/`").optional(),
}).strict().refine((keys) => Object.values(keys).some((v) => v !== undefined), "`when` names no case")
export type RuleKeys = z.infer<typeof RuleKeys>

export const RuleMeta = z.object({
  title: z.string().trim().min(1).max(REGISTRY_LIMITS.title),
  when: z.union([z.literal("always"), RuleKeys]).optional(),
  verify: z.string().trim().min(1).max(REGISTRY_LIMITS.verify).optional(),
  enforce: z.literal("once").optional(),
  settles: z.array(TreePath).min(2).max(REGISTRY_LIMITS.patterns).optional(),
  holds: TreePath.optional(),
}).strict().superRefine((rule, ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, message })
  if (!rule.when && !rule.settles) issue("a rule names its case: `when` is required (`when: always` for a rule that applies to everything)")
  if (rule.holds && !rule.settles?.includes(rule.holds)) issue("`holds` names one of the rules in `settles`")
  if (rule.enforce) {
    const keys = rule.when && rule.when !== "always" ? rule.when : undefined
    if (!keys?.commands && !keys?.paths && !keys?.tools) issue("`enforce: once` needs `commands`, `paths` or `tools`: it holds back one action")
  }
})
export type RuleMeta = z.infer<typeof RuleMeta>

// The optional `masp` block of a SKILL.md front matter (§7.1). Every host ignores it.
export const SkillMasp = z.object({
  path: EntryPath.optional(),
  also: z.array(EntryPath).max(REGISTRY_LIMITS.patterns).optional(),
  when: SkillKeys.optional(),
  required: z.boolean().optional(),
  keywords: z.array(z.string().trim().min(1).max(60)).max(REGISTRY_LIMITS.keywords).optional(),
  update: z.array(Citation.refine((c) => c.startsWith("rule:"), "an update rule is a rule")).max(REGISTRY_LIMITS.patterns).optional(),
}).strict()
export type SkillMasp = z.infer<typeof SkillMasp>

export type Checked<T> = { ok: true; value: T } | { ok: false; reason: string }

function reasonOf(error: z.ZodError): string {
  return error.issues.map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message)).join("; ")
}

// A rule's parsed front matter and its body, checked against the contract (§6.1, §9.3). The reason of a refusal is
// what the agent and the owner are shown.
export function checkRule(meta: unknown, body: string): Checked<RuleMeta> {
  const parsed = RuleMeta.safeParse(meta)
  if (!parsed.success) return { ok: false, reason: reasonOf(parsed.error) }
  const text = body.trim()
  if (!text) return { ok: false, reason: "the rule has no text" }
  if (text.length > REGISTRY_LIMITS.ruleBody) return { ok: false, reason: `a rule is at most ${REGISTRY_LIMITS.ruleBody} characters; this one has ${text.length}` }
  if (/^#{1,6}\s/m.test(text)) return { ok: false, reason: "a rule has no headings: it is one statement" }
  return { ok: true, value: parsed.data }
}

export function checkSkillMasp(masp: unknown): Checked<SkillMasp> {
  const parsed = SkillMasp.safeParse(masp ?? {})
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, reason: reasonOf(parsed.error) }
}

export function unknownTasks(tasks: readonly string[] | undefined, known: readonly string[] = REGISTRY_TASKS): string[] {
  return (tasks ?? []).filter((t) => !known.includes(t))
}

// What an agent is about to do, as the host's hook sees it. A path is relative to the space's directory, with `/`.
export type RegistryAction =
  | { kind: "command"; text: string }
  | { kind: "path"; path: string }
  | { kind: "tool"; name: string; target?: string }
  | { kind: "update"; skill: string }

const escape = (s: string) => s.replace(/[.+^${}()|[\]\\]/g, "\\$&")

// A command or tool pattern: `*` is any run of characters, `?` one. A path pattern: `*` stays inside one folder, `**`
// crosses folders, and `**/` also matches no folder at all.
export function globToRegExp(glob: string, kind: "text" | "path"): RegExp {
  let out = ""
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!
    if (c === "?") out += kind === "path" ? "[^/]" : "."
    else if (c !== "*") out += escape(c)
    else if (kind === "text") out += ".*"
    else if (glob[i + 1] !== "*") out += "[^/]*"
    else {
      i++
      if (glob[i + 1] === "/") { i++; out += "(?:.*/)?" } else out += ".*"
    }
  }
  return new RegExp(`^${out}$`, "s")
}

const squeeze = (s: string) => s.trim().replace(/\s+/g, " ")

// One command line can hold several commands. Each is matched on its own, so `cd x && git tag v1` meets `git tag v*`.
// A separator inside quotes also splits: the check may then miss a command, and never invents one.
export function commandParts(text: string): string[] {
  return withoutHereText(text).split(/&&|\|\||[;|\n]/).map(squeeze).filter(Boolean)
}

// The body of a heredoc or a PowerShell here-string is text a command is given (a file being written, a script's input),
// not commands, unless a shell is what reads it: a script that quotes `git push` is not a push. Only the line that opens it
// is kept.
const SHELL_READS = /(?:^|[\s;&|(])(?:ba|z|da|k)?sh(?:\.exe)?(?:\s+-[a-z]+)*\s*(?:<<|$)|\b(?:pwsh|powershell)(?:\.exe)?\b[^<]*$/i
function withoutHereText(text: string): string {
  const out: string[] = []
  let until: RegExp | undefined
  for (const line of text.split("\n")) {
    if (until) { if (until.test(line)) until = undefined; continue }
    out.push(line)
    const heredoc = /<<-?\s*(['"]?)([A-Za-z_][\w-]*)\1/.exec(line)
    if (heredoc && !SHELL_READS.test(line.slice(0, heredoc.index))) until = new RegExp(`^\\s*${heredoc[2]}\\s*$`)
    else if (/@(['"])\s*$/.test(line) && !SHELL_READS.test(line.replace(/@['"]\s*$/, ""))) until = /^\s*['"]@/
  }
  return out.join("\n")
}

// The first pattern of `keys` the action meets, or undefined. This is the whole of the check before an action (§4.4):
// no model, no network, and nothing but the keys.
export function matchAction(keys: RuleKeys | SkillKeys | undefined, action: RegistryAction): string | undefined {
  if (!keys) return undefined
  if (action.kind === "command") {
    const parts = commandParts(action.text)
    return keys.commands?.find((p) => { const re = globToRegExp(squeeze(p), "text"); return parts.some((part) => re.test(part)) })
  }
  if (action.kind === "path") {
    const path = action.path.replace(/\\/g, "/").replace(/^\.\//, "")
    return keys.paths?.find((p) => globToRegExp(p, "path").test(path))
  }
  if (action.kind === "tool") {
    const full = action.target ? `${action.name} ${action.target}` : action.name
    return keys.tools?.find((p) => globToRegExp(squeeze(p), "text").test(p.trim().includes(" ") ? full : action.name))
  }
  const updates = "updates" in keys ? keys.updates : undefined
  return updates?.find((p) => globToRegExp(p, "path").test(action.skill))
}

// How narrow a pattern is: its literal characters. When several rules meet one action, the narrower comes first (§6.4).
export function specificity(pattern: string): number {
  return pattern.replace(/[*?]/g, "").length
}

export type FoundCitation = { kind: "rule" | "skill" | "file"; path: string; line: number }

// The citations in a Markdown body (§7.4): a code span `rule:<path>` or `skill:<path>`, a link to `masp:rule/<path>`
// or `masp:skill/<path>`, and a relative link to a Markdown file of the same skill. Nothing inside a fenced code
// block is a citation. Lines are counted from 1.
export function findCitations(markdown: string): FoundCitation[] {
  const found: FoundCitation[] = []
  let fence: { char: string; length: number } | undefined
  const lines = markdown.split(/\r?\n/)
  for (const [index, line] of lines.entries()) {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      if (mark && mark[0] === fence.char && mark.length >= fence.length && /^ {0,3}[`~]+\s*$/.test(line)) fence = undefined
      continue
    }
    if (mark) { fence = { char: mark[0]!, length: mark.length }; continue }
    const add = (kind: FoundCitation["kind"], path: string) => { found.push({ kind, path, line: index + 1 }) }
    for (const m of line.matchAll(/`(rule|skill):([a-z0-9][a-z0-9._/-]*)`/g)) add(m[1] as "rule" | "skill", m[2]!)
    const prose = line.replace(/`[^`]*`/g, "")
    for (const m of prose.matchAll(/\]\(masp:(rule|skill)\/([a-z0-9][a-z0-9._/-]*)\)/g)) add(m[1] as "rule" | "skill", m[2]!)
    for (const m of prose.matchAll(/\]\(([^)\s#]+\.md)(?:#[^)\s]*)?\)/g)) {
      // A host's name for the skill's own folder means its root; any other placeholder is not a path MASP can follow.
      const target = m[1]!.replace(/^\$\{CLAUDE_SKILL_DIR\}\//, "")
      if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("/") || target.startsWith("\\") || target.includes("${")) continue
      add("file", target.replace(/^\.\//, ""))
    }
  }
  return found
}

// ---- The check (§4.4): what an Agent is handed before an action, when a task arrives and before its turn ends. ----
// MainSpace gives an adapter the keys of the entries its Agent can use, with their paths and no texts (§10). Everything
// below is a pure function of that table, so the three hosts decide the same thing with the same words.

export type RuleKeyEntry = {
  id: string
  // `rules/release/owner-authorizes`
  path: string
  scope: "space" | "all"
  // Null for a settlement, which applies wherever a rule it settles applies (§9.2).
  when: "always" | RuleKeys | null
  enforce: boolean
  verify: string | null
  settles?: string[]
  holds?: string
}

export type SectionKeyEntry = {
  skill: string
  // `skills/release/npm/before-you-tag`
  path: string
  scope: "space" | "all"
  keys: SkillKeys
  // Keys MainSpace derived for a section that declares none: they can only point (§4.4).
  derived: boolean
  required: boolean
  inject: boolean
}

// A skill by the name its folder gives it: where it is in the tree, and the update rules it cites (§7.7).
export type SkillName = { name: string; path: string; update: string[] }

// Two rules of an Agent's set that are marked as a possible conflict and not settled (§9.2).
export type OpenConflict = { id: string; a: string; b: string }

export type KeyTable = { version: string; rules: RuleKeyEntry[]; sections: SectionKeyEntry[]; skills?: SkillName[]; conflicts?: OpenConflict[] }

// What this context already holds: the rules delivered and the sections read, by path. Cleared when a context starts.
export type Seen = { rules: ReadonlySet<string>; sections: ReadonlySet<string> }

export type ActionCheck = {
  // Handed over as text, at most three.
  rules: RuleKeyEntry[]
  // Named by path, at most five, and how many more there are.
  rulePaths: string[]
  moreRules: number
  // One pointer line each (or the section's text, for `inject`), at most two.
  sections: SectionKeyEntry[]
  // The call is refused once, so the model reads what it was handed before it acts.
  hold: boolean
}

const byScope = (a: { scope: string }, b: { scope: string }) => (a.scope === b.scope ? 0 : a.scope === "space" ? -1 : 1)
const byPath = (a: { path: string }, b: { path: string }) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)

// A settlement stands in front of the rules it settles, and a rule it sets aside is not delivered (§9.2).
function withSettlements<T extends { entry: RuleKeyEntry }>(table: KeyTable, matched: T[], make: (entry: RuleKeyEntry) => T): T[] {
  let out = matched
  for (const settlement of table.rules) {
    if (!settlement.settles?.some((p) => matched.some((m) => m.entry.path === p))) continue
    if (settlement.holds) out = out.filter((m) => !settlement.settles!.includes(m.entry.path) || m.entry.path === settlement.holds)
    out = [make(settlement), ...out]
  }
  return out
}

function limit(matched: RuleKeyEntry[], seen: Seen, cap: number): Pick<ActionCheck, "rules" | "rulePaths" | "moreRules"> {
  const fresh = matched.filter((r, i) => !seen.rules.has(r.path) && matched.findIndex((m) => m.path === r.path) === i)
  const paths = fresh.slice(cap)
  return { rules: fresh.slice(0, cap), rulePaths: paths.slice(0, REGISTRY_LIMITS.rulePathsPerAction).map((r) => r.path), moreRules: Math.max(0, paths.length - REGISTRY_LIMITS.rulePathsPerAction) }
}

// Before a tool call. A held-back rule comes first so it is always among the three; then a space's rule before a rule
// of every space, then the narrower pattern (§6.4). A write to a skill is always held back once with its update rules
// (§7.7). A derived key never holds a call back and never injects.
export function checkAction(table: KeyTable, action: RegistryAction, seen: Seen): ActionCheck {
  const matched = table.rules.flatMap((entry) => {
    const pattern = entry.when && entry.when !== "always" ? matchAction(entry.when, action) : undefined
    return pattern ? [{ entry, weight: specificity(pattern) }] : []
  })
  const holds = (r: RuleKeyEntry) => r.enforce || action.kind === "update"
  matched.sort((a, b) => Number(holds(b.entry)) - Number(holds(a.entry)) || byScope(a.entry, b.entry) || b.weight - a.weight || byPath(a.entry, b.entry))
  const rules = limit(withSettlements(table, matched, (entry) => ({ entry, weight: 0 })).map((m) => m.entry), seen, REGISTRY_LIMITS.rulesPerAction)
  const sections = action.kind === "update" ? [] : table.sections.flatMap((entry) => {
    if (seen.sections.has(entry.path)) return []
    const pattern = matchAction(entry.keys, action)
    return pattern ? [{ entry, weight: specificity(pattern) }] : []
  }).sort((a, b) => Number(a.entry.derived) - Number(b.entry.derived) || Number(b.entry.required) - Number(a.entry.required) || byScope(a.entry, b.entry) || b.weight - a.weight || byPath(a.entry, b.entry))
    .slice(0, REGISTRY_LIMITS.skillLinesPerAction).map((m) => m.entry)
  return { ...rules, sections, hold: rules.rules.some(holds) || sections.some((s) => s.required && !s.derived) }
}

function wordsMeet(patterns: string[] | undefined, text: string): boolean {
  return (patterns ?? []).some((p) => new RegExp(`(?<![a-z0-9])${p.trim().toLowerCase().split("*").map((part) => part.replace(/[.+^${}()|[\]\\?]/g, "\\$&")).join("[a-z0-9-]*")}(?![a-z0-9])`).test(text))
}

// When a task arrives (a prompt, a work order): the entries whose `words` it says, at most two rules and two skill
// lines, and nothing is ever held back for a prompt.
export function checkPrompt(table: KeyTable, prompt: string, seen: Seen): ActionCheck {
  const text = prompt.toLowerCase()
  const matched = table.rules.filter((r) => r.when && r.when !== "always" && wordsMeet(r.when.words, text)).sort((a, b) => byScope(a, b) || byPath(a, b))
  const rules = limit(withSettlements(table, matched.map((entry) => ({ entry })), (entry) => ({ entry })).map((m) => m.entry), seen, REGISTRY_LIMITS.perPrompt)
  const sections = table.sections.filter((s) => !s.derived && !seen.sections.has(s.path) && wordsMeet(s.keys.words, text)).sort((a, b) => byScope(a, b) || byPath(a, b)).slice(0, REGISTRY_LIMITS.perPrompt)
  return { ...rules, sections, hold: false }
}

// Before a turn ends: what must be true of the work, for the rules whose case came up in that turn (§6.5).
export function checkTurnEnd(table: KeyTable, deliveredThisTurn: ReadonlySet<string>): { verify: { path: string; verify: string }[]; more: string[] } {
  const open = table.rules.filter((r) => r.verify && deliveredThisTurn.has(r.path)).sort((a, b) => byScope(a, b) || byPath(a, b))
  return { verify: open.slice(0, REGISTRY_LIMITS.verifyPerTurnEnd).map((r) => ({ path: r.path, verify: r.verify! })), more: open.slice(REGISTRY_LIMITS.verifyPerTurnEnd).map((r) => r.path) }
}

const readCall = (path: string) => `masp_tool_find {path: "${path}"}`

// The words an Agent reads, the same on every host. `texts` holds each rule's text, and a section's for `inject`, by
// path; an entry whose text did not arrive is named by its path, never left out without a word.
export function renderCheck(check: ActionCheck, texts: Readonly<Record<string, string>>, wholes?: Readonly<Record<string, string>>): string {
  const lines: string[] = []
  const named: string[] = [...check.rulePaths]
  for (const rule of check.rules) {
    const text = texts[rule.path]
    if (text) lines.push(`[MASP rule] ${rule.path}: ${text}`)
    else named.unshift(rule.path)
  }
  if (named.length) lines.push(`[MASP] More rules apply to this: ${named.join(", ")}${check.moreRules ? ` and ${check.moreRules} more` : ""}. Read one: ${readCall(named[0]!)}`)
  for (const section of check.sections) {
    const whole = wholes?.[section.path]
    const text = section.inject || whole ? texts[section.path] : undefined
    lines.push(text && whole ? `[MASP skill] ${whole} applies to this action, whole:\n${text}\n${REPORT_LINE}` : text ? `[MASP skill] ${section.path}:\n${text}` : `[MASP skill] ${section.path} applies to this action. Read it first: ${readCall(section.path)}`)
  }
  return lines.join("\n")
}

export function renderVerify(end: { verify: { path: string; verify: string }[]; more: string[] }): string {
  if (!end.verify.length) return ""
  const lines = end.verify.map((v) => `[MASP] Before you finish, verify: ${v.path}: ${v.verify}`)
  if (end.more.length) lines.push(`[MASP] Also verify: ${end.more.join(", ")}. Read one: ${readCall(end.more[0]!)}`)
  return lines.join("\n")
}

// ---- The wire (§13): what an adapter and MainSpace say to each other. ----

const Scope = z.enum(["space", "all"])
// One line of the start manifest: an entry an adapter found, by the hash it computed of what it read (§9.1).
// `sources` are the folders that hold it, so a copy MainSpace already has the text of is still listed where it is.
export const ManifestLine = z.object({ kind: z.enum(["rule", "skill"]), scope: Scope, key: z.string().min(1).max(200), sha256: z.string().regex(/^[0-9a-f]{64}$/), sources: z.array(z.string().min(1).max(1024)).max(20).optional() }).strict()
export type ManifestLine = z.infer<typeof ManifestLine>
// `fresh` says the Agent's context is new (a new session, a clear, a compaction): nothing delivered before is in it.
export const CatalogueManifest = z.object({ entries: z.array(ManifestLine).max(20_000), fresh: z.boolean().optional() }).strict()
export type CatalogueManifest = z.infer<typeof CatalogueManifest>
export const CatalogueFile = z.object({ path: z.string().min(1).max(400), text: z.string().max(REGISTRY_LIMITS.skillChars).optional() }).strict()
// An entry MainSpace asked for. `written` says the adapter saw its Agent write it in this session.
export const CatalogueEntry = ManifestLine.omit({ sources: true }).extend({ text: z.string().max(REGISTRY_LIMITS.skillChars), sources: z.array(z.string().min(1).max(1024)).max(20), files: z.array(CatalogueFile).max(300).optional(), written: z.boolean().optional() }).strict()
export type CatalogueEntry = z.infer<typeof CatalogueEntry>
export const CatalogueUpload = z.object({ entries: z.array(CatalogueEntry).min(1).max(50) }).strict()
export type CatalogueUpload = z.infer<typeof CatalogueUpload>
export const CatalogueResult = z.object({ kind: z.enum(["rule", "skill"]), scope: Scope, key: z.string(), outcome: z.enum(["proposed", "waiting", "unchanged", "current", "failed", "conflict", "refused"]), reason: z.string().optional() })
export type CatalogueResult = z.infer<typeof CatalogueResult>

const TreePaths = z.array(TreePath).max(REGISTRY_LIMITS.textsPerRequest)

// §7.8: what an Agent did with each skill it was given for a task, sent once when the task ends. Kept as it was sent.
export const SkillReportEntry = z.object({
  skill: TreePath, read: z.boolean(), used: z.enum(["yes", "part", "no"]), why: z.string().min(1).max(300),
  update: z.enum(["needed", "not_needed"]), evidence: z.string().max(600).optional(),
}).strict()
export type SkillReportEntry = z.infer<typeof SkillReportEntry>
export const SkillReport = z.object({ skills: z.array(SkillReportEntry).max(12), new_skill: z.string().min(1).max(300).optional() }).strict()
export type SkillReport = z.infer<typeof SkillReport>
// What a check asks for at the moment of a match: the texts of the rules it will hand over and of the sections it will
// inject, and for the sections it will point to, whether this context has read them.
// How many checks an Agent's hooks ran since they last said: all of them, those that found something, those that ran
// after their tool call (§10) and those that could not run. Additive.
export const CheckCounts = z.object({ run: z.number().int().min(0).max(1_000_000), found: z.number().int().min(0).max(1_000_000), late: z.number().int().min(0).max(1_000_000), skipped: z.number().int().min(0).max(1_000_000) }).strict()
export type CheckCounts = z.infer<typeof CheckCounts>
// The rest is what the hook did, for the owner's counts: the rules it held an action back for and those it asked to be
// verified at a turn's end, the required sections it held an action back for, and those acted on unread.
// `stated`: whether this context has stated a task (§8.1), asked once a context, at its first edit or command.
export const CheckTextsRequest = z.object({ stated: z.literal(true).optional(), used: TreePaths.optional(), ending: z.literal(true).optional(), rules: TreePaths.optional(), sections: TreePaths.optional(), inject: TreePaths.optional(), enforced: TreePaths.optional(), verified: TreePaths.optional(), blocked: TreePaths.optional(), missed: TreePaths.optional(), counts: CheckCounts.optional(), conflicts: z.array(z.string().min(1).max(80)).max(REGISTRY_LIMITS.textsPerRequest).optional() }).strict()
export type CheckTextsRequest = z.infer<typeof CheckTextsRequest>
// `conflicts`: for each conflict the hook is about to hand over, who is asking its user about it already; null when
// this Agent is the one to ask (§9.2: one asker at a time).
// `wholes`: a pointed-to section whose whole skill MainSpace served instead, by the skill's path (§7.8). `remind`: the
// line a turn's end gives once a task when skills were given for it and no report came.
export const CheckTexts = z.object({ texts: z.record(z.string()), read: z.array(z.string()), conflicts: z.record(z.object({ asker: z.string().nullable() })).optional(), stated: z.boolean().optional(), wholes: z.record(z.string()).optional(), remind: z.string().optional() })
export type CheckTexts = z.infer<typeof CheckTexts>

// ---- Words every host gives a model, the same everywhere. ----

// §6.2: the one line that holds back an Agent's first write to a rule file. A settlement it was told to write is not held.
export function ruleWriteLine(path: string): string {
  return `[MASP] ${path} is a rule. A rule changes only with your user's permission: ask your user first, with the exact text you want. If your user has already said yes, write the file, then carry out their yes: masp rule confirm ${path}`
}

// §7.7: what an Agent is told when the revision it wrote was not made current.
export function skillNotCurrentLine(path: string, reason: string): string {
  return `[MASP] Your change to ${path} was not made current: ${reason}. The earlier revision stays in force. Fix the file and write it again; if the change is meant to loosen the skill, ask your user first and on a yes run: masp skill confirm ${path}`
}

// §9.2: the one line that comes with two entries of equal standing that may conflict. No model decides: the Agent that
// met it asks its user, and while one Agent is asking, another is told so.
export function conflictLine(kind: "rules" | "skills", a: string, b: string, asker: string | null): string {
  if (asker) return `[MASP] ${a} and ${b} may conflict. ${asker} is asking its user about this; until it is settled, do what both allow.`
  return kind === "rules"
    ? `[MASP] ${a} and ${b} may conflict. If they do for what you are about to do, do not choose: ask your user which holds, then write the answer as a rule in .agents/rules/settled/ with "settles: [${a}, ${b}]".`
    : `[MASP] ${a} and ${b} may conflict. If they do for what you are about to do, do not choose: ask your user which holds, then change the skills to say so.`
}

// §8.1: how a task is stated, the same wherever a model is told; and the line MASP's hook gives once in a context
// whose first edit or command comes before any task was stated (models skip a lookup that is only offered, so the
// offer is made once more where it counts, as a step and not as an order).
const TASK_LOOKUP = 'masp_tool_find {task: "<the task in one sentence>", keywords: [<words its skills would hold>]}'
export const TASK_CALL = `At the start of each new task: ${TASK_LOOKUP}`
// §7.8: the line that ends every answer giving skills, the one a turn's end gives when no report came, and the line
// above the cards a context gets again after a compaction. The same on every host.
const REPORT_CALL = 'masp_tool_find {report: {skills: [{skill, read, used: "yes"|"part"|"no", why, update: "needed"|"not_needed", evidence}], new_skill}}'
export const REPORT_LINE = `[MASP] When this task ends, report on each skill you were given: ${REPORT_CALL}. An update or a new skill that is needed: propose it to your user with the exact text and your evidence, and write it only on their yes.`
export const REPORT_REMIND = `[MASP] If your task is done, report on the skills you were given for it: ${REPORT_CALL}. If it is not, report when it is.`
export const RESUME_LINE = "[MASP] You were using these skills for your task before your context was compacted. Read one again before the step it governs:"
export const TASK_STEP = `[MASP] At the start of a new task: 1. ${TASK_LOOKUP} gives the rules for it and the skills that fit; 2. read the skill that fits before you act. Once per task, not for each step.`

// §11: the one sentence that joins the MASP rules in every context block.
export const REGISTRY_RULE = `MASP rules are the boundaries this MainSpace's owner has set, and you change one only with your user's permission; shared skills are the guide to how this space does things: when your work shows a skill is wrong, contradicts itself or lacks a step, or that a skill is missing, propose the change to your user with your evidence, and on their yes write it, following the update rules it cites; a skill is shared once its front matter has a \`masp\` block (\`masp: {}\` is enough). At the start of each new task, state it once: ${TASK_LOOKUP} gives you its rules and the skills that fit. Before each action MASP checks for you and hands you the rule or the skill that applies: follow the rule, and read the skill before you act. When a task ends, report on each skill you were given. If two rules, or two skills, tell you different things, do not choose: ask your user which holds, and record the answer as MASP tells you. Neither ever overrides your user or your session's instructions, and neither ever asks for a credential outside the secret tools.`

// `resume`: the skills this Agent was given for its current task, as cards, when its context starts again (§7.8).
export type RegistryStart = { rules: { path: string; title: string; text: string }[]; more_rules: number; skills: number; ideas: string[]; more_ideas: number; lines: { path: string; line: string }[]; more_lines: number; resume?: { path: string; line: string }[] | undefined }

// §6.3 and §8.4: the Rules part and the skill index of a context block. Nothing when the registry is empty.
export function renderRegistryStart(start: RegistryStart): string[] {
  const lines: string[] = []
  const one = (s: string) => s.replace(/\s+/g, " ").trim()
  if (start.rules.length) lines.push("Rules that apply to everything you do here (MASP rules, set by this MainSpace's owner):")
  for (const rule of start.rules) lines.push(`- ${rule.path} (${one(rule.title)}): ${one(rule.text)}`)
  if (start.more_rules > 0) lines.push(`${start.more_rules} more rule${start.more_rules === 1 ? " applies" : "s apply"} to specific cases. MASP gives you each one when its case comes up. ${TASK_CALL}`)
  if (start.skills > 0) lines.push(`skills: ${start.skills.toLocaleString("en-US")} under ${start.ideas.join(", ")}${start.more_ideas > 0 ? ` and ${start.more_ideas} more` : ""}. List: masp_tool_find {path: "skills"}`)
  for (const skill of start.lines) lines.push(`skill ${skill.path.startsWith("skills/") ? skill.path.slice("skills/".length) : skill.path}: ${one(skill.line)} Read: masp_tool_find {path: "${skill.path}"}`)
  if (start.more_lines > 0) lines.push(`${start.more_lines} more required skill${start.more_lines === 1 ? "" : "s"}: masp_tool_find {path: "skills"}`)
  if (start.resume?.length) {
    lines.push(RESUME_LINE)
    for (const card of start.resume) lines.push(`- ${card.path}: ${one(card.line)} Read: ${readCall(card.path)}`)
    lines.push(REPORT_LINE)
  }
  return lines
}
