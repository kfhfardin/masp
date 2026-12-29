import { REGISTRY_LIMITS, REPORT_LINE, type Seen } from "@masp/shared"
import type { Repository } from "../db/repository.js"
import type { LibraryService, RuleInForce } from "./library.js"
import type { LibraryEmbed } from "./libraryEmbed.js"
import { queryWords } from "./libraryParse.js"

// LLD 17 §8: what `masp_tool_find` answers on the `rules` and `skills` branches. Three routes, cheapest first: a task,
// a path, then a search. Everything is read from the current revisions at the moment of the call (§9.5), and the same
// entries and the same question always give the same answer.

export type Named = { path: string; line: string; count?: number }
export type RuleText = { path: string; title: string; text: string }
export type SectionText = { path: string; title: string; text: string; rules: RuleText[]; rule_paths: string[]; cites: string[] }
// A skill as a task's answer shows it: its path, its description and the sections of it that matched the task.
export type Card = { path: string; line: string; parts: string[] }
// A skill a task's answer serves whole (§7.8): its path, its description and its text.
export type Whole = { path: string; line: string; text: string }

export type FindAnswer =
  | { kind: "rule"; rule: RuleText }
  | { kind: "section"; section: SectionText; parent: string; siblings: Named[] }
  | { kind: "list"; path: string; items: Named[]; more: number }
  | { kind: "task"; task: string; rules: RuleText[]; rule_paths: string[]; section?: SectionText; whole?: Whole[]; skills: Card[]; report?: string }
  | { kind: "search"; confident: boolean; section?: SectionText; rules: RuleText[]; paths: Named[]; ideas: Named[]; hint?: string }
  | { kind: "none"; path: string }

// `keywords` are the caller's own: words the section it wants would hold. `asks` says its tool list has that input,
// so an unsure answer may ask for them.
// `whole`: the session can report, so a task's answer serves the skills it is sure of whole (§7.8); `inUse`: the skills
// this context already holds whole, which come as cards.
export type FindInput = { path: string; task?: string | undefined; query?: string | undefined; keywords?: string[] | undefined; vector?: Float32Array | undefined; asks?: boolean | undefined; whole?: boolean | undefined; inUse?: ReadonlySet<string> | undefined }

const NO_SEEN: Seen = { rules: new Set(), sections: new Set() }
const words = (text: string) => new Set(text.toLowerCase().match(/[a-z0-9_]{2,}/g) ?? [])
const under = (path: string, base: string) => path === base || path.startsWith(`${base}/`)
// The first result of the word channel has to lead the second by this much before its text is given unasked, when
// there is no meaning channel to agree with it. Measured (LLD 17 §14.1): on two corpora every answer it served was
// right but one, and it serves about one answer in five.
const CONFIDENT_LEAD = 1.5
// How rare a word is is counted over every section MainSpace holds, so while it holds few, one chance word looks
// decisive: the first then has to lead by more. Measured with one skill alone (§14.1): on held-out questions the
// answers served were right 95% of the time with this lead, 85% with the other.
const FEW_SECTIONS = 200
const FEW_LEAD = 2
// §8.2: how many candidates each channel gives, and the meaning channel's own bar when no word matched at all.
const CHANNEL_TOP = 50
const MEANING_SURE = 0.3
const MEANING_LEAD = 0.1
// With both channels: they have to name the same first, and it has to lead the next in the blended order by this much
// (one whole first place is 1). Measured on three sets (§14.1): the answers served this way were right 98%, 100% and,
// on another project's questions, 91%; agreement alone was right 92%, 98% and 85%.
const BLENDED_LEAD = 0.15
// §8.3: when MASP is not sure, the caller chooses. It gets up to ten candidates in MASP's order, each with its small
// context (its author's sentence, or the words most its own), and reads the one that fits. Measured on two corpora
// (§14.1): the right section is among ten 98% to 100% of the time, a caller that chooses is right 94% to 97% of the
// time on one machine's skills and 77% to 84% on another project's docs, where MASP's own first place is right 89%
// and 64%. Beside a text that was served, four more.
const CANDIDATES = 10
const BESIDE_TEXT = 4
const CHOOSE = "Candidates, best first, each with a line about it. Read the one that fits: masp_tool_find {path}."
const ASK = " If none fits, search again with `keywords`: 4 to 8 words the section you want would hold (the usual names, likely command, setting or error names, synonyms of your words)."
// §8.1, per task: the skills a task's answer shows, the sections each card names, and the length of a card's line.
// Measured (§14.1): from five cards of a skill's description and its matching headings, an agent picks
// the right skill 98% and 87% of the time; with every skill listed in its host, 92% and 78%.
const TASK_SKILLS = 5
const CARD_PARTS = 3
const CARD_LINE = 240
// §7.8: a task's answer serves whole the skills the search is sure of: the leading group, at most two, that leads the
// next skill by WHOLE_LEAD with words alone, within this many characters (about 8,000 tokens); the rest come as cards.
// Chosen on the dev half of the labelled questions (lead 1.2, two skills: the right skill whole 88%, a wrong one only 2%)
// and reported once on the held-out half (89%, 1%) and another project's docs (66%, 7%); the right skill was whole or a
// card in every answer (LLD 17 §14.1). With few sections the search's own FEW_LEAD holds.
const WHOLE_SKILLS = 2
const WHOLE_LEAD = 1.2
const WHOLE_CHARS = 32_000
const cut = (text: string, n: number) => (text.length > n ? `${text.slice(0, n - 3).trimEnd()}...` : text)
type Hit = { path: string; summary: string; entry_id: string; score: number }

