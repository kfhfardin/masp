import { REGISTRY_LIMITS, REGISTRY_TOOLS_CONTRACT, spaceOf, type CheckTexts, type CheckTextsRequest, type RegistryStart, type Seen } from "@masp/shared"
import type { AgentRow, Repository } from "../db/repository.js"
import type { FindRequest } from "./find.js"
import type { LibraryService } from "./library.js"
import type { FindAnswer, LibraryFind } from "./libraryFind.js"

// LLD 17 §10: what a context holds. The check runs in the adapter, on keys alone; MainSpace is asked only at a match,
// for the texts the hook will hand over. That request is the delivery, so MainSpace knows which rules a context was
// given, and it serves the sections, so it knows which ones were read. Both are kept here per Agent, in memory, and
// cleared when the Agent's context starts again. A lost record costs one repeated text and nothing else.

// `served`: the revision of each skill this context was last given a section of. What its Agent then writes, it wrote
// from that revision (§9.3).
type Held = { rules: Set<string>; sections: Set<string>; served: Map<string, string> }

export type LibraryChild = { path: string; kind: "rules" | "skills"; summary: string }

export class LibraryCheck {
  private readonly contexts = new Map<string, Held>()

  constructor(private readonly library: LibraryService, private readonly finder: LibraryFind, private readonly repo: Repository) {}

  private held(agentID: string): Held {
    let held = this.contexts.get(agentID)
    if (!held) {
      if (this.contexts.size > 5_000) this.contexts.clear()
      held = { rules: new Set(), sections: new Set(), served: new Map() }
      this.contexts.set(agentID, held)
    }
    return held
  }

  // The Agent's context is new (a new session, a clear, a compaction): nothing handed over before is in it.
  started(agentID: string): void {
    this.contexts.delete(agentID)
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
    }
    const read: string[] = []
    for (const path of inject) {
      if (texts[path] === undefined) continue
      held.sections.add(path)
      const skill = this.library.readSection(spaceKey, path)?.skill
      if (skill) this.count(() => { this.repo.bumpSkill(skill.id, "read") })
    }
    for (const path of (request.sections ?? []).slice(0, REGISTRY_LIMITS.textsPerRequest)) {
      if (held.sections.has(path)) { read.push(path); continue }
      const found = this.library.readSection(spaceKey, path)
      if (!found) continue
      this.count(() => { this.repo.bumpSkill(found.skill.id, "hinted") })
      // A pointer through a derived key: one more that has not been followed by a read (§4.4).
      if (!found.section.keys) this.count(() => { this.repo.bumpSectionUnread(found.section.revision_id, found.section.path); this.library.invalidate() })
    }
    if (request.counts) this.count(() => { this.repo.addChecks(agentID, request.counts!, Date.now()) })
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
    for (const id of request.conflicts ?? []) { const claim = this.library.claimConflict(id, agentID); if (claim) conflicts[id] = claim }
    return { texts, read: [...new Set(read)], ...(request.conflicts ? { conflicts } : {}) }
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
  find(agent: AgentRow, request: FindRequest & { task?: string | undefined }): FindAnswer | { error: string; hint: string } {
    const spaceKey = spaceOf(agent.directory).key
    const held = this.held(agent.id)
    const path = (request.path ?? "").replace(/^\/+|\/+$/g, "") || "skills"
    const answer = this.finder.find(spaceKey, { path, task: request.task, query: request.query }, held)
    if (answer.kind === "none") return { error: "NOT_FOUND", hint: `Nothing at ${answer.path}. List what exists with masp_tool_find {path: "rules"} or {path: "skills"}, or search: {path: "skills", query: "<your task in one sentence>"}.` }
    const section = answer.kind === "section" || answer.kind === "task" || answer.kind === "search" ? answer.section : undefined
    const rules = answer.kind === "rule" ? [answer.rule] : answer.kind === "task" || answer.kind === "search" ? [...answer.rules, ...(section?.rules ?? [])] : section?.rules ?? []
    for (const rule of rules) held.rules.add(rule.path)
    if (section) {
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
      { path: "rules", kind: "rules", summary: rules ? `${rules} rule${rules === 1 ? "" : "s"} of this MainSpace, by case. Before you plan a task: masp_tool_find {path: "rules", task: "<task>"}` : "No rules yet." },
      { path: "skills", kind: "skills", summary: skills ? `${skills} skill${skills === 1 ? "" : "s"}: how things are done here. Search with one sentence: masp_tool_find {path: "skills", query: "<your task>"}` : "No skills yet." },
    ]
  }
}
