import { parse as parseYaml } from "yaml"
import { checkRule, checkSkillMasp, findCitations, REGISTRY_LIMITS, SkillKeys, type Checked, type FoundCitation, type RuleMeta, type SkillMasp } from "@masp/shared"

// LLD 17: what MainSpace makes of a rule file and of a skill file before anything is stored. Everything here is a
// pure function of the file's text: the same text always gives the same rule, sections and keys, with no model, clock
// or network (§9.3). "Library" is this server's name for LLD 17's registry of rules and skills, because `registry.ts`
// is the registry of Agents.

export type ParsedRule = { meta: RuleMeta; body: string; cites: FoundCitation[] }

export type Section = {
  // The section's place below its skill: "" for what stands before the first sub-heading, then `before-you-tag`,
  // `publishing/dry-run`. A part of an over-long section is `publishing~2`.
  path: string
  title: string
  level: number
  // The section's small context, shown beside its path wherever it is listed or found (§8.3): the one sentence its
  // author wrote about it (`about`), and "" here when there is none. The words most its own take that place once
  // all the sections of its skill are known (`ownWords`).
  summary: string
  // Its first sentence: what the word channel reads beside the text when its author wrote no sentence about it.
  first: string
  text: string
  tokens: number
  keys?: SkillKeys
  required: boolean
  inject: boolean
  cites: FoundCitation[]
  derived: DerivedKeys
}

export type DerivedKeys = { commands: string[]; paths: string[]; tools: string[] }

export type ParsedSkill = { name: string; description: string; masp: SkillMasp; body: string; sections: Section[] }

const refuse = (reason: string) => ({ ok: false as const, reason })

// One text for one content: line ends, trailing spaces and the blank lines at both ends do not make a new revision.
export function normalizeText(text: string): string {
  return text.replace(/^﻿/, "").replace(/\r\n?/g, "\n").split("\n").map((l) => l.replace(/[ \t]+$/, "")).join("\n").trim()
}

export function splitFrontMatter(text: string): Checked<{ meta: unknown; body: string }> {
  const clean = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n")
  if (!/^---[ \t]*\n/.test(clean)) return { ok: true, value: { meta: {}, body: clean } }
  const end = /\n---[ \t]*(?:\n|$)/.exec(clean.slice(3))
  if (!end) return refuse("the front matter is not closed: a line with `---` is missing")
  const yaml = clean.slice(3, 3 + end.index)
  const body = clean.slice(3 + end.index + end[0].length)
  try {
    const meta: unknown = parseYaml(yaml) ?? {}
    if (typeof meta !== "object" || Array.isArray(meta)) return refuse("the front matter is not a set of fields")
    return { ok: true, value: { meta, body } }
  } catch (error) {
    return refuse(`the front matter does not parse: ${error instanceof Error ? error.message.split("\n")[0] : "invalid YAML"}`)
  }
}

// A file whose body is empty or holds only comment placeholders is not catalogued (§9.3).
function hasText(body: string): boolean {
  return body.replace(/<!--[\s\S]*?-->/g, "").trim().length > 0
}

export function parseRuleFile(text: string): Checked<ParsedRule> {
  const split = splitFrontMatter(text)
  if (!split.ok) return split
  const body = normalizeText(split.value.body)
  if (!hasText(body)) return refuse("the file is empty: a rule needs its text")
  const checked = checkRule(split.value.meta, body)
  if (!checked.ok) return checked
  return { ok: true, value: { meta: checked.value, body, cites: findCitations(body).filter((c) => c.kind !== "file") } }
}

const HEADING = /^ {0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/
const SECTION_CHARS = REGISTRY_LIMITS.sectionTokens * 4
const ABOUT = /(?:^|;)\s*about\s+"([^"]*)"\s*(?=;|$)/

