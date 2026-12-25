import { REGISTRY_LIMITS, type Seen } from "@masp/shared"
import type { Repository } from "../db/repository.js"
import type { LibraryService, RuleInForce } from "./library.js"

// LLD 17 §8: what `masp_tool_find` answers on the `rules` and `skills` branches. Three routes, cheapest first: a key (a
// task), a path, then a search. Everything is read from the current revisions at the moment of the call (§9.5), and the
// same entries and the same question always give the same answer.

export type Named = { path: string; line: string; count?: number }
export type RuleText = { path: string; title: string; text: string }
export type SectionText = { path: string; title: string; text: string; rules: RuleText[]; rule_paths: string[]; cites: string[] }

export type FindAnswer =
  | { kind: "rule"; rule: RuleText }
  | { kind: "section"; section: SectionText; parent: string; siblings: Named[] }
  | { kind: "list"; path: string; items: Named[]; more: number }
  | { kind: "task"; task: string; rules: RuleText[]; rule_paths: string[]; section?: SectionText; sections: Named[] }
  | { kind: "search"; confident: boolean; section?: SectionText; rules: RuleText[]; paths: Named[]; ideas: Named[] }
  | { kind: "none"; path: string }

export type FindInput = { path: string; task?: string | undefined; query?: string | undefined }

const NO_SEEN: Seen = { rules: new Set(), sections: new Set() }
const words = (text: string) => new Set(text.toLowerCase().match(/[a-z0-9_]{2,}/g) ?? [])
const under = (path: string, base: string) => path === base || path.startsWith(`${base}/`)
// The first result has to lead the second by this much before its text is given unasked. A placeholder until the
// evaluation of §8.6 sets it.
const CONFIDENT_LEAD = 1.5
// A place that holds more than twenty names is listed as at most twenty groups of names in order, `[first:last]`
// (§7.3: no listing is longer than twenty lines). A group is a way to list, not a place: no entry's path holds one, so
// adding entries moves none. `:` cannot be part of a name.
const GROUP = /^(.*)\/\[([^:\]/]+):([^:\]/]+)\]$/
type Range = [first: string, last: string]

export class LibraryFind {
  constructor(private readonly library: LibraryService, private readonly repo: Repository) {}

