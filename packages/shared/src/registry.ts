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
  return text.split(/&&|\|\||[;|\n]/).map(squeeze).filter(Boolean)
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
      const target = m[1]!
      if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("/") || target.startsWith("\\")) continue
      add("file", target.replace(/^\.\//, ""))
    }
  }
  return found
}
