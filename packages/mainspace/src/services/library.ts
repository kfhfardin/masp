import { ENTRY_PATH, ID_PREFIX, LOCAL_PRINCIPAL_ID, REGISTRY_LIMITS, uuidv7, type KeyTable, type RuleKeyEntry, type RuleKeys, type SectionKeyEntry, type SkillName, type RegistryStart, type SkillKeys, type SkillMasp, type SkillReport } from "@masp/shared"
import { sha256hex } from "../crypto.js"
import type { ConflictRow, CiteRow, FtsHit, FtsRow, LibraryScope, RuleRevisionRow, RuleRow, SkillReportEntryRow, SkillRevisionRow, SkillRow, SkillSectionRow } from "../db/library.js"
import type { Repository } from "../db/repository.js"
import type { Ledger } from "./ledger.js"
import { cutSections, ownWords, normalizeText, parseRuleFile, parseSkillFile, slugOf, textOverlap, type DerivedKeys, type Section, queryWords, linkedFile } from "./libraryParse.js"

// §9.2: how long one Agent is the asker of a conflict before the next Agent that meets it asks, and how much two rules'
// texts have to share to be marked as a possible conflict.
const ASKING_MS = 30 * 60_000
const MARK_OVERLAP = 0.8
// §7.8: a report holds what an Agent wrote about its work, never a key. A text shaped like one is refused, not kept.
const KEYISH = /(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abpsr]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|mk_[A-Za-z0-9_-]{20,}|pk_[A-Za-z0-9_-]{20,}|Bearer\s+[A-Za-z0-9._-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/

// LLD 17: the registry of rules and skills in MainSpace. This file holds what happens to a rule: a rule file that is new
// or changed is a proposal that binds nobody, and it takes force only when the owner confirms it, by hand or through
// the Agent that carried its user's yes (§6.2, D13). Every write is one transaction with its ledger event (§9.5).

export class LibraryError extends Error {
  constructor(readonly code: "NOT_FOUND" | "INVALID_PATH" | "NOTHING_TO_CONFIRM" | "RETIRED" | "WAITING", message: string) { super(message) }
}

export type RuleSource = { scope: LibraryScope; space_key?: string; path: string; text: string; source_host?: string; source_path?: string; author_agent?: string }

export type ProposeOutcome =
  | { outcome: "refused"; reason: string }
  | { outcome: "proposed" | "waiting" | "unchanged"; rule_id: string; revision_id: string }

// A skill folder as it was found: its SKILL.md and the Markdown files beside it. `follows` is the revision the writer
// started from; a commit that follows anything but the current revision was changed apart (§9.5).
export type SkillSource = { scope: LibraryScope; space_key?: string; text: string; files?: { path: string; text: string }[]; follows?: string; apart?: boolean; allow_loosening?: boolean; source_host?: string; source_path?: string; author_agent?: string }

export type SkillOutcome =
  | { outcome: "refused"; reason: string }
  | { outcome: "current" | "unchanged"; skill_id: string; revision_id: string }
  | { outcome: "waiting" | "failed" | "conflict"; skill_id: string; revision_id: string; reason: string }

type Self = { id: string; path: string; sections: Set<string>; files: Set<string> }

// The Agent whose adapter found the files: its host, its space, and itself as the author of what it wrote.
export type Finder = { agent_id: string; platform: string; space_key: string }

// One line of an adapter's manifest (§9.1), and one entry it then sends. `written` says the adapter saw its Agent write
// the entry in this session, so a copy MainSpace has not seen before is that Agent's change and not a stranger's.
export type ManifestLine = { kind: "rule" | "skill"; scope: LibraryScope; key: string; sha256: string; sources?: string[] | undefined }
export type Upload = Omit<ManifestLine, "sources"> & { text: string; sources: string[]; files?: { path: string; text?: string | undefined }[]; written?: boolean }

export type CatalogueResult = { kind: "rule" | "skill"; scope: LibraryScope; key: string; outcome: ProposeOutcome["outcome"] | SkillOutcome["outcome"]; reason?: string }

// A rule as an Agent is given it.
export type RuleInForce = {
  id: string
  path: string
  scope: LibraryScope
  title: string
  when: "always" | RuleKeys | null
  verify: string | null
  enforce: boolean
  settles: string[] | null
  holds: string | null
  text: string
  revision: string
}

// One hash for one content: the order of the fields in the file does not make a new revision.
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => [k, canonical(v)]))
  return value
}

export class LibraryService {
  constructor(private readonly repo: Repository, private readonly ledger: Ledger, private readonly now: () => number, private readonly limits: { derivedUnread: number; absentMs: number } = { derivedUnread: REGISTRY_LIMITS.derivedUnread, absentMs: 7 * 24 * 3_600_000 }) {}

  // Where a citation of an entry that is not a skill's own leads (a rule's citation, or the check before a skill is stored).
  private resolveFor(kind: "rule" | "skill", path: string, scope: LibraryScope, spaceKey: string): string | null {
    return this.resolve(kind, path, scope, spaceKey, { id: "", path: "\u0000", sections: new Set(), files: new Set() })
  }

  // Whether one space, and not every space, holds what a citation names: an entry of every space may not cite it (§7.4).
  private spaceHolds(kind: "rule" | "skill", path: string): boolean {
    return kind === "rule" ? this.repo.anySpaceRule(path) : this.repo.spaceSkillPaths().some((p) => path === p || path.startsWith(`${p}/`))
  }

  // Whether something in force cites a skill: another skill's current revision, or a confirmed rule.
  private cited(skillID: string): boolean {
    return this.repo.citesTo("skill", skillID).some((c) => {
      if (c.from_kind === "rule") return this.repo.getRuleRevision(c.from_revision)?.state === "confirmed"
      const from = this.repo.getSkillRevision(c.from_revision)
      return from?.state === "current" && from.skill_id !== skillID
    })
  }

  // Gone from disk is not gone (§9.1): a skill whose every folder copy has been gone for the whole waiting time is no
  // longer in force, unless something cites it. Derived at each read, never stored: it is back as soon as a copy is.
  goneSkills(): Set<string> { return this.gone() }
  // Every write drops the kept key tables and tells the semantic index, which makes its vectors in the background (§8.5).
  private written: (() => void) | undefined
  onWrite(run: () => void): void { this.written = run }
  private wrote(): void { this.tables.clear(); try { this.written?.() } catch { /* the index is never worth failing a write */ } }
  private gone(): Set<string> {
    return new Set(this.repo.skillsAbsentSince(this.now() - this.limits.absentMs).filter((id) => !this.cited(id)))
  }

  // A rule in force at a place in the tree, as an entry of one scope sees it: its space's first, then every space's.
  private ruleAt(scope: LibraryScope, spaceKey: string, treePath: string): RuleRow | undefined {
    const path = treePath.startsWith("rules/") ? treePath.slice("rules/".length) : treePath
    const inForce = (rule: RuleRow | undefined) => (rule?.confirmed_revision && rule.state !== "retired" ? rule : undefined)
    return (scope === "space" ? inForce(this.repo.findRule("space", spaceKey, path)) : undefined) ?? inForce(this.repo.findRule("all", "", path))
  }

  // §9.2 step 1, with no model: two rules in force that say nearly the same in nearly the same words, and not the same
  // text, are marked as a possible conflict. Two rules that merely apply to the same action are not, and a space's rule at
  // the place of a rule of every space is precedence, not a conflict.
  private markRuleConflicts(rule: RuleRow, revision: RuleRevisionRow, now: number): void {
    let marked = 0
    for (const other of this.repo.rulesInForce(rule.space_key)) {
      if (other.rule.id === rule.id || other.rule.path === rule.path || other.revision.settles || other.revision.body === revision.body) continue
      if (textOverlap(other.revision.body, revision.body) < MARK_OVERLAP) continue
      const [a, b] = [rule.id, other.rule.id].sort() as [string, string]
      if (this.repo.findConflict(a, b)) continue
      // A rule set made from one template would mark every pair: one new rule marks a few at most.
      if (++marked > 5) break
      this.repo.insertConflict({ id: ID_PREFIX.registryConflict + uuidv7(now), a_kind: "rule", a_id: a, b_kind: "rule", b_id: b, found: "marked", now })
      this.ledger.append({ type: "conflict.found", actor: LOCAL_PRINCIPAL_ID, subject_kind: "rule", subject_id: rule.id, payload: { a: `rules/${rule.path}`, b: `rules/${other.rule.path}`, found: "marked" }, now })
    }
  }