export function slugOf(title: string): string {
  return title.toLowerCase().replace(/`/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "section"
}

type Line = { text: string; code: boolean; lang?: string }

// Marks which lines stand inside a fenced code block, so a `#` line in one is never taken for a heading.
function markLines(markdown: string): Line[] {
  const out: Line[] = []
  let fence: { char: string; length: number; lang: string } | undefined
  for (const text of markdown.split("\n")) {
    const mark = FENCE.exec(text)
    if (fence) {
      const closes = mark && mark[1]![0] === fence.char && mark[1]!.length >= fence.length && !mark[2]!.trim()
      out.push({ text, code: true, lang: fence.lang })
      if (closes) fence = undefined
    } else if (mark) {
      fence = { char: mark[1]![0]!, length: mark[1]!.length, lang: mark[2]!.trim().split(/\s+/)[0]!.toLowerCase() }
      out.push({ text, code: true, lang: fence.lang })
    } else out.push({ text, code: false })
  }
  return out
}

// `<!-- masp: when.commands ["git tag v*"]; required -->` under a heading gives that section its own keys (§7.1), and
// `<!-- masp: about "When a release tag is refused." -->` the one sentence shown beside its path in a search (§8.3).
function sectionMarks(lines: Line[]): Checked<{ keys?: SkillKeys; required: boolean; inject: boolean; about: string }> {
  const when: Record<string, unknown> = {}
  let required = false, inject = false, any = false, about = ""
  for (const line of lines) {
    if (line.code) continue
    const m = /^\s*<!--\s*masp:(.*?)-->\s*$/.exec(line.text)
    if (!m) continue
    // The sentence is taken out first, because it may hold a `;` of its own.
    let marks = m[1]!
    const said = ABOUT.exec(marks)
    if (said) {
      about = said[1]!.replace(/\s+/g, " ").trim()
      if (!about || about.length > REGISTRY_LIMITS.about) return refuse(`a section's \`about\` is one sentence of at most ${REGISTRY_LIMITS.about} characters`)
      marks = `${marks.slice(0, said.index)};${marks.slice(said.index + said[0].length)}`
    }
    for (const part of marks.split(";").map((p) => p.trim()).filter(Boolean)) {
      if (part === "required") required = true
      else if (part === "inject") inject = true
      else {
        const key = /^when\.([a-z]+)\s+(\[.*\])$/.exec(part)
        if (!key) return refuse(`a section mark is not understood: "${part}"`)
        try { when[key[1]!] = JSON.parse(key[2]!); any = true } catch { return refuse(`a section mark's list does not parse: "${part}"`) }
      }
    }
  }
  if (!any) return { ok: true, value: { required, inject, about } }
  const keys = SkillKeys.safeParse(when)
  if (!keys.success) return refuse(`a section mark is not valid: ${keys.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`)
  if (inject && !keys.data.commands && !keys.data.paths && !keys.data.tools) return refuse("`inject` needs `commands`, `paths` or `tools` on the same section")
  return { ok: true, value: { keys: keys.data, required, inject, about } }
}

// Where a relative link leads (§7.4): it is read from the folder of the file that holds it, as every Markdown reader
// does, so `references/a.md` linking `b.md` means `references/b.md`. A link that climbs out of the skill's folder is
// left as written, and so resolves to nothing. Pure.
export function linkedFile(from: string, target: string): string {
  const parts = from.split("/").slice(0, -1)
  for (const part of target.split("/")) {
    if (part === "" || part === ".") continue
    if (part === "..") { if (!parts.length) return target; parts.pop() } else parts.push(part)
  }
  return parts.join("/")
}

// The words a question is searched by (§8.2): its words of two letters or more, without the ones every text has. A
// question made of those alone has no words to search by. Pure.
const FILLER = new Set("a an and are as at be because been before but by can did do does for from had has have how i if in into is it its me my of on one or our out so some than that the their them then there these this those to up was we were what when where which who why will with would you your".split(" "))
export function queryWords(query: string, keywords: readonly string[] = []): string[] {
  const of = (text: string) => (text.toLowerCase().match(/[a-z0-9_]{2,}/g) ?? []).filter((word) => !FILLER.has(word))
  // The sentence's own words first, then the words of the keywords its caller added: up to 12 and 28 more.
  return [...new Set([...new Set(of(query))].slice(0, 12).concat(of(keywords.join(" "))))].slice(0, 40)
}

function firstSentence(lines: Line[]): string {
  const first: string[] = []
  for (const line of lines.slice(1)) {
    if (line.code || /^\s*<!--.*-->\s*$/.test(line.text) || HEADING.test(line.text)) { if (first.length) break; continue }
    if (!line.text.trim()) { if (first.length) break; continue }
    first.push(line.text.trim())
  }
  const text = first.join(" ").replace(/[*_`]/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
  const sentence = /^(.*?[.!?])(?:\s|$)/.exec(text)?.[1] ?? text
  return sentence.length > 160 ? `${sentence.slice(0, 157)}...` : sentence
}

// §8.3: the small context of a section whose author wrote none, with no model: the words most its own. A word counts
// by how often the section says it (a word of its heading three times) and by how few of the skill's sections say it;
// words that count the same stand in the order the section says them, so the same skill always gives the same words.
// A section's first sentence was this context before: it was empty for one section in six and often said nothing
// (measured, §14.1). Pure.
export function ownWords(sections: readonly { title: string; text: string }[], count = 8): string[][] {
  const wordsOf = (text: string) => (text.replace(/<!--[\s\S]*?-->/g, " ").toLowerCase().match(/[a-z0-9_]{3,}/g) ?? []).filter((word) => /[a-z]/.test(word) && !FILLER.has(word))
  const said = sections.map((section) => {
    const times = new Map<string, number>()
    for (const word of wordsOf(section.text)) times.set(word, (times.get(word) ?? 0) + 1)
    for (const word of wordsOf(section.title)) times.set(word, (times.get(word) ?? 0) + 2)
    return times
  })
  const holders = new Map<string, number>()
  for (const times of said) for (const word of times.keys()) holders.set(word, (holders.get(word) ?? 0) + 1)
  return said.map((times) => [...times]
    .map(([word, n], at) => ({ word, at, weight: n * Math.log(1 + sections.length / holders.get(word)!) }))
    .sort((a, b) => b.weight - a.weight || a.at - b.at).slice(0, count).map((x) => x.word))
}

const SHELLS = new Set(["sh", "bash", "shell", "zsh", "console", "shellsession", "powershell", "pwsh", "ps1", "cmd", "bat"])
const NOT_KEYS = new Set(["cd", "echo", "export", "set", "source", "exit", "true", "false", "if", "then", "fi", "for", "do", "done", "else"])
// Git's everyday steps are in almost every session; a skill that shows one would be pointed at by every such call. A skill
// about them declares its keys.
const EVERYDAY_GIT = new Set(["add", "commit", "status", "diff", "log", "show", "checkout", "switch", "restore", "branch", "fetch", "pull", "push", "stash", "clone", "init", "remote"])

// §4.4: a section that declares no keys still has to be found by the check, so keys are derived from what it says,
// with no model: the commands in its shell blocks (the program and its first sub-command), the file paths and globs
// in its code spans, and the tools it names. Which of them are distinctive enough to keep is decided where all the
// entries of a scope are known.
export function deriveKeys(markdown: string): DerivedKeys {
  const commands = new Set<string>(), paths = new Set<string>(), tools = new Set<string>()
  for (const line of markLines(markdown)) {
    if (line.code) {
      if (!line.lang || !SHELLS.has(line.lang) || FENCE.test(line.text)) continue
      for (const part of line.text.split(/&&|\|\||[;|]/)) {
        const words = part.trim().replace(/^(?:[$>#]|PS>)\s+/, "").replace(/^sudo\s+/, "").split(/\s+/).filter(Boolean)
        const program = words[0]
        if (!program || !/^[a-z][a-z0-9._-]*$/.test(program) || NOT_KEYS.has(program) || part.trim().startsWith("#")) continue
        const sub = words[1] && /^[a-z][a-z0-9-]*$/.test(words[1]) ? ` ${words[1]}` : ""
        if (program === "git" && (!sub || EVERYDAY_GIT.has(words[1]!))) continue
        commands.add(`${program}${sub}*`)
      }
      continue
    }
    for (const span of line.text.matchAll(/`([^`\s]+)`/g)) {
      const value = span[1]!
      if (/^(masp_[a-z_]+|mcp__[A-Za-z0-9_-]+__[A-Za-z0-9_-]+)$/.test(value)) tools.add(value)
      else if (!/^[a-z][a-z0-9+.-]*:/i.test(value) && /^[\w.*@~-]+(\/[\w.*@-]+)+$/.test(value) && (/\.[a-z0-9]{1,8}$/i.test(value) || value.includes("*"))) paths.add(value.replace(/^\.\//, ""))
    }
  }
  const cap = (set: Set<string>) => [...set].slice(0, REGISTRY_LIMITS.patterns)
  return { commands: cap(commands), paths: cap(paths), tools: cap(tools) }
}

// How much two texts share: the Jaccard overlap of their three-word shingles, from 0 to 1 (§9.2). Two texts that say
// nearly the same in nearly the same words are marked as a possible conflict; no model reads either.
export function textOverlap(a: string, b: string): number {
  const shingles = (text: string) => {
    const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? []
    const out = new Set<string>()
    for (let i = 0; i + 3 <= words.length; i++) out.add(`${words[i]} ${words[i + 1]} ${words[i + 2]}`)
    return out.size ? out : new Set(words)
  }
  const x = shingles(a), y = shingles(b)
  if (!x.size || !y.size) return 0
  let shared = 0
  for (const s of x) if (y.has(s)) shared++
  return shared / (x.size + y.size - shared)
}

// Parts of at most about 1,500 tokens, cut between paragraphs and never inside a code block.
function splitLong(lines: Line[]): Line[][] {
  const parts: Line[][] = []
  let part: Line[] = [], size = 0
  for (const [i, line] of lines.entries()) {
    part.push(line)
    size += line.text.length + 1
    const next = lines[i + 1]
    if (size >= SECTION_CHARS * 0.75 && !line.text.trim() && !line.code && next && !next.code) { parts.push(part); part = []; size = 0 }
  }
  if (part.length) parts.push(part)
  return parts
}

// §7.3: a skill is never served whole. Every heading outside a code block starts a section, named by the headings
// above it; the first top heading is the skill's own title, and what stands under it is the section "". ATX headings
// (`#`) only: an underlined heading does not start a section.
export function cutSections(markdown: string): Checked<Section[]> {
  const lines = markLines(normalizeText(markdown))
  const raw: { level: number; title: string; lines: Line[] }[] = [{ level: 0, title: "", lines: [] }]
  for (const line of lines) {
    const m = line.code ? undefined : HEADING.exec(line.text)
    if (m) raw.push({ level: m[1]!.length, title: m[2]!.trim(), lines: [line] })
    else raw.at(-1)!.lines.push(line)
  }
  const titleIndex = raw.findIndex((s) => s.level > 0)
  const titled = titleIndex > 0 && raw[titleIndex]!.level === 1 && !raw[0]!.lines.some((l) => l.text.trim())
  const sections: Section[] = []
  const stack: { level: number; slug: string }[] = []
  const taken = new Set<string>()
  for (const [index, section] of raw.entries()) {
    if (index === 0 && titled) continue
    const root = section.level === 0 || (titled && index === titleIndex)
    let path = ""
    if (!root) {
      while (stack.length && stack.at(-1)!.level >= section.level) stack.pop()
      const parent = stack.map((s) => s.slug).join("/")
      let slug = slugOf(section.title)
      for (let n = 2; taken.has(parent ? `${parent}/${slug}` : slug); n++) slug = `${slugOf(section.title)}-${n}`
      stack.push({ level: section.level, slug })
      path = parent ? `${parent}/${slug}` : slug
    }
    if (root && !section.lines.slice(section.level ? 1 : 0).some((l) => l.text.trim())) continue
    taken.add(path)
    const marks = sectionMarks(section.lines)
    if (!marks.ok) return refuse(`${section.title || "the opening section"}: ${marks.reason}`)
    const whole = section.lines.map((l) => l.text).join("\n").trim()
    const parts = whole.length > SECTION_CHARS ? splitLong(section.lines) : [section.lines]
    for (const [n, part] of parts.entries()) {
      const text = part.map((l) => l.text).join("\n").trim()
      sections.push({
        path: n === 0 ? path : `${path}~${n + 1}`,
        title: n === 0 ? section.title : `${section.title} (${n + 1})`,
        level: section.level,
        summary: n === 0 ? marks.value.about : "",
        first: firstSentence(n === 0 ? part : [{ text: "", code: false }, ...part]),
        text,
        tokens: Math.ceil(text.length / 4),
        ...(marks.value.keys ? { keys: marks.value.keys } : {}),
        required: marks.value.required,
        inject: marks.value.inject,
        cites: findCitations(text),
        derived: marks.value.keys ? { commands: [], paths: [], tools: [] } : deriveKeys(text),
      })
    }
  }
  return { ok: true, value: sections }
}

export function parseSkillFile(text: string): Checked<ParsedSkill> {
  if (text.length > REGISTRY_LIMITS.skillChars) return refuse(`a skill file is at most ${REGISTRY_LIMITS.skillChars} characters; this one has ${text.length}`)
  const split = splitFrontMatter(text)
  if (!split.ok) return split
  const meta = split.value.meta as Record<string, unknown>
  const name = typeof meta.name === "string" ? meta.name.trim() : ""
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) return refuse("`name` is missing or is not lowercase letters, digits and hyphens (at most 64)")
  const description = typeof meta.description === "string" ? meta.description.trim() : ""
  if (!description) return refuse("`description` is missing")
  if (description.length > 1024) return refuse("`description` is at most 1,024 characters")
  const masp = checkSkillMasp(meta.masp)
  if (!masp.ok) return refuse(`masp: ${masp.reason}`)
  const body = normalizeText(split.value.body)
  if (!hasText(body)) return refuse("the file is empty: a skill needs its text")
  const sections = cutSections(body)
  if (!sections.ok) return sections
  return { ok: true, value: { name, description, masp: masp.value, body, sections: sections.value } }
}