// The two channels in one order (§8.2): each list's scores are brought to the same scale, the word channel by its best
// score and the meaning channel between its best and its last, and the two are added with equal weight. An entry only
// one channel found keeps that channel's half. Equal sums stand in the order of their paths, so the same lists always
// give the same order. Measured against fusion by rank on two corpora (§14.1): never worse, a few points better. Pure.
export function blend<T extends { path: string; score: number }>(words: readonly T[], meaning: readonly T[], weight = 0.5): (T & { blended: number })[] {
  const top = words[0]?.score || 1, hi = meaning[0]?.score ?? 1, lo = meaning[meaning.length - 1]?.score ?? 0
  const sums = new Map<string, T & { blended: number }>()
  for (const item of words) sums.set(item.path, { ...item, blended: (1 - weight) * (item.score / top) })
  for (const item of meaning) {
    const part = weight * (hi > lo ? (item.score - lo) / (hi - lo) : 1), held = sums.get(item.path)
    if (held) held.blended += part
    else sums.set(item.path, { ...item, blended: part })
  }
  return [...sums.values()].sort((a, b) => b.blended - a.blended || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}
// §7.8: the skills a task's answer serves whole. `order` is each skill once, by its best section's score, best first.
// The leading group is the fewest skills, at most `max`, that the next skill is clearly behind: `clear(last, next)`
// says so, with `next` undefined when no skill follows. None when no such group exists. Pure.
export function confidentSkills(order: readonly { id: string; score: number }[], clear: (last: number, next: number | undefined) => boolean, max: number): string[] {
  for (let k = 1; k <= Math.min(max, order.length); k++) if (clear(order[k - 1]!.score, order[k]?.score)) return order.slice(0, k).map((s) => s.id)
  return []
}

// A place that holds more than twenty names is listed as at most twenty groups of names in order, `[first:last]`
// (§7.3: no listing is longer than twenty lines). A group is a way to list, not a place: no entry's path holds one, so
// adding entries moves none. `:` cannot be part of a name.
const GROUP = /^(.*)\/\[([^:\]/]+):([^:\]/]+)\]$/
type Range = [first: string, last: string]

export class LibraryFind {
  constructor(private readonly library: LibraryService, private readonly repo: Repository) {}
  // The semantic channel, when the owner installed the embedding (§8.5). Without it every search runs on words.
  private embed: LibraryEmbed | undefined
  useEmbed(embed: LibraryEmbed): void { this.embed = embed }

  find(spaceKey: string, input: FindInput, seen: Seen = NO_SEEN): FindAnswer {
    const asked = input.path.replace(/\/+$/, "")
    const group = GROUP.exec(asked)
    const path = group ? group[1]! : asked
    const range: Range | undefined = group ? [group[2]!, group[3]!] : undefined
    const branch = path.split("/")[0]
    if (input.task) return this.task(spaceKey, input, seen)
    if (branch === "rules") return this.rules(spaceKey, path, input, range, asked)
    if (branch === "skills") return input.query ? this.search(spaceKey, path, input, seen, range) : this.skills(spaceKey, path, seen, range, asked)
    return { kind: "none", path: asked }
  }