  // A settlement in force settles every pair of the rules it names (§9.2 step 4). A pair no check had marked, which an
  // Agent met and asked about, is recorded with it.
  private applySettlement(settlement: RuleRow, settled: RuleRow[], carriedBy: string | undefined, now: number): void {
    for (let i = 0; i < settled.length; i++) for (let j = i + 1; j < settled.length; j++) {
      const [a, b] = [settled[i]!.id, settled[j]!.id].sort() as [string, string]
      let conflict = this.repo.findConflict(a, b)
      if (!conflict) {
        const id = ID_PREFIX.registryConflict + uuidv7(now)
        this.repo.insertConflict({ id, a_kind: "rule", a_id: a, b_kind: "rule", b_id: b, found: "met", now })
        conflict = this.repo.getConflict(id)!
      }
      if (conflict.state === "settled" && conflict.settlement === settlement.id) continue
      this.repo.setConflictSettled(conflict.id, settlement.id, now)
      this.ledger.append({ type: "conflict.settled", actor: LOCAL_PRINCIPAL_ID, subject_kind: "rule", subject_id: settlement.id, payload: { conflict: conflict.id, settlement: `rules/${settlement.path}`, carried_by: carriedBy ?? null }, now })
    }
  }

  // One asker at a time (§9.2 step 3): the first Agent a conflict is handed to asks its user; for half an hour any other
  // Agent handed the same pair is told who is asking. Null says this Agent is the one to ask.
  claimConflict(id: string, agentID: string): { asker: string | null } | undefined {
    const now = this.now()
    return this.repo.transaction(() => {
      const conflict = this.repo.getConflict(id)
      if (!conflict || conflict.state === "settled") return undefined
      if (conflict.state === "asking" && conflict.asker && conflict.asker !== agentID && now - (conflict.asked_at ?? 0) < ASKING_MS) return { asker: this.repo.getAgent(conflict.asker)?.handle ?? "another agent" }
      if (conflict.state !== "asking" || conflict.asker !== agentID) {
        this.repo.setConflictAsking(id, agentID, now)
        this.ledger.append({ type: "conflict.asking", actor: agentID, subject_kind: "rule", subject_id: conflict.a_id, payload: { conflict: id }, now })
      }
      return { asker: null }
    })
  }

  // The owner settles a conflict between two rules before any Agent asks (§9.2, §9.4): the answer is a settlement rule,
  // written and confirmed as the owner's.
  settleConflict(id: string, answer: { text: string; holds?: string }): { rule_id: string; path: string } {
    const conflict = this.repo.getConflict(id)
    if (!conflict) throw new LibraryError("NOT_FOUND", "no such conflict")
    const a = conflict.a_kind === "rule" ? this.repo.getRule(conflict.a_id) : undefined, b = conflict.b_kind === "rule" ? this.repo.getRule(conflict.b_id) : undefined
    if (!a || !b) throw new LibraryError("NOTHING_TO_CONFIRM", "two skills are settled by changing the skills, not by a rule")
    const settles = [`rules/${a.path}`, `rules/${b.path}`]
    if (answer.holds && !settles.includes(answer.holds)) throw new LibraryError("INVALID_PATH", "`holds` names one of the two rules")
    const space = a.scope === "space" ? a : b.scope === "space" ? b : undefined
    const path = `settled/${id.slice(-12).toLowerCase()}`
    const text = `---\ntitle: Settled ${a.path} and ${b.path}\nsettles: [${settles.join(", ")}]\n${answer.holds ? `holds: ${answer.holds}\n` : ""}---\n${answer.text}\n`
    const out = this.addRule({ scope: space ? "space" : "all", ...(space ? { space_key: space.space_key } : {}), path, text })
    if (out.outcome === "refused") throw new LibraryError("INVALID_PATH", out.reason)
    return { rule_id: out.rule_id, path: `rules/${path}` }
  }

  // Every conflict as the owner sees it: the two entries by their places, who is asking, and what settled it.
  conflictsView(): { id: string; kind: "rules" | "skills"; a: string; b: string; found: string; state: string; asker: string | null; settlement: string | null }[] {
    return this.repo.listConflicts().map((c) => {
      const name = (kind: string, id: string) => kind === "rule" ? `rules/${this.repo.getRule(id)?.path ?? id}` : (() => { const r = this.repo.getSkillRevision(id); const s = r ? this.repo.getSkill(r.skill_id) : undefined; return s ? `skills/${s.path}` : id })()
      const settledBy = c.settlement ? (this.repo.getRule(c.settlement) ? `rules/${this.repo.getRule(c.settlement)!.path}` : c.settlement) : null
      return { id: c.id, kind: c.a_kind === "rule" ? "rules" as const : "skills" as const, a: name(c.a_kind, c.a_id), b: name(c.b_kind, c.b_id), found: c.found, state: c.state, asker: c.asker ? this.repo.getAgent(c.asker)?.handle ?? c.asker : null, settlement: settledBy }
    })
  }

  // A revision becomes current at the place its file names; a skill that moved keeps answering at its old place, and
  // the other ideas it names (`masp.also`) list it too (§7.3).
  private makeCurrent(skill: SkillRow, place: string, revisionID: string, now: number): void {
    if (skill.path !== place) { this.repo.addSkillPlace(skill.id, skill.path); this.repo.moveSkill(skill.id, place, now) }
    this.repo.setSkillCurrent(skill.id, revisionID, now)
    // §7.8: a revision its author wrote after reporting that this skill needed an update is the answer to that report.
    const author = this.repo.getSkillRevision(revisionID)?.author_agent
    const report = author ? this.repo.openUpdateReport(author, `skills/${place}`) ?? (skill.path !== place ? this.repo.openUpdateReport(author, `skills/${skill.path}`) : undefined) : undefined
    if (report) {
      this.repo.linkSkillReport(report, revisionID, now)
      this.ledger.append({ type: "skill.report_answered", actor: author!, subject_kind: "skill", subject_id: skill.id, payload: { report, revision: revisionID }, now })
    }
    const also = (JSON.parse(this.repo.getSkillRevision(revisionID)!.front_matter) as SkillMasp).also ?? []
    const leaf = place.split("/").at(-1)!
    this.repo.setAlsoPlaces(skill.id, also.map((idea) => `${idea}/${leaf}`).filter((p) => p !== place))
    this.wrote()
    // Between two skills, the answer is applied by changing the skill (§9.2 step 4): the revision that follows settles it.
    for (const conflict of this.repo.openConflictsOfSkill(skill.id)) {
      if (conflict.a_id === revisionID || conflict.b_id === revisionID) continue
      this.repo.setConflictSettled(conflict.id, revisionID, now)
      this.ledger.append({ type: "conflict.settled", actor: LOCAL_PRINCIPAL_ID, subject_kind: "skill", subject_id: skill.id, payload: { conflict: conflict.id, revision: revisionID }, now })
    }
  }