  find(spaceKey: string, input: FindInput, seen: Seen = NO_SEEN): FindAnswer {
    const asked = input.path.replace(/\/+$/, "")
    const group = GROUP.exec(asked)
    const path = group ? group[1]! : asked
    const range: Range | undefined = group ? [group[2]!, group[3]!] : undefined
    const branch = path.split("/")[0]
    if (branch === "rules") return this.rules(spaceKey, path, input, range, asked)
    if (branch === "skills") return input.task ? this.task(spaceKey, input.task, seen) : input.query ? this.search(spaceKey, path, input.query, seen, range) : this.skills(spaceKey, path, seen, range, asked)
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
    if (input.task) {
      const matched = all.filter((r) => r.when && r.when !== "always" && r.when.tasks?.includes(input.task!))
      return { kind: "task", task: input.task, rules: matched.slice(0, REGISTRY_LIMITS.rulesPerAction).map((r) => this.ruleText(r)), rule_paths: matched.slice(REGISTRY_LIMITS.rulesPerAction).map((r) => r.path), sections: [] }
    }
    if (input.query) {
      const said = words(input.query)
      const scored = all.filter((r) => under(r.path, path)).map((rule) => {
        const title = words(`${rule.path} ${rule.title}`), body = words(rule.text)
        let score = 0
        for (const w of said) score += (title.has(w) ? 4 : 0) + (body.has(w) ? 1 : 0)
        return { rule, score }
      }).filter((s) => s.score > 0).sort((a, b) => b.score - a.score || (a.rule.path < b.rule.path ? -1 : 1))
      return { kind: "search", confident: scored.length > 0, rules: scored.slice(0, REGISTRY_LIMITS.rulesPerAction).map((s) => this.ruleText(s.rule)), paths: scored.slice(REGISTRY_LIMITS.rulesPerAction, REGISTRY_LIMITS.rulesPerAction + 5).map((s) => ({ path: s.rule.path, line: s.rule.title })), ideas: [] }
    }
    const exact = range ? undefined : all.find((r) => r.path === path)
    if (exact) return { kind: "rule", rule: this.ruleText(exact) }
    const { items, more } = this.children(path, all.map((r) => ({ path: r.path, line: r.title })), range)
    return items.length ? { kind: "list", path: asked, items, more } : { kind: "none", path: asked }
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
      const description = this.repo.getSkillRevision(skill.current_revision!)!.description
      line.set(skill.id, description)
      return { path: `skills/${skill.path}`, line: description }
    })
    return [...own, ...this.library.alsoPlaces(spaceKey).map((p) => ({ path: `skills/${p.path}`, line: line.get(p.skill.id) ?? "" }))]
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
    const { items, more } = this.children(path, this.skillEntries(spaceKey), range)
    return items.length ? { kind: "list", path: asked, items, more } : { kind: "none", path: asked }
  }

  // The key route (§8.1): name the task and get its rules and the section that is for it, with no search.
  private task(spaceKey: string, task: string, seen: Seen): FindAnswer {
    const rules = this.rules(spaceKey, "rules", { path: "rules", task }, undefined, "rules")
    const sections = this.library.keyTable(spaceKey).sections.filter((s) => !s.derived && s.keys.tasks?.includes(task))
    const first = sections[0] && this.section(spaceKey, sections[0].path, seen)
    return { kind: "task", task, rules: rules.kind === "task" ? rules.rules : [], rule_paths: rules.kind === "task" ? rules.rule_paths : [], ...(first ? { section: first } : {}), sections: sections.slice(first ? 1 : 0).map((s) => ({ path: s.path, line: "" })) }
  }

  // The search route (§8.2, §8.3), on the lexical channel: the best section's text only when it clearly leads or its
  // name was asked for; otherwise no text, the ideas the candidates fall under and five paths. A search inside an idea
  // looks at that branch only, and finds a skill that names the idea as another of its own.
  private search(spaceKey: string, path: string, query: string, seen: Seen, range?: Range): FindAnswer {
    const also = new Map<string, string[]>()
    for (const place of path === "skills" ? [] : this.library.alsoPlaces(spaceKey)) also.set(place.skill.id, [...(also.get(place.skill.id) ?? []), `skills/${place.path}`])
    const inRange = (at: string) => { if (!range) return true; const name = at.slice(path.length + 1).split("/")[0] ?? ""; return name >= range[0] && name <= range[1] }
    const inScope = (hit: { path: string; entry_id: string }) => (under(hit.path, path) && inRange(hit.path)) || (also.get(hit.entry_id) ?? []).some((place) => under(place, path) && inRange(place))
    const hits = this.library.searchLexical(spaceKey, query, path === "skills" && !range ? 40 : 400).filter(inScope)
    const sections = hits.filter((h) => h.kind === "section")
    const best = sections[0]
    if (!best) return { kind: "search", confident: false, rules: [], paths: [], ideas: [] }
    const said = words(query)
    const named = best.path.split("/").slice(1).every((part) => part.split(/[-~]/).some((w) => said.has(w)))
    const confident = named || !sections[1] || Math.abs(best.score) >= Math.abs(sections[1].score) * CONFIDENT_LEAD
    const section = confident ? this.section(spaceKey, best.path, seen) : undefined
    const rest = sections.slice(section ? 1 : 0, 5).map((h): Named => ({ path: h.path, line: h.summary }))
    const ideas = new Map<string, number>()
    // The ideas the best candidates fall under (§8.3), not those of every weak match.
    if (!section) for (const hit of sections.slice(0, 5)) { const idea = hit.path.split("/").slice(0, 2).join("/"); ideas.set(idea, (ideas.get(idea) ?? 0) + 1) }
    return { kind: "search", confident: !!section, ...(section ? { section } : {}), rules: [], paths: rest, ideas: [...ideas].map(([p, count]) => ({ path: p, line: "", count })) }
  }
}