  private ruleText(rule: RuleInForce): RuleText {
    return { path: rule.path, title: rule.title, text: rule.text }
  }

  // The names directly under one place of a tree, each with what it is or how many entries it holds (§7.3): never
  // more than twenty lines. More names than that are given as groups of names in order.
  private children(base: string, entries: { path: string; line: string }[], range?: Range): { items: Named[]; more: number } {
    const groups = new Map<string, { line: string; count: number; leaf: boolean }>()
    for (const entry of entries) {
      if (!under(entry.path, base) || entry.path === base) continue
      const name = entry.path.slice(base.length + 1).split("/")[0]!
      if (range && (name < range[0] || name > range[1])) continue
      const child = `${base}/${name}`
      const group = groups.get(child) ?? { line: "", count: 0, leaf: false }
      group.count++
      if (entry.path === child) { group.leaf = true; group.line = entry.line }
      groups.set(child, group)
    }
    const items = [...groups].sort(([a], [b]) => (a < b ? -1 : 1)).map(([path, g]): Named => (g.leaf && g.count === 1 ? { path, line: g.line } : { path, line: g.leaf ? g.line : "", count: g.count }))
    const limit = REGISTRY_LIMITS.ideaChildren
    if (items.length <= limit) return { items, more: 0 }
    const size = Math.ceil(items.length / limit)
    const grouped: Named[] = []
    for (let i = 0; i < items.length; i += size) {
      const part = items.slice(i, i + size)
      const first = part[0]!.path.slice(base.length + 1), last = part.at(-1)!.path.slice(base.length + 1)
      grouped.push({ path: `${base}/[${first}:${last}]`, line: `${first} to ${last}`, count: part.reduce((n, item) => n + (item.count ?? 1), 0) })
    }
    return { items: grouped, more: 0 }
  }

  private rules(spaceKey: string, path: string, input: FindInput, range: Range | undefined, asked: string): FindAnswer {
    const all = this.library.rulesFor(spaceKey)
    if (input.query) {
      const order = this.ruleOrder(spaceKey, all.filter((r) => under(r.path, path)), queryWords(input.query, input.keywords), input.vector)
      return { kind: "search", confident: order.length > 0, rules: order.slice(0, REGISTRY_LIMITS.rulesPerAction).map((r) => this.ruleText(r)), paths: order.slice(REGISTRY_LIMITS.rulesPerAction, REGISTRY_LIMITS.rulesPerAction + 5).map((r) => ({ path: r.path, line: r.title })), ideas: [] }
    }
    const exact = range ? undefined : all.find((r) => r.path === path)
    if (exact) return { kind: "rule", rule: this.ruleText(exact) }
    const { items, more } = this.children(path, all.map((r) => ({ path: r.path, line: r.title })), range)
    return items.length ? { kind: "list", path: asked, items, more } : { kind: "none", path: asked }
  }

  // The rules a sentence's words find, best first: a word in a rule's path or title counts four, in its text one; with
  // the embedding, that order and the rules' meaning blended (§8.2).
  private ruleOrder(spaceKey: string, rules: RuleInForce[], said: string[], vector: Float32Array | undefined): RuleInForce[] {
    const scored = rules.map((rule) => {
      const title = words(`${rule.path} ${rule.title}`), body = words(rule.text)
      let score = 0
      for (const w of said) score += (title.has(w) ? 4 : 0) + (body.has(w) ? 1 : 0)
      return { rule, score }
    }).filter((s) => s.score > 0).sort((a, b) => b.score - a.score || (a.rule.path < b.rule.path ? -1 : 1))
    const byPath = new Map(rules.map((r) => [r.path, r]))
    const near = vector && this.embed ? this.embed.nearestRules(spaceKey, vector, CHANNEL_TOP).filter((n) => byPath.has(n.path)) : []
    if (!near.length) return scored.map((s) => s.rule)
    return blend(scored.slice(0, CHANNEL_TOP).map((s) => ({ path: s.rule.path, score: s.score })), near.map((n) => ({ path: n.path, score: n.score }))).map((f) => byPath.get(f.path)!)
  }