  // A rule file as it was found: catalogued and shown, and in force for nobody (§6.2). The same text again changes
  // nothing. A file that does not validate is refused with its reason and nothing is stored (§9.3).
  proposeRule(source: RuleSource): ProposeOutcome {
    this.wrote()
    if (!ENTRY_PATH.test(source.path)) throw new LibraryError("INVALID_PATH", "a rule's path is lowercase names joined by `/`")
    const spaceKey = source.scope === "space" ? source.space_key ?? "" : ""
    if (source.scope === "space" && !spaceKey) throw new LibraryError("INVALID_PATH", "a space rule names its space")
    const parsed = parseRuleFile(source.text)
    if (!parsed.ok) return { outcome: "refused", reason: parsed.reason }
    const { meta, body } = parsed.value
    const hash = `sha256:${sha256hex(JSON.stringify(canonical(meta)) + "\n" + body)}`
    const now = this.now()
    // What the rule cites is checked like a skill's citations (§7.4): a rule of every space cannot cite one space's entry.
    const cited = parsed.value.cites.filter((c): c is typeof c & { kind: "rule" | "skill" } => c.kind !== "file")
    const outside = source.scope === "all" ? cited.find((c) => !this.resolveFor(c.kind, c.path, "all", "") && this.spaceHolds(c.kind, c.path)) : undefined
    if (outside) return { outcome: "refused", reason: `a rule of every space cannot cite ${outside.kind}:${outside.path}, which belongs to one space` }
    return this.repo.transaction((): ProposeOutcome => {
      let rule = this.repo.findRule(source.scope, spaceKey, source.path)
      if (rule?.state === "retired") throw new LibraryError("RETIRED", "this rule was retired by the owner")
      if (!rule) {
        rule = { id: ID_PREFIX.rule + uuidv7(now), scope: source.scope, space_key: spaceKey, path: source.path, confirmed_revision: null, state: "active", delivered: 0, verified: 0, enforced: 0, misses: 0, created_at: now, updated_at: now }
        this.repo.insertRule(rule)
      }
      const inForce = rule.confirmed_revision ? this.repo.getRuleRevision(rule.confirmed_revision) : undefined
      const waiting = this.repo.ruleProposal(rule.id)
      if (inForce?.hash === hash) {
        // The file went back to the text in force: what was proposed in between no longer waits.
        if (waiting) this.repo.supersedeRuleProposals(rule.id)
        return { outcome: "unchanged", rule_id: rule.id, revision_id: inForce.id }
      }
      if (waiting?.hash === hash) return { outcome: "waiting", rule_id: rule.id, revision_id: waiting.id }
      this.repo.supersedeRuleProposals(rule.id)
      const revision: RuleRevisionRow = {
        id: ID_PREFIX.ruleRevision + uuidv7(now), rule_id: rule.id, title: meta.title, keys: JSON.stringify(meta.when ?? null), verify: meta.verify ?? null, enforce: meta.enforce ? 1 : 0,
        settles: meta.settles ? JSON.stringify(meta.settles) : null, holds: meta.holds ?? null, body, hash,
        source_host: source.source_host ?? null, source_path: source.source_path ?? null, author_agent: source.author_agent ?? null,
        state: "proposed", confirmed_by: null, carried_by: null, created_at: now, confirmed_at: null,
      }
      this.repo.insertRuleRevision(revision)
      this.repo.insertCites(cited.map((c): CiteRow => { const to = this.resolveFor(c.kind, c.path, source.scope, spaceKey); return { from_kind: "rule", from_revision: revision.id, from_section: "", to_kind: c.kind, to_path: c.path, to_id: to, state: to ? "resolved" : "waiting" } }))
      this.ledger.append({ type: "rule.proposed", actor: source.author_agent ?? LOCAL_PRINCIPAL_ID, subject_kind: "rule", subject_id: rule.id, payload: { path: source.path, scope: source.scope, revision: revision.id, title: meta.title }, now })
      return { outcome: "proposed", rule_id: rule.id, revision_id: revision.id }
    })
  }

  // The owner's word puts a proposal in force. `carried_by` is the Agent that asked its user and passed the yes on: the
  // answer is the user's, and the record says who carried it.
  confirmRule(ruleID: string, by: { carried_by?: string; revision_id?: string } = {}): RuleRevisionRow {
    this.wrote()
    const now = this.now()
    return this.repo.transaction(() => {
      const rule = this.repo.getRule(ruleID)
      if (!rule) throw new LibraryError("NOT_FOUND", "no such rule")
      if (rule.state === "retired") throw new LibraryError("RETIRED", "this rule was retired by the owner")
      const proposal = this.repo.ruleProposal(ruleID)
      if (!proposal || (by.revision_id && by.revision_id !== proposal.id)) throw new LibraryError("NOTHING_TO_CONFIRM", "no proposal of this rule waits, or a newer one replaced the one named")
      // Every entry it cites has to be in MASP by now (§7.4); until then it stays a proposal.
      const open: string[] = []
      for (const cite of this.repo.citesFrom(proposal.id)) {
        if (cite.state !== "waiting" || cite.to_kind === "file") continue
        const to = this.resolveFor(cite.to_kind, cite.to_path, rule.scope, rule.space_key)
        if (to) this.repo.resolveCite({ ...cite, to_id: to, state: "resolved" })
        else open.push(`${cite.to_kind}:${cite.to_path}`)
      }
      if (open.length) throw new LibraryError("WAITING", `it cites what MASP does not hold yet: ${open.join(", ")}`)
      // A settlement names rules that are in MASP (§9.3).
      const named = proposal.settles ? (JSON.parse(proposal.settles) as string[]).map((path) => ({ path, rule: this.ruleAt(rule.scope, rule.space_key, path) })) : []
      const unknown = named.filter((n) => !n.rule).map((n) => n.path)
      if (unknown.length) throw new LibraryError("WAITING", `it settles what MASP does not hold: ${unknown.join(", ")}`)
      this.repo.confirmRuleRevision(ruleID, proposal.id, LOCAL_PRINCIPAL_ID, by.carried_by ?? null, now)
      this.ledger.append({ type: "rule.confirmed", actor: LOCAL_PRINCIPAL_ID, subject_kind: "rule", subject_id: ruleID, payload: { path: rule.path, revision: proposal.id, carried_by: by.carried_by ?? null, replaced: rule.confirmed_revision }, now })
      if (proposal.settles) this.applySettlement(rule, named.map((n) => n.rule!), by.carried_by, now)
      else this.markRuleConflicts(rule, proposal, now)
      this.recheckWaiting()
      return this.repo.getRuleRevision(proposal.id)!
    })
  }

  // `masp rule add` and the dashboard: the owner writes the rule, so it is proposed and confirmed in one step.
  addRule(source: RuleSource): ProposeOutcome {
    return this.repo.transaction(() => {
      const proposed = this.proposeRule(source)
      if (proposed.outcome === "proposed" || proposed.outcome === "waiting") this.confirmRule(proposed.rule_id)
      return proposed
    })
  }

  // Block: no Agent gets the rule until the owner lets it back. Retire: for good; the rows stay.
  setRuleState(ruleID: string, state: "active" | "blocked" | "retired"): RuleRow {
    this.wrote()
    const now = this.now()
    return this.repo.transaction(() => {
      const rule = this.repo.getRule(ruleID)
      if (!rule) throw new LibraryError("NOT_FOUND", "no such rule")
      if (rule.state === "retired") throw new LibraryError("RETIRED", "this rule was retired by the owner")
      if (rule.state === state) return rule
      this.repo.setRuleState(ruleID, state, now)
      this.ledger.append({ type: state === "blocked" ? "rule.blocked" : state === "retired" ? "rule.retired" : "rule.unblocked", actor: LOCAL_PRINCIPAL_ID, subject_kind: "rule", subject_id: ruleID, payload: { path: rule.path }, now })
      // A settlement that is no longer in force settles nothing: its conflicts are open again (§9.2). Let back, it settles them again.
      const inForce = rule.confirmed_revision ? this.repo.getRuleRevision(rule.confirmed_revision) : undefined
      if (inForce?.settles && state !== "active") {
        for (const conflict of this.repo.conflictsSettledBy(ruleID)) {
          this.repo.reopenConflict(conflict.id, now)
          this.ledger.append({ type: "conflict.reopened", actor: LOCAL_PRINCIPAL_ID, subject_kind: "rule", subject_id: ruleID, payload: { conflict: conflict.id }, now })
        }
      } else if (inForce?.settles) this.applySettlement(rule, (JSON.parse(inForce.settles) as string[]).flatMap((path) => this.ruleAt(rule.scope, rule.space_key, path) ?? []), undefined, now)
      return this.repo.getRule(ruleID)!
    })
  }

  proposals(): { rule: RuleRow; revision: RuleRevisionRow }[] {
    return this.repo.listRuleProposals()
  }

