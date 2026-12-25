import { KEYWORDS_TOOLS_CONTRACT, REGISTRY_LIMITS, REGISTRY_TOOLS_CONTRACT, TASK_CALL, TASK_STEP, TASK_TOOLS_CONTRACT, conflictLine, renderRegistryStart, spaceOf, type CheckTexts, type CheckTextsRequest, type RegistryStart, type Seen, type UsageCondition } from "@masp/shared"
import type { AgentRow, Repository } from "../db/repository.js"
import type { FindRequest } from "./find.js"
import type { LibraryService } from "./library.js"
import type { FindAnswer, LibraryFind } from "./libraryFind.js"
import type { LibraryEmbed } from "./libraryEmbed.js"

// LLD 17 §10: what a context holds. The check runs in the adapter, on keys alone; MainSpace is asked only at a match,
// for the texts the hook will hand over. That request is the delivery, so MainSpace knows which rules a context was
// given, and it serves the sections, so it knows which ones were read. Both are kept here per Agent, in memory, and
// cleared when the Agent's context starts again. A lost record costs one repeated text and nothing else.

// `served`: the revision of each skill this context was last given a section of. What its Agent then writes, it wrote
// from that revision (§9.3). `stated`: this context has stated a task (§8.1).
type Held = { rules: Set<string>; sections: Set<string>; served: Map<string, string>; stated: boolean }

export type LibraryChild = { path: string; kind: "rules" | "skills"; summary: string }

export class LibraryCheck {
  private readonly contexts = new Map<string, Held>()
  // LLD 17 §13: what MASP adds to a context is counted under its condition, in tokens of about four characters.
  private counter: ((agentID: string, condition: UsageCondition, tokens: number) => void) | undefined
  useCounter(count: NonNullable<LibraryCheck["counter"]>): void { this.counter = count }
  private spent(agentID: string, condition: UsageCondition, text: string | number): void {
    this.count(() => { this.counter?.(agentID, condition, typeof text === "number" ? text : Math.ceil(text.length / 4)) })
  }

  constructor(private readonly library: LibraryService, private readonly finder: LibraryFind, private readonly repo: Repository) {}

  private held(agentID: string): Held {
    let held = this.contexts.get(agentID)
    if (!held) {
      if (this.contexts.size > 5_000) this.contexts.clear()
      held = { rules: new Set(), sections: new Set(), served: new Map(), stated: false }
      this.contexts.set(agentID, held)
    }
    return held
  }

  // The Agent's context is new (a new session, a clear, a compaction): nothing handed over before is in it.
  started(agentID: string): void {
    this.contexts.delete(agentID)
    // A new context is given the rules for everything and the skill index (§6.3, §8.4).
    this.count(() => {
      const start = this.startFor(agentID)
      if (!start) return
      const rules = renderRegistryStart({ ...start, skills: 0, lines: [], more_lines: 0 }).join("\n"), index = renderRegistryStart({ ...start, rules: [], more_rules: 0 }).join("\n")
      if (rules) this.spent(agentID, "rule_always", rules)
      if (index) this.spent(agentID, "skill_index", index)
    })
  }

  seenOf(agentID: string): Seen {
    return this.held(agentID)
  }

  servedTo(agentID: string): (skillID: string) => string | undefined {
    return (skillID) => this.contexts.get(agentID)?.served.get(skillID)
  }