  // A section as it is served: its text, the rules it cites as text unless this context already holds them, and the
  // rest of what it cites as paths (§7.4). What a cited entry cites is not followed.
  private section(spaceKey: string, path: string, seen: Seen): SectionText | undefined {
    const found = this.library.readSection(spaceKey, path)
    if (!found) return undefined
    const rules = new Map(this.library.rulesFor(spaceKey).map((r) => [r.path, r]))
    // The place it has now: a path that was asked for at a skill's old place, or under another idea it names, answers
    // with the skill's own.
    const at = found.section.path ? `skills/${found.skill.path}/${found.section.path}` : `skills/${found.skill.path}`
    const out: SectionText = { path: at, title: found.section.title || found.skill.name, text: found.section.text, rules: [], rule_paths: [], cites: [] }
    for (const cite of this.repo.citesFrom(found.section.revision_id)) {
      if (cite.from_section !== found.section.path || cite.state !== "resolved") continue
      if (cite.to_kind !== "rule") { out.cites.push(cite.to_kind === "skill" ? `skills/${cite.to_path}` : `skills/${found.skill.path}/${cite.to_path.replace(/\.md$/i, "")}`); continue }
      const rule = rules.get(`rules/${cite.to_path}`)
      if (rule && !seen.rules.has(rule.path)) out.rules.push(this.ruleText(rule))
      else out.rule_paths.push(`rules/${cite.to_path}`)
    }
    return out
  }

  // Every skill at its own place, and at each other idea it names (`masp.also`): a skill is often a leaf of more than one.
  private skillEntries(spaceKey: string): { path: string; line: string }[] {
    const line = new Map<string, string>()
    const own = this.library.skillsFor(spaceKey).map((skill) => {
      const description = this.descriptionOf(skill)
      line.set(skill.id, description)
      return { path: `skills/${skill.path}`, line: description }
    })
    return [...own, ...this.library.alsoPlaces(spaceKey).map((p) => ({ path: `skills/${p.path}`, line: line.get(p.skill.id) ?? "" }))]
  }

  private descriptionOf(skill: { current_revision: string | null }): string {
    return this.repo.getSkillRevision(skill.current_revision!)!.description
  }

  private skills(spaceKey: string, path: string, seen: Seen, range: Range | undefined, asked: string): FindAnswer {
    const section = range ? undefined : this.section(spaceKey, path, seen)
    if (section) {
      const skill = this.library.readSection(spaceKey, path)!.skill
      const base = `skills/${skill.path}`
      const all = this.repo.skillSections(skill.current_revision!).map((s) => ({ path: s.path ? `${base}/${s.path}` : base, line: s.summary }))
      const at = section.path
      const parent = at === base ? base.slice(0, base.lastIndexOf("/")) : at.slice(0, at.lastIndexOf("/"))
      return { kind: "section", section, parent, siblings: this.children(at === base ? base : parent, all).items.filter((s) => s.path !== at) }
    }
    // A skill with no text of its own before its first heading has no section at its own place: there its sections are listed
    // (and any skill under it), so a pointer to the skill (the check's "read it first") always answers.
    const own = range ? undefined : this.library.skillsFor(spaceKey).find((skill) => `skills/${skill.path}` === path)
    const entries = own ? this.repo.skillSections(own.current_revision!).map((s) => ({ path: `${path}/${s.path}`, line: s.summary })).concat(this.skillEntries(spaceKey)) : this.skillEntries(spaceKey)
    const { items, more } = this.children(path, entries, range)
    return items.length ? { kind: "list", path: asked, items, more } : { kind: "none", path: asked }
  }