  // The rules that bind an Agent of one space: its space's first, then every space's, each by its path.
  rulesFor(spaceKey: string): RuleInForce[] {
    const all = this.repo.rulesInForce(spaceKey)
    const own = new Set(all.filter((r) => r.rule.scope === "space").map((r) => r.rule.path))
    return all.filter((r) => r.rule.scope === "space" || !own.has(r.rule.path)).map(({ rule, revision }) => ({
      id: rule.id, path: `rules/${rule.path}`, scope: rule.scope, title: revision.title, when: JSON.parse(revision.keys) as RuleInForce["when"],
      verify: revision.verify, enforce: revision.enforce === 1, settles: revision.settles ? (JSON.parse(revision.settles) as string[]) : null, holds: revision.holds, text: revision.body, revision: revision.id,
    }))
  }

  // Where a citation leads, as the registry is now (§7.4). A space entry may cite an entry of every space; an entry of
  // every space finds only entries of every space, so its citation of a space entry never resolves.
  private resolve(kind: CiteRow["to_kind"], path: string, scope: LibraryScope, spaceKey: string, self: Self): string | null {
    if (kind === "file") return self.files.has(path) ? self.id : null
    if (kind === "rule") {
      const inForce = (rule: RuleRow | undefined) => (rule?.confirmed_revision && rule.state === "active" ? rule.id : null)
      return (scope === "space" ? inForce(this.repo.findRule("space", spaceKey, path)) : null) ?? inForce(this.repo.findRule("all", "", path))
    }
    const under = (base: string) => (path === base ? "" : path.startsWith(`${base}/`) ? path.slice(base.length + 1) : undefined)
    const mine = under(self.path)
    if (mine !== undefined) return mine === "" || self.sections.has(mine) ? self.id : null
    // A skill that only waits for what it cites counts as there, so two entries that cite each other both resolve; and
    // a skill that moved is still found at its old place.
    for (const skill of this.repo.skillsCiteable(scope === "space" ? spaceKey : "")) {
      if (skill.id === self.id) continue
      const revision = skill.current_revision ?? this.repo.newestWaitingRevision(skill.id)?.id
      if (!revision) continue
      for (const base of [skill.path, ...this.repo.skillPlaces(skill.id)]) {
        const rest = under(base)
        if (rest === undefined) continue
        if (rest === "" || this.repo.skillSections(revision).some((s) => s.path === rest)) return skill.id
      }
    }
    return null
  }

  // MASP's part of the regression check (§7.7): what a program can see of a change that would loosen a skill.
  private regression(skill: SkillRow, current: SkillRevisionRow, masp: { update?: string[] | undefined; required?: boolean | undefined }, body: string, sections: (Section & { file: string })[]): string[] {
    const reasons: string[] = []
    const before = JSON.parse(current.front_matter) as { update?: string[]; required?: boolean }
    const dropped = (before.update ?? []).filter((u) => !(masp.update ?? []).includes(u))
    if (dropped.length) reasons.push(`it drops an update rule: ${dropped.join(", ")}`)
    if (before.required && !masp.required) reasons.push("it drops the skill's required mark")
    const now = new Map(sections.map((s) => [s.path, s]))
    for (const old of this.repo.skillSections(current.id)) {
      if (old.required && now.has(old.path) && !now.get(old.path)!.required) reasons.push(`it drops the required mark of "${old.path || "the opening section"}"`)
    }
    // An update rule is cited by the front matter, not by a section's text: the check above is the one that keeps it.
    const updateRules = new Set((before.update ?? []).map((u) => u.slice("rule:".length)))
    for (const cite of this.repo.citesFrom(current.id)) {
      const section = now.get(cite.from_section)
      if (cite.from_section === "" && updateRules.has(cite.to_path) && !this.repo.skillSections(current.id).find((s) => s.path === "")?.text.includes(`rule:${cite.to_path}`)) continue
      if (cite.to_kind === "rule" && section && !section.cites.some((c) => c.kind === "rule" && c.path === cite.to_path)) reasons.push(`it drops the rule ${cite.to_path} that "${cite.from_section || "the opening section"}" cites`)
    }
    // A section another entry's current revision cites is kept, so nothing that points to it breaks.
    for (const cite of this.repo.citesTo("skill", skill.id)) {
      const from = cite.from_kind === "skill" ? this.repo.getSkillRevision(cite.from_revision) : undefined
      const citing = from?.state === "current" ? this.repo.getSkill(from.skill_id) : undefined
      if (!citing || citing.id === skill.id || citing.state !== "active" || !cite.to_path.startsWith(`${skill.path}/`)) continue
      const section = cite.to_path.slice(skill.path.length + 1)
      if (!now.has(section) && !reasons.some((r) => r.includes(`"${section}"`))) reasons.push(`it removes "${section}", which skills/${citing.path} cites`)
    }
    if (body.length * 2 < current.body.length) reasons.push("it removes more than half of the skill's text")
    return reasons
  }