  // The texts a check hands over, fetched at the moment of the match so a stale key never delivers a stale text (§9.5):
  // each rule's, and a section's for `inject`. For a section the hook only points to, whether this context read it.
  // Counters are best effort and never fail the answer.
  deliver(agentID: string, spaceKey: string, request: CheckTextsRequest): CheckTexts {
    const held = this.held(agentID)
    const rules = (request.rules ?? []).slice(0, REGISTRY_LIMITS.textsPerRequest)
    const inject = (request.inject ?? []).slice(0, REGISTRY_LIMITS.textsPerRequest)
    const texts = this.library.texts(spaceKey, [...rules, ...inject])
    const inForce = new Map(this.library.rulesFor(spaceKey).map((r) => [r.path, r.id]))
    for (const path of rules) {
      if (texts[path] === undefined) continue
      held.rules.add(path)
      this.count(() => { this.repo.bumpRule(inForce.get(path)!, "delivered") })
      this.spent(agentID, (request.enforced ?? []).includes(path) ? "rule_enforce" : "rule_trigger", `[MASP rule] ${path}: ${texts[path]}`)
    }
    const read: string[] = []
    for (const path of inject) {
      if (texts[path] === undefined) continue
      held.sections.add(path)
      const skill = this.library.readSection(spaceKey, path)?.skill
      if (skill) this.count(() => { this.repo.bumpSkill(skill.id, "read") })
      this.spent(agentID, "skill_read", `[MASP skill] ${path}:\n${texts[path]}`)
    }
    for (const path of (request.sections ?? []).slice(0, REGISTRY_LIMITS.textsPerRequest)) {
      if (held.sections.has(path)) { read.push(path); continue }
      const found = this.library.readSection(spaceKey, path)
      if (!found) continue
      this.count(() => { this.repo.bumpSkill(found.skill.id, "hinted") })
      this.spent(agentID, (request.blocked ?? []).includes(path) ? "skill_block" : "skill_hint", `[MASP skill] ${path} applies to this action. Read it first: masp_tool_find {path: "${path}"}`)
      // A pointer through a derived key: one more that has not been followed by a read (§4.4).
      if (!found.section.keys) this.count(() => { this.repo.bumpSectionUnread(found.section.revision_id, found.section.path); this.library.invalidate() })
    }
    if (request.counts) this.count(() => { this.repo.addChecks(agentID, request.counts!, Date.now()) })
    // The hook's first edit or command in a context asks whether a task was stated (§8.1). When none was, the hook gives
    // the one line of TASK_STEP. A session whose tool list cannot state one in a sentence is never told to.
    const stated = request.stated ? held.stated || (this.repo.getAgent(agentID)?.tools_contract ?? 0) < TASK_TOOLS_CONTRACT : undefined
    if (stated === false) this.spent(agentID, "task_nudge", TASK_STEP)
    // What the hook did with them, for the owner's counts.
    for (const path of request.enforced ?? []) if (inForce.has(path)) this.count(() => { this.repo.bumpRule(inForce.get(path)!, "enforced") })
    for (const path of request.verified ?? []) if (inForce.has(path)) this.count(() => { this.repo.bumpRule(inForce.get(path)!, "verified") })
    for (const [paths, counter] of [[request.blocked ?? [], "required_blocks"], [request.missed ?? [], "misses"]] as const) {
      for (const path of paths) {
        if (counter === "misses" && held.sections.has(path)) { read.push(path); continue }
        const skill = this.library.readSection(spaceKey, path)?.skill
        if (skill) this.count(() => { this.repo.bumpSkill(skill.id, counter) })
      }
    }
    // A conflict the hook is about to hand over: this Agent asks its user, or is told who already is (§9.2).
    const conflicts: Record<string, { asker: string | null }> = {}
    for (const id of request.conflicts ?? []) {
      const claim = this.library.claimConflict(id, agentID)
      if (!claim) continue
      conflicts[id] = claim
      const pair = this.library.conflictsView().find((c) => c.id === id)
      if (pair) this.spent(agentID, "registry_conflict", conflictLine("rules", pair.a, pair.b, claim.asker))
    }
    return { texts, read: [...new Set(read)], ...(request.conflicts ? { conflicts } : {}), ...(stated !== undefined ? { stated } : {}) }
  }

  // The owner's view of the check itself: how many checks each Agent's hooks ran, found something in, ran late or could
  // not run.
  checks(): { agent_id: string; handle: string | null; platform: string | null; run: number; found: number; late: number; skipped: number }[] {
    return this.repo.listChecks().map(({ agent_id, run, found, late, skipped }) => { const agent = this.repo.getAgent(agent_id); return { agent_id, handle: agent?.handle ?? null, platform: agent?.platform ?? null, run, found, late, skipped } })
  }