  // The task route (§8.1, owner 2026-12-25): an Agent states each new task once, in one sentence, and is given what it
  // needs for it, unasked for the rest of that task. A rule or a section is for the task when a task it names is in
  // the sentence or the keywords (`release` in "cut the release", `migrate` in "a migration"); a rule also when the
  // sentence's words find it. The answer: three of those rules as text and the rest by path, a rule this context
  // holds by its path only (as a section's citations are given, §7.4); the text of the first section declared for the
  // task, unless this context read it; and five skills as cards, in the order of a search, each with the sections of it
  // that matched.
  private task(spaceKey: string, input: FindInput, seen: Seen): FindAnswer {
    const task = input.task!, said = queryWords(task, input.keywords)
    const names = (tasks: readonly string[] | undefined) => (tasks ?? []).some((t) => { const stem = t.replace(/e$/, ""); return said.some((w) => w.startsWith(stem)) })
    const all = this.library.rulesFor(spaceKey)
    const keyed = all.filter((r) => r.when && r.when !== "always" && names(r.when.tasks))
    const matched = [...keyed, ...this.ruleOrder(spaceKey, all, said, input.vector)].filter((r, i, list) => list.indexOf(r) === i)
    const rules = matched.filter((r) => !seen.rules.has(r.path)), held = matched.filter((r) => seen.rules.has(r.path)).map((r) => r.path)
    const declared = this.library.keyTable(spaceKey).sections.find((s) => !s.derived && !seen.sections.has(s.path) && names(s.keys.tasks))
    const section = declared && this.section(spaceKey, declared.path, seen)
    const skills = new Map(this.library.skillsFor(spaceKey).map((s) => [s.id, s]))
    const cards = new Map<string, Card>()
    const ranked = this.rank(spaceKey, "skills", { ...input, query: task })
    const whole = input.whole ? this.wholes(spaceKey, ranked, input.inUse) : []
    const served = new Set(whole.map((w) => w.path))
    for (const hit of ranked.sections) {
      const skill = skills.get(hit.entry_id)
      if (skill && served.has(`skills/${skill.path}`)) continue
      const card = cards.get(hit.entry_id) ?? (skill && cards.size < TASK_SKILLS ? { path: `skills/${skill.path}`, line: cut(this.descriptionOf(skill), CARD_LINE), parts: [] } : undefined)
      if (!card) continue
      if (card.parts.length < CARD_PARTS && hit.path !== card.path) card.parts.push(hit.path)
      cards.set(hit.entry_id, card)
    }
    // The section declared for the task is in a skill served whole now, or held whole by the context already (§7.8).
    const own = section && [...served, ...(input.inUse ?? [])].some((p) => section.path === p || section.path.startsWith(`${p}/`))
    return {
      kind: "task", task, rules: rules.slice(0, REGISTRY_LIMITS.rulesPerAction).map((r) => this.ruleText(r)), rule_paths: [...held, ...rules.slice(REGISTRY_LIMITS.rulesPerAction).map((r) => r.path)].slice(0, REGISTRY_LIMITS.rulePathsPerAction),
      ...(section && !own ? { section } : {}), ...(input.whole ? { whole } : {}), skills: [...cards.values()], ...(input.whole && (whole.length || cards.size) ? { report: REPORT_LINE } : {}),
    }
  }

  // §7.8: the skills a task's answer serves whole, by the same measure as a search's text (§8.3): with words alone, the
  // group leads the next skill by the lead a search needs; with the meaning channel too, by the blended lead, and both
  // channels' first skill is in it. Within WHOLE_CHARS, best first; a skill the context already holds whole is a card.
  private wholes(spaceKey: string, ranked: ReturnType<LibraryFind["rank"]>, inUse: ReadonlySet<string> | undefined): Whole[] {
    const both = ranked.meaning.length > 0 && ranked.lexical.length > 0
    const best = new Map<string, number>()
    for (const hit of ranked.sections) if (!best.has(hit.entry_id)) best.set(hit.entry_id, both ? (hit as Hit & { blended: number }).blended : hit.score)
    const order = [...best].map(([id, score]) => ({ id, score }))
    const lead = this.repo.ftsHolds(FEW_SECTIONS) ? WHOLE_LEAD : FEW_LEAD
    const clear = both ? (last: number, next: number | undefined) => next === undefined || last - next >= BLENDED_LEAD : (last: number, next: number | undefined) => next === undefined || last >= next * lead
    const ids = confidentSkills(order, clear, WHOLE_SKILLS)
    if (both && (!ids.includes(ranked.lexical[0]!.entry_id) || !ids.includes(ranked.meaning[0]!.entry_id))) return []
    const skills = new Map(this.library.skillsFor(spaceKey).map((s) => [s.id, s]))
    const out: Whole[] = []
    let chars = 0
    for (const id of ids) {
      const skill = skills.get(id)
      const whole = skill && this.library.wholeOf(spaceKey, `skills/${skill.path}`)
      if (!whole || inUse?.has(whole.path) || chars + whole.text.length > WHOLE_CHARS) continue
      chars += whole.text.length
      out.push({ path: whole.path, line: cut(whole.line, CARD_LINE), text: whole.text })
    }
    return out
  }