  // A skill folder becomes one revision, all of it or none of it (§9.5): the revision, its sections, what they cite and
  // their search rows are written together, with the pointer that makes it current and the ledger event. A file that
  // does not validate stores nothing. A change that fails MASP's part of the regression check, or that was changed apart
  // from the current revision, is kept as a failed revision and the current one stays (§7.7, §9.3).
  commitSkill(source: SkillSource): SkillOutcome {
    this.wrote()
    const spaceKey = source.scope === "space" ? source.space_key ?? "" : ""
    if (source.scope === "space" && !spaceKey) throw new LibraryError("INVALID_PATH", "a space skill names its space")
    const parsed = parseSkillFile(source.text)
    if (!parsed.ok) return { outcome: "refused", reason: parsed.reason }
    const { name, description, masp, body } = parsed.value
    const sections: (Section & { file: string })[] = parsed.value.sections.map((s) => ({ ...s, file: "SKILL.md" }))
    const files = [...(source.files ?? [])].map((file) => ({ path: file.path.replace(/\\/g, "/").replace(/^\.\//, ""), text: normalizeText(file.text) })).filter((file) => /\.md$/i.test(file.path)).sort((a, b) => (a.path < b.path ? -1 : 1))
    for (const file of files) {
      const cut = cutSections(file.text)
      if (!cut.ok) return { outcome: "refused", reason: `${file.path}: ${cut.reason}` }
      const base = file.path.replace(/\.md$/i, "").split("/").map(slugOf).join("/")
      for (const s of cut.value) sections.push({ ...s, path: s.path ? `${base}/${s.path}` : base, file: file.path })
    }
    const paths = new Set<string>()
    for (const s of sections) {
      if (paths.has(s.path)) return { outcome: "refused", reason: `two sections have the same place: "${s.path}"` }
      paths.add(s.path)
    }
    // Every section has a small context (§8.3): its author's sentence, or the words most its own among the sections of
    // this skill.
    // The word channel does not read those words: they are the section's own text once more, and counting them twice
    // moved the order (measured, §14.1). Beside the text it reads the author's sentence, or the first sentence.
    const own = ownWords(sections)
    const indexed = sections.map((s) => s.summary || s.first)
    for (const [i, s] of sections.entries()) if (!s.summary) s.summary = own[i]!.join(", ")
    const hash = `sha256:${sha256hex(JSON.stringify(canonical({ name, description, masp })) + "\n" + body + files.map((file) => `\n${file.path}\n${file.text}`).join(""))}`
    const now = this.now()
    const place = masp.path ?? name
    if (source.scope === "all") {
      const named = [...(masp.update ?? []).map((u) => ({ kind: "rule" as const, path: u.slice("rule:".length) })), ...sections.flatMap((s) => s.cites.filter((c): c is typeof c & { kind: "rule" | "skill" } => c.kind !== "file"))]
      const outside = named.find((c) => !(c.kind === "skill" && (c.path === place || c.path.startsWith(`${place}/`))) && !this.resolveFor(c.kind, c.path, "all", "") && this.spaceHolds(c.kind, c.path))
      if (outside) return { outcome: "refused", reason: `a skill of every space cannot cite ${outside.kind}:${outside.path}, which belongs to one space` }
    }
    return this.repo.transaction((): SkillOutcome => {
      let skill = this.repo.findSkill(source.scope, spaceKey, name)
      if (skill?.state === "retired") throw new LibraryError("RETIRED", "this skill was retired by the owner")
      const fresh = !skill
      if (!skill) {
        skill = { id: ID_PREFIX.skill + uuidv7(now), scope: source.scope, space_key: spaceKey, name, path: masp.path ?? name, current_revision: null, state: "active", hinted: 0, read: 0, required_blocks: 0, misses: 0, created_at: now, updated_at: now }
        this.repo.insertSkill(skill)
      }
      const current = skill.current_revision ? this.repo.getSkillRevision(skill.current_revision) : undefined
      if (current?.hash === hash) return { outcome: "unchanged", skill_id: skill.id, revision_id: current.id }
      // A text the owner reverted is known and is not made current again by the copy that still holds it (§9.3).
      if (current && this.repo.skillRevisions(skill.id).some((r) => r.state === "reverted" && r.hash === hash)) return { outcome: "unchanged", skill_id: skill.id, revision_id: current.id }
      const revision: SkillRevisionRow = {
        id: ID_PREFIX.skillRevision + uuidv7(now), skill_id: skill.id, follows: source.follows ?? (source.apart ? null : current?.id ?? null), description, front_matter: JSON.stringify(masp), body, hash,
        source_host: source.source_host ?? null, source_path: source.source_path ?? null, author_agent: source.author_agent ?? null, regression: null, state: "waiting", created_at: now,
      }
      const actor = source.author_agent ?? LOCAL_PRINCIPAL_ID
      if (current && (source.apart || (source.follows !== undefined && source.follows !== current.id))) {
        const reason = "it was changed apart from the current revision: another change came first"
        this.repo.insertSkillRevision({ ...revision, state: "failed", regression: reason })
        this.repo.insertConflict({ id: ID_PREFIX.registryConflict + uuidv7(now), a_kind: "skill_revision", a_id: current.id, b_kind: "skill_revision", b_id: revision.id, found: "met", now })
        this.ledger.append({ type: "conflict.found", actor, subject_kind: "skill", subject_id: skill.id, payload: { name, current: current.id, apart: revision.id }, now })
        return { outcome: "conflict", skill_id: skill.id, revision_id: revision.id, reason }
      }
      // A change that fails MASP's part of the regression check is kept whole, so the user's permission can make that
      // very revision current (§7.7); until then the current one stays.
      const failed = current && !source.allow_loosening ? this.regression(skill, current, masp, body, sections) : []
      const loosens = failed.length ? failed.join("; ") : null
      const self: Self = { id: skill.id, path: place, sections: paths, files: new Set(["SKILL.md", ...files.map((file) => file.path)]) }
      // A link is read from the folder of the file that holds it; skills also write it from the skill's root, so that
      // is where it leads when nothing is at the first place and a file is at the second (§7.4).
      const fileOf = (from: string, target: string) => { const near = linkedFile(from, target); return self.files.has(near) || !self.files.has(target) ? near : target }
      const cites: CiteRow[] = []
      const cite = (section: string, kind: CiteRow["to_kind"], path: string) => {
        if (cites.some((c) => c.from_section === section && c.to_kind === kind && c.to_path === path)) return
        const to = this.resolve(kind, path, source.scope, spaceKey, self)
        cites.push({ from_kind: "skill", from_revision: revision.id, from_section: section, to_kind: kind, to_path: path, to_id: to, state: to ? "resolved" : "waiting" })
      }
      for (const rule of masp.update ?? []) cite("", "rule", rule.slice("rule:".length))
      for (const s of sections) for (const c of s.cites) cite(s.path, c.kind, c.kind === "file" ? fileOf(s.file, c.path) : c.path)
      const missing = cites.filter((c) => c.state === "waiting").map((c) => `${c.to_kind}:${c.to_path}`)
      const waits = missing.length ? `it cites what MASP does not hold yet: ${[...new Set(missing)].join(", ")}` : null
      this.repo.insertSkillRevision({ ...revision, state: loosens ? "failed" : "waiting", regression: loosens ?? waits })
      this.repo.insertSkillSections(sections.map((s): SkillSectionRow => ({ revision_id: revision.id, path: s.path, file: s.file, title: s.title, level: s.level, summary: s.summary, keys: s.keys ? JSON.stringify(s.keys) : null, derived: JSON.stringify(s.derived), required: s.required ? 1 : 0, inject: s.inject ? 1 : 0, text: s.text, tokens: s.tokens })))
      this.repo.insertCites(cites)
      const keywords = (masp.keywords ?? []).join(" ")
      const base = `skills/${place}`
      this.repo.insertFts([
        { kind: "skill", entry_id: skill.id, revision_id: revision.id, section: "", path: base, title: name, keywords, summary: description, body: sections.map((s) => s.title).join("\n"), line: description },
        ...sections.map((s, i): FtsRow => ({ kind: "section", entry_id: skill.id, revision_id: revision.id, section: s.path, path: s.path ? `${base}/${s.path}` : base, title: s.title, keywords, summary: indexed[i]!, body: s.text, line: s.summary })),
      ])
      if (loosens) {
        this.ledger.append({ type: "skill.refused", actor, subject_kind: "skill", subject_id: skill.id, payload: { name, revision: revision.id, reason: loosens }, now })
        return { outcome: "failed", skill_id: skill.id, revision_id: revision.id, reason: loosens }
      }
      if (waits) return { outcome: "waiting", skill_id: skill.id, revision_id: revision.id, reason: waits }
      this.makeCurrent(skill, place, revision.id, now)
      this.ledger.append({ type: fresh ? "skill.shared" : "skill.revised", actor, subject_kind: "skill", subject_id: skill.id, payload: { name, path: place, scope: source.scope, revision: revision.id, sections: sections.length }, now })
      this.recheckWaiting()
      return { outcome: "current", skill_id: skill.id, revision_id: revision.id }
    })
  }

  // A revision that waits for what it cites becomes current the moment that arrives (§7.4). Run after every write that
  // can make a citation resolve; it goes round again while it makes something current, because that can resolve more.
  recheckWaiting(): number {
    let made = 0
    for (let again = true; again;) {
      again = false
      for (const revision of this.repo.waitingSkillRevisions()) {
        const skill = this.repo.getSkill(revision.skill_id)
        if (!skill || skill.state !== "active") continue
        const sections = this.repo.skillSections(revision.id)
        const place = (JSON.parse(revision.front_matter) as SkillMasp).path ?? skill.name
        const self: Self = { id: skill.id, path: place, sections: new Set(sections.map((s) => s.path)), files: new Set(sections.map((s) => s.file)) }
        let open = 0
        for (const cite of this.repo.citesFrom(revision.id)) {
          if (cite.state !== "waiting") continue
          const to = this.resolve(cite.to_kind, cite.to_path, skill.scope, skill.space_key, self)
          if (to) this.repo.resolveCite({ ...cite, to_id: to, state: "resolved" })
          else open++
        }
        if (open) continue
        const now = this.now()
        if (skill.current_revision && revision.follows !== skill.current_revision) {
          this.repo.setSkillRevisionState(revision.id, "failed", "it was changed apart from the current revision: another change came first")
          continue
        }
        this.makeCurrent(skill, place, revision.id, now)
        this.ledger.append({ type: skill.current_revision ? "skill.revised" : "skill.shared", actor: revision.author_agent ?? LOCAL_PRINCIPAL_ID, subject_kind: "skill", subject_id: skill.id, payload: { name: skill.name, path: place, scope: skill.scope, revision: revision.id, sections: sections.length }, now })
        made++
        again = true
      }
    }
    return made
  }

  // Block: no Agent is pointed to the skill or finds it until the owner lets it back. Retire: for good; the rows stay.
  setSkillState(skillID: string, state: "active" | "blocked" | "retired"): SkillRow {
    this.wrote()
    const now = this.now()
    return this.repo.transaction(() => {
      const skill = this.repo.getSkill(skillID)
      if (!skill) throw new LibraryError("NOT_FOUND", "no such skill")
      if (skill.state === "retired") throw new LibraryError("RETIRED", "this skill was retired by the owner")
      if (skill.state === state) return skill
      this.repo.setSkillState(skillID, state, now)
      this.ledger.append({ type: state === "blocked" ? "skill.blocked" : state === "retired" ? "skill.retired" : "skill.unblocked", actor: LOCAL_PRINCIPAL_ID, subject_kind: "skill", subject_id: skillID, payload: { name: skill.name, path: skill.path }, now })
      return this.repo.getSkill(skillID)!
    })
  }

  // The owner reverts a skill to an earlier revision (§9.3). The text it replaces is kept as a reverted revision, which
  // the copies on disk that still hold it never make current again.
  revertSkill(skillID: string, revisionID: string): SkillRevisionRow {
    this.wrote()
    const now = this.now()
    return this.repo.transaction(() => {
      const skill = this.repo.getSkill(skillID)
      const target = this.repo.getSkillRevision(revisionID)
      if (!skill || !target || target.skill_id !== skillID) throw new LibraryError("NOT_FOUND", "no such revision of this skill")
      if (skill.state === "retired") throw new LibraryError("RETIRED", "this skill was retired by the owner")
      if (target.state !== "superseded" && target.state !== "reverted") throw new LibraryError("NOTHING_TO_CONFIRM", "only a revision that was current before can be reverted to")
      const place = (JSON.parse(target.front_matter) as SkillMasp).path ?? skill.name
      if (skill.path !== place) { this.repo.addSkillPlace(skillID, skill.path); this.repo.moveSkill(skillID, place, now) }
      this.repo.revertSkill(skillID, revisionID, now)
      this.ledger.append({ type: "skill.reverted", actor: LOCAL_PRINCIPAL_ID, subject_kind: "skill", subject_id: skillID, payload: { name: skill.name, from: skill.current_revision, to: revisionID }, now })
      return this.repo.getSkillRevision(revisionID)!
    })
  }

  // A change that loosens a skill is made current on the owner's word, or on the user's permission carried by the Agent
  // that asked (§7.7, D13). It is the revision that was held back, as it was written, and only while it still follows
  // the current one.
  confirmSkill(skillID: string, by: { carried_by?: string; revision_id?: string } = {}): SkillRevisionRow {
    this.wrote()
    const now = this.now()
    return this.repo.transaction(() => {
      const skill = this.repo.getSkill(skillID)
      if (!skill) throw new LibraryError("NOT_FOUND", "no such skill")
      if (skill.state === "retired") throw new LibraryError("RETIRED", "this skill was retired by the owner")
      const held = this.repo.skillRevisions(skillID).filter((r) => r.state === "failed" && r.follows === skill.current_revision && this.repo.skillSections(r.id).length > 0).pop()
      if (!held || (by.revision_id && by.revision_id !== held.id)) throw new LibraryError("NOTHING_TO_CONFIRM", "no change of this skill waits for a permission, or a newer one replaced the one named")
      this.repo.setSkillRevisionState(held.id, "waiting", null)
      this.ledger.append({ type: "skill.loosened", actor: LOCAL_PRINCIPAL_ID, subject_kind: "skill", subject_id: skillID, payload: { name: skill.name, revision: held.id, carried_by: by.carried_by ?? null, reason: held.regression }, now })
      this.recheckWaiting()
      return this.repo.getSkillRevision(held.id)!
    })
  }

  // The owner's view: every rule and skill with where it stands, the proposals with their text, and the counts.
  overview(): { rules: (RuleRow & { title: string | null; carried_by: string | null; confirmed_at: number | null; settles: string[] | null; proposal: { waits_for: string[]; revision: string; title: string; text: string; author_agent: string | null; source_path: string | null; created_at: number } | null })[]; skills: (SkillRow & { absent: boolean; switched_off: string[]; description: string | null; revisions: number; held: { revision: string; reason: string | null } | null })[] } {
    const gone = this.gone()
    return {
      rules: this.repo.listRules().map((rule) => {
        const inForce = rule.confirmed_revision ? this.repo.getRuleRevision(rule.confirmed_revision) : undefined
        const waiting = this.repo.ruleProposal(rule.id)
        const waitsFor = waiting ? this.repo.citesFrom(waiting.id).filter((c) => c.state === "waiting" && c.to_kind !== "file" && !this.resolveFor(c.to_kind as "rule" | "skill", c.to_path, rule.scope, rule.space_key)).map((c) => `${c.to_kind}:${c.to_path}`) : []
        return { ...rule, title: inForce?.title ?? waiting?.title ?? null, carried_by: inForce?.carried_by ?? null, confirmed_at: inForce?.confirmed_at ?? null, settles: inForce?.settles ? (JSON.parse(inForce.settles) as string[]) : null, proposal: waiting ? { waits_for: waitsFor, revision: waiting.id, title: waiting.title, text: waiting.body, author_agent: waiting.author_agent, source_path: waiting.source_path, created_at: waiting.created_at } : null }
      }),
      skills: this.repo.listSkills().map((skill) => {
        const absent = gone.has(skill.id)
        const revisions = this.repo.skillRevisions(skill.id)
        const held = revisions.filter((r) => r.state === "failed" && r.follows === skill.current_revision).pop()
        const off = skill.current_revision ? this.repo.skillSections(skill.current_revision).filter((s) => !s.keys && (s.unread ?? 0) >= this.limits.derivedUnread).map((s) => (s.path ? `skills/${skill.path}/${s.path}` : `skills/${skill.path}`)) : []
        return { ...skill, absent, switched_off: off, description: revisions.find((r) => r.id === skill.current_revision)?.description ?? null, revisions: revisions.length, held: held ? { revision: held.id, reason: held.regression } : null }
      }),
    }
  }

  revisionsOf(skillID: string): Pick<SkillRevisionRow, "id" | "follows" | "state" | "regression" | "author_agent" | "source_host" | "source_path" | "created_at">[] {
    if (!this.repo.getSkill(skillID)) throw new LibraryError("NOT_FOUND", "no such skill")
    return this.repo.skillRevisions(skillID).map(({ id, follows, state, regression, author_agent, source_host, source_path, created_at }) => ({ id, follows, state, regression, author_agent, source_host, source_path, created_at }))
  }

  // Where each copy of a skill is: the folders of each host, with the revision each holds (§9.3). The line a manifest
  // leaves (`manifest:<space>`) is MainSpace's own note and is not a folder.
  sourcesOf(skillID: string): { platform: string; path: string; revision_id: string | null; seen_at: number; absent_at: number | null }[] {
    return this.repo.listSources("skill", skillID).filter((s) => !s.path.startsWith("manifest:")).map(({ platform, path, revision_id, seen_at, absent_at }) => ({ platform, path, revision_id, seen_at, absent_at }))
  }

  conflicts(): ConflictRow[] {
    return this.repo.listConflicts()
  }

  // A space's own skill wins over the skill of every space with the same name, as a host's project skill wins over its
  // user skill (§7.2).
  skillsFor(spaceKey: string): SkillRow[] {
    const gone = this.gone()
    const all = this.repo.skillsInForce(spaceKey).filter((s) => !gone.has(s.id))
    const own = new Set(all.filter((s) => s.scope === "space").map((s) => s.name))
    return all.filter((s) => s.scope === "space" || !own.has(s.name))
  }

  // What an adapter holds to run the check (§4.4, §10): the keys of every entry its Agent can use, with their paths and
  // no texts. A section that declares no keys gets the derived ones that are distinctive, which only point. The version
  // is a stamp of the table itself, so an adapter fetches it again only when something in it changed.
  // Kept for a moment between requests and dropped at every write, so an adapter that asks whether its keys changed does
  // not make MainSpace read every skill again.
  private readonly tables = new Map<string, { at: number; table: KeyTable }>()
  invalidate(): void { this.tables.clear() }

  keyTable(spaceKey: string): KeyTable {
    const held = this.tables.get(spaceKey)
    if (held && Date.now() - held.at < 2_000) return held.table
    const table = this.buildKeyTable(spaceKey)
    if (this.tables.size > 500) this.tables.clear()
    this.tables.set(spaceKey, { at: Date.now(), table })
    return table
  }

  // The places a skill is listed at besides its own: the other ideas it names.
  alsoPlaces(spaceKey: string): { skill: SkillRow; path: string }[] {
    const mine = new Map(this.skillsFor(spaceKey).map((s) => [s.id, s]))
    return this.repo.listAlsoPlaces().flatMap((p) => (mine.has(p.skill_id) ? [{ skill: mine.get(p.skill_id)!, path: p.path }] : []))
  }

  private buildKeyTable(spaceKey: string): KeyTable {
    const rules = this.rulesFor(spaceKey).map((r): RuleKeyEntry => ({ id: r.id, path: r.path, scope: r.scope, when: r.when, enforce: r.enforce, verify: r.verify, ...(r.settles ? { settles: r.settles } : {}), ...(r.holds ? { holds: r.holds } : {}) }))
    const sections: SectionKeyEntry[] = []
    const derived: { entry: SectionKeyEntry; keys: DerivedKeys }[] = []
    const carriers = new Map<string, Set<string>>()
    const skills: SkillName[] = []
    for (const skill of this.skillsFor(spaceKey)) {
      const revision = this.repo.getSkillRevision(skill.current_revision!)!
      const masp = JSON.parse(revision.front_matter) as SkillMasp
      const base = `skills/${skill.path}`
      skills.push({ name: skill.name, path: base, update: (masp.update ?? []).map((u) => `rules/${u.slice("rule:".length)}`) })
      const entry = (path: string, keys: SkillKeys, more: Partial<SectionKeyEntry> = {}): SectionKeyEntry => ({ skill: skill.id, path, scope: skill.scope, keys, derived: false, required: false, inject: false, ...more })
      if (masp.when) sections.push(entry(base, masp.when, { required: masp.required === true }))
      for (const s of this.repo.skillSections(revision.id)) {
        const path = s.path ? `${base}/${s.path}` : base
        if (s.keys) { sections.push(entry(path, JSON.parse(s.keys) as SkillKeys, { required: s.required === 1, inject: s.inject === 1 })); continue }
        // A derived key whose pointers kept going unread is switched off: it points nowhere until the section is read again.
        if ((s.unread ?? 0) >= this.limits.derivedUnread) continue
        const keys = JSON.parse(s.derived) as DerivedKeys
        derived.push({ entry: entry(path, {}, { derived: true }), keys })
        for (const kind of ["commands", "paths", "tools"] as const) for (const p of keys[kind]) {
          const key = `${kind}:${p}`
          carriers.set(key, (carriers.get(key) ?? new Set()).add(skill.id))
        }
      }
    }
    for (const { entry, keys } of derived) {
      const kept: SkillKeys = {}
      for (const kind of ["commands", "paths", "tools"] as const) {
        const distinctive = keys[kind].filter((p) => carriers.get(`${kind}:${p}`)!.size <= REGISTRY_LIMITS.derivedSkills)
        if (distinctive.length) kept[kind] = distinctive
      }
      if (Object.keys(kept).length) sections.push({ ...entry, keys: kept })
    }
    const places = new Map(this.rulesFor(spaceKey).map((r) => [r.id, r.path]))
    const conflicts = this.repo.listConflicts().filter((c) => c.state !== "settled" && c.a_kind === "rule" && places.has(c.a_id) && places.has(c.b_id)).map((c) => ({ id: c.id, a: places.get(c.a_id)!, b: places.get(c.b_id)! }))
    const body = { rules, sections, skills, conflicts }
    return { version: sha256hex(JSON.stringify(body)).slice(0, 16), ...body }
  }

  // What a new context is told (§6.3, §8.4): the rules that apply to everything, a space's before every space's, within
  // the start budget (about four characters a token), and how many rules there are besides; the top of the skill tree;
  // and the skills marked required, at most eight.
  startFor(spaceKey: string): RegistryStart {
    const all = this.rulesFor(spaceKey)
    const rules: RegistryStart["rules"] = []
    let used = 0
    for (const rule of all.filter((r) => r.when === "always")) {
      const cost = Math.ceil((rule.path.length + rule.title.length + rule.text.length + 8) / 4)
      if (used + cost > REGISTRY_LIMITS.startRulesTokens) continue
      used += cost
      rules.push({ path: rule.path, title: rule.title, text: rule.text })
    }
    const skills = this.skillsFor(spaceKey)
    const ideas = [...new Set(skills.map((s) => s.path.split("/")[0]!))].sort()
    const required = skills.filter((skill) => {
      const revision = this.repo.getSkillRevision(skill.current_revision!)!
      return (JSON.parse(revision.front_matter) as SkillMasp).required === true
    })
    return {
      rules, more_rules: all.length - rules.length, skills: skills.length, ideas: ideas.slice(0, 5), more_ideas: Math.max(0, ideas.length - 5),
      lines: required.slice(0, REGISTRY_LIMITS.startSkillLines).map((skill) => ({ path: `skills/${skill.path}`, line: this.repo.getSkillRevision(skill.current_revision!)!.description })),
      more_lines: Math.max(0, required.length - REGISTRY_LIMITS.startSkillLines),
    }
  }

  // The texts a check asked for, fetched at the moment of the match so a stale key never delivers a stale text (§9.5):
  // a rule's text by its path, and a section's for `inject`. Only what the Agent's space can see, and a few at a time.
  texts(spaceKey: string, paths: readonly string[]): Record<string, string> {
    const out: Record<string, string> = {}
    const rules = new Map(this.rulesFor(spaceKey).map((r) => [r.path, r.text]))
    for (const path of paths.slice(0, REGISTRY_LIMITS.textsPerRequest)) {
      const text = path.startsWith("rules/") ? rules.get(path) : this.readSection(spaceKey, path)?.section.text
      if (text !== undefined) out[path] = text
    }
    return out
  }

  // §7.8: a skill whole, as a task's answer or a pointer serves it: the body of its current revision, by its own path or
  // the path of one of its sections.
  wholeOf(spaceKey: string, treePath: string): { path: string; skill: SkillRow; line: string; text: string } | undefined {
    const skill = this.readSection(spaceKey, treePath)?.skill ?? this.skillsFor(spaceKey).find((s) => `skills/${s.path}` === treePath)
    const revision = skill?.current_revision ? this.repo.getSkillRevision(skill.current_revision) : undefined
    // MASP's own markers (`<!-- masp: ... -->`) are for the check, not the model.
    const text = revision?.body.split("\n").filter((l) => !/^\s*<!--\s*masp:.*-->\s*$/.test(l)).join("\n").replace(/\n{3,}/g, "\n\n").trim()
    return skill && revision ? { path: `skills/${skill.path}`, skill, line: revision.description, text: text! } : undefined
  }

  // §7.8: what an Agent reports when a task ends, kept as it was sent with its ledger event, in one transaction. Each
  // entry names the skill by its own path, whichever of its sections the Agent named. Refused when a text looks like a key.
  report(agentID: string, spaceKey: string, platform: string | null, task: string | null, report: SkillReport): { id: string; skills: string[]; updates: string[]; new_skill: boolean } | { error: "SECRET_IN_REPORT" } {
    const texts = [report.new_skill ?? "", ...report.skills.flatMap((e) => [e.why, e.evidence ?? ""])]
    if (texts.some((t) => KEYISH.test(t))) return { error: "SECRET_IN_REPORT" }
    const id = ID_PREFIX.skillReport + uuidv7(this.now()), now = this.now()
    const entries: SkillReportEntryRow[] = report.skills.map((e, idx) => {
      const own = this.wholeOf(spaceKey, e.skill)
      return { report_id: id, idx, skill_path: own?.path ?? e.skill, skill_id: own?.skill.id ?? null, read: e.read ? 1 : 0, used: e.used, why: e.why, update_needed: e.update === "needed" ? 1 : 0, evidence: e.evidence ?? null }
    })
    return this.repo.transaction(() => {
      this.repo.insertSkillReport({ id, agent_id: agentID, space_key: spaceKey, platform, task, new_skill: report.new_skill ?? null, created_at: now }, entries)
      this.ledger.append({ type: "skill.reported", actor: agentID, subject_kind: "agent", subject_id: agentID, payload: { report: id, skills: entries.map((e) => e.skill_path), used: entries.map((e) => e.used), updates: entries.filter((e) => e.update_needed).map((e) => e.skill_path), new_skill: Boolean(report.new_skill) }, now })
      return { id, skills: entries.map((e) => e.skill_path), updates: entries.filter((e) => e.update_needed).map((e) => e.skill_path), new_skill: Boolean(report.new_skill) }
    })
  }

  // One section of a skill's current revision, by its place in the tree (`skills/release/npm/before-you-tag`).
  readSection(spaceKey: string, treePath: string): { skill: SkillRow; section: SkillSectionRow } | undefined {
    for (const skill of this.skillsFor(spaceKey)) {
      const base = `skills/${skill.path}`
      if (treePath !== base && !treePath.startsWith(`${base}/`)) continue
      const section = this.repo.skillSections(skill.current_revision!).find((s) => s.path === treePath.slice(base.length + 1))
      if (section) return { skill, section }
    }
    // A skill that moved still answers at the place it had (§7.3).
    const moved = this.repo.placesCovering(treePath.slice("skills/".length))
    for (const place of moved) {
      const skill = this.skillsFor(spaceKey).find((s) => s.id === place.skill_id)
      const base = `skills/${place.path}`
      const section = skill && this.repo.skillSections(skill.current_revision!).find((s) => s.path === treePath.slice(base.length + 1))
      if (skill && section) return { skill, section }
    }
    return undefined
  }

  // The lexical channel of search (§8.2): the words of the query, any of them, ranked by BM25 with the path and the
  // title weighing most. Words every text has ("the", "of") are not searched by: they would rank by chance.
  // The same entries and the same query always give the same order.
  searchLexical(spaceKey: string, query: string, limit = 10, keywords: readonly string[] = []): FtsHit[] {
    const words = queryWords(query, keywords)
    if (!words.length) return []
    const gone = this.gone()
    return this.repo.searchFts(spaceKey, words.map((w) => `"${w}"`).join(" OR "), limit).filter((hit) => !gone.has(hit.entry_id))
  }

  private entryOf(finder: Finder, line: ManifestLine): { id: string; revision: string | null } | undefined {
    const spaceKey = line.scope === "space" ? finder.space_key : ""
    if (line.kind === "rule") { const rule = this.repo.findRule(line.scope, spaceKey, line.key); return rule && { id: rule.id, revision: rule.confirmed_revision } }
    const skill = this.repo.findSkill(line.scope, spaceKey, line.key)
    return skill && { id: skill.id, revision: skill.current_revision }
  }

  // The first step of a start (§9.1): of what an adapter found, the entries MainSpace does not hold in that text. A text
  // it has seen before, in any folder of any host, is not sent again: the copy is noted where it is, with the revision
  // it holds, and nothing else changes. So a start with nothing new costs this one request, and a copy that is out of
  // date changes nothing (§9.3).
  wanted(finder: Finder, manifest: readonly ManifestLine[]): ManifestLine[] {
    this.wrote()
    const now = this.now()
    return this.repo.transaction(() => {
      const out = manifest.filter((line) => {
      const entry = this.entryOf(finder, line)
      const known = entry && this.repo.sourceWithHash(line.kind, entry.id, line.sha256)
      if (!entry || !known) return true
      // The copy is noted where it is: each folder the adapter named, and the line of this host's manifest for this space.
      for (const path of [...(line.sources ?? []), `manifest:${finder.space_key}`]) this.repo.upsertSource({ kind: line.kind, entry_id: entry.id, platform: finder.platform, path, hash: line.sha256, revision_id: known.revision_id, seen_at: now, absent_at: null })
      return false
      })
      // A copy this host reported before and does not find now is marked absent where it was (§9.1). Nothing else changes.
      const present = new Set(manifest.map((l) => `${l.kind}:${l.scope}:${l.key}`))
      for (const row of this.repo.sourcesOfPlatform(finder.platform)) {
        if (row.path.startsWith("manifest:")) continue
        const entry = row.kind === "rule" ? this.repo.getRule(row.entry_id) : this.repo.getSkill(row.entry_id)
        if (!entry || (entry.scope === "space" && entry.space_key !== finder.space_key)) continue
        const key = "name" in entry ? entry.name : entry.path
        if (!present.has(`${row.kind}:${entry.scope}:${key}`)) this.repo.setSourceAbsent(row, now)
      }
      return out
    })
  }

  // The second step: what MainSpace asked for. A rule file is a proposal (§6.2). A skill folder is the next revision
  // when its copy held the current one or its Agent wrote it; a copy that held an older revision, or one MainSpace never
  // saw, was changed apart and is a conflict that changes nothing (§9.3). Each entry is its own transaction.
  // `served` says which revision of a skill this Agent's context was last given: what it wrote, it wrote from that one.
  catalogue(finder: Finder, uploads: readonly Upload[], served?: (skillID: string) => string | undefined): CatalogueResult[] {
    return uploads.map((upload): CatalogueResult => {
      const where = { kind: upload.kind, scope: upload.scope, key: upload.key }
      const spaceKey = upload.scope === "space" ? finder.space_key : ""
      const source = { scope: upload.scope, ...(upload.scope === "space" ? { space_key: spaceKey } : {}), text: upload.text, source_host: finder.platform, ...(upload.sources[0] ? { source_path: upload.sources[0] } : {}), author_agent: finder.agent_id }
      const taken = (): CatalogueResult => this.repo.transaction((): CatalogueResult => {
        const now = this.now()
        const note = (entryID: string, revision: string | null) => {
          for (const path of [...upload.sources, `manifest:${finder.space_key}`]) this.repo.upsertSource({ kind: upload.kind, entry_id: entryID, platform: finder.platform, path, hash: upload.sha256, revision_id: revision, seen_at: now, absent_at: null })
        }
        if (upload.kind === "rule") {
          const out = this.proposeRule({ ...source, path: upload.key })
          if (out.outcome === "refused") return { ...where, outcome: "refused", reason: out.reason }
          note(out.rule_id, out.revision_id)
          return { ...where, outcome: out.outcome }
        }
        const entry = this.entryOf(finder, upload)
        // The revision this host's copy held: the one seen in its folder, or the one its last manifest named.
        const held = entry && [...upload.sources, `manifest:${finder.space_key}`].map((path) => this.repo.findSource("skill", entry.id, finder.platform, path)).find((row) => row?.revision_id)
        // Which revision this text was written from (§9.3). What the Agent itself wrote follows the revision it was
        // served, or the current one. A copy follows the revision it held; a copy whose own change was held back or
        // changed apart follows what that change followed; a copy MainSpace never saw was changed apart.
        const heldRevision = held?.revision_id ? this.repo.getSkillRevision(held.revision_id) : undefined
        const base = heldRevision && (heldRevision.state === "failed" || heldRevision.state === "waiting") ? heldRevision.follows : heldRevision?.id
        const from = upload.written ? served?.(entry?.id ?? "") : base ?? undefined
        const out = this.commitSkill({
          ...source, files: (upload.files ?? []).flatMap((file) => (file.text === undefined ? [] : [{ path: file.path, text: file.text }])),
          ...(from ? { follows: from } : entry?.revision && !upload.written ? { apart: true } : {}),
        })
        if (out.outcome === "refused") return { ...where, outcome: "refused", reason: out.reason }
        note(out.skill_id, out.revision_id)
        return { ...where, outcome: out.outcome, ...("reason" in out ? { reason: out.reason } : {}) }
      })
      // One entry that cannot be taken (a retired rule or skill) is reported and never fails the others.
      try { return taken() } catch (e) { if (e instanceof LibraryError) return { ...where, outcome: "refused", reason: e.message }; throw e }
    })
  }
}