  // What a new context of this Agent is told of the registry, for a session whose tool list has `task`.
  startFor(agentID: string): RegistryStart | undefined {
    const agent = this.repo.getAgent(agentID)
    if (!agent || (agent.tools_contract ?? 0) < REGISTRY_TOOLS_CONTRACT) return undefined
    const start = this.library.startFor(spaceOf(agent.directory).key)
    return start.rules.length || start.more_rules || start.skills ? start : undefined
  }

  private count(run: () => void): void {
    try { run() } catch { /* a counter is never worth failing the work it counts */ }
  }

  // What masp_tool_find answers under `rules` and `skills` for one Agent, as its context stands; what it serves as text
  // is then in that context.
  // §8.5: the question's own vector, made before the lookup when the embedding is installed; nothing otherwise.
  private embed: LibraryEmbed | undefined
  useEmbed(embed: LibraryEmbed): void { this.embed = embed; this.finder.useEmbed(embed) }
  async vectorOf(query: string): Promise<Float32Array | undefined> { return this.embed?.query(query) }

  find(agent: AgentRow, request: FindRequest & { task?: string | undefined; vector?: Float32Array | undefined }): FindAnswer | { error: string; hint: string } {
    const spaceKey = spaceOf(agent.directory).key
    const held = this.held(agent.id)
    const path = (request.path ?? "").replace(/^\/+|\/+$/g, "") || "skills"
    const answer = this.finder.find(spaceKey, { path, task: request.task, query: request.query, keywords: request.keywords, vector: request.vector, asks: (agent.tools_contract ?? 0) >= KEYWORDS_TOOLS_CONTRACT }, held)
    if (answer.kind === "none") return { error: "NOT_FOUND", hint: `Nothing at ${answer.path}. List what exists with masp_tool_find {path: "rules"} or {path: "skills"}, or search: {path: "skills", query: "<your task in one sentence>"}.` }
    const section = answer.kind === "section" || answer.kind === "task" || answer.kind === "search" ? answer.section : undefined
    // A task's answer: its rules and its cards. The section it serves is counted as every served section is, below.
    if (answer.kind === "task") { held.stated = true; this.spent(agent.id, "task_find", JSON.stringify({ rules: answer.rules, rule_paths: answer.rule_paths, skills: answer.skills })) }
    const rules = answer.kind === "rule" ? [answer.rule] : answer.kind === "task" || answer.kind === "search" ? [...answer.rules, ...(section?.rules ?? [])] : section?.rules ?? []
    for (const rule of rules) held.rules.add(rule.path)
    // What a lookup paid into the context: the section's text, and the text of the rules it cites.
    if (section?.rules.length) this.spent(agent.id, "skill_cite", section.rules.map((r) => r.text).join("\n"))
    if (section) {
      this.spent(agent.id, "skill_read", section.text)
      held.sections.add(section.path)
      const skill = this.library.readSection(spaceKey, section.path)?.skill
      if (skill) {
        if (skill.current_revision) {
          held.served.set(skill.id, skill.current_revision)
          const base = `skills/${skill.path}`
          const own = section.path === base ? "" : section.path.slice(base.length + 1)
          this.count(() => { this.repo.resetSectionUnread(skill.current_revision!, own); this.library.invalidate() })
        }
        this.count(() => { this.repo.bumpSkill(skill.id, "read") })
      }
    }
    return answer
  }

  // The two branches as the top of the tree shows them, beside the connectors and the secrets.
  top(agent: AgentRow): LibraryChild[] {
    const spaceKey = spaceOf(agent.directory).key
    const rules = this.library.rulesFor(spaceKey).length, skills = this.library.skillsFor(spaceKey).length
    return [
      { path: "rules", kind: "rules", summary: rules ? `${rules} rule${rules === 1 ? "" : "s"} of this MainSpace, by case. ${TASK_CALL}` : "No rules yet." },
      { path: "skills", kind: "skills", summary: skills ? `${skills} skill${skills === 1 ? "" : "s"}: how things are done here. ${TASK_CALL}` : "No skills yet." },
    ]
  }
}