  // The search route (§8.2, §8.3). The best section's text comes back only when the two channels name the same first
  // and it clearly leads, or, with one channel alone, that channel's own lead is clear; otherwise no text: the ideas
  // the candidates fall under and ten candidates for the caller to choose from, each with its small context.
  private search(spaceKey: string, path: string, input: FindInput, seen: Seen, range?: Range): FindAnswer {
    const { lexical, meaning, blended, sections } = this.rank(spaceKey, path, input, range)
    const best = sections[0]
    if (!best) return { kind: "search", confident: false, rules: [], paths: [], ideas: [] }
    const lead = this.repo.ftsHolds(FEW_SECTIONS) ? CONFIDENT_LEAD : FEW_LEAD
    const wordsSure = !!lexical[0] && (!lexical[1] || lexical[0].score >= lexical[1].score * lead)
    const meaningSure = !!meaning[0] && meaning[0].score >= MEANING_SURE && (!meaning[1] || meaning[0].score - meaning[1].score >= MEANING_LEAD)
    // That a path's words were all in the question is no sign it is the answer: measured, such answers were right as
    // rarely as one time in two, so it is not asked.
    const confident = !meaning.length ? wordsSure : !lexical.length ? meaningSure : lexical[0]!.path === meaning[0]!.path && blended[0]!.blended - (blended[1]?.blended ?? 0) >= BLENDED_LEAD
    const section = confident ? this.section(spaceKey, best.path, seen) : undefined
    const rest = (section ? sections.slice(1, 1 + BESIDE_TEXT) : sections.slice(0, CANDIDATES)).map((h): Named => ({ path: h.path, line: h.summary }))
    const ideas = new Map<string, number>()
    // The ideas the best candidates fall under (§8.3), not those of every weak match.
    if (!section) for (const hit of sections.slice(0, 5)) { const idea = hit.path.split("/").slice(0, 2).join("/"); ideas.set(idea, (ideas.get(idea) ?? 0) + 1) }
    return { kind: "search", confident: !!section, ...(section ? { section } : {}), rules: [], paths: rest, ideas: [...ideas].map(([p, count]) => ({ path: p, line: "", count })), ...(section ? {} : { hint: CHOOSE + (input.asks && !input.keywords?.length ? ASK : "") }) }
  }

  // The sections under a place in the two channels' order (§8.2). The word channel searches by the sentence's words
  // and the caller's keywords; the meaning channel, when the embedding is installed, by the vector of both. A search
  // inside an idea looks at that branch only, and finds a skill that names the idea as another of its own.
  private rank(spaceKey: string, path: string, input: FindInput, range?: Range): { lexical: Hit[]; meaning: Hit[]; blended: (Hit & { blended: number })[]; sections: Hit[] } {
    const query = input.query!, vector = input.vector
    const also = new Map<string, string[]>()
    for (const place of path === "skills" ? [] : this.library.alsoPlaces(spaceKey)) also.set(place.skill.id, [...(also.get(place.skill.id) ?? []), `skills/${place.path}`])
    const inRange = (at: string) => { if (!range) return true; const name = at.slice(path.length + 1).split("/")[0] ?? ""; return name >= range[0] && name <= range[1] }
    const inScope = (hit: { path: string; entry_id: string }) => (under(hit.path, path) && inRange(hit.path)) || (also.get(hit.entry_id) ?? []).some((place) => under(place, path) && inRange(place))
    const hits = this.library.searchLexical(spaceKey, query, path === "skills" && !range ? 100 : 400, input.keywords).filter(inScope)
    // bm25 is better the lower it is: turned over, so a higher score is a better match in both channels.
    const lexical = hits.filter((h) => h.kind === "section").slice(0, CHANNEL_TOP).map((h) => ({ path: h.path, summary: h.summary, entry_id: h.entry_id, score: -h.score }))
    // The meaning channel looks at the sections of the skills most like the question and of the skills the words found
    // (§8.2: skills first, then sections), in the same scope.
    let meaning: Hit[] = []
    if (vector && this.embed) {
      const gone = this.library.goneSkills()
      const skills = new Set(this.embed.nearestSkills(spaceKey, vector).filter((s) => !gone.has(s.entry_id) && inScope(s)).slice(0, 20).map((s) => s.entry_id))
      for (const hit of lexical) skills.add(hit.entry_id)
      meaning = this.embed.nearestSections([...skills], vector, 400).filter(inScope).slice(0, CHANNEL_TOP)
    }
    const blended = meaning.length ? blend(lexical, meaning) : []
    return { lexical, meaning, blended, sections: meaning.length ? blended : lexical }
  }
}
