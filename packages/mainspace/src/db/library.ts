// LLD 17 (schema v14): the rows of the registry of rules and skills, and what the services ask of the store. "Library"
// is this server's name for that registry, because `registry.ts` is the registry of Agents.

export type LibraryScope = "space" | "all"
export type RuleState = "active" | "blocked" | "retired"
export type RuleRevisionState = "proposed" | "confirmed" | "superseded"

export interface RuleRow {
  id: string
  scope: LibraryScope
  // The space a rule belongs to; "" for a rule of every space.
  space_key: string
  // Its place under `rules/`.
  path: string
  // The revision in force. Null while the rule has only ever been proposed (§6.2).
  confirmed_revision: string | null
  state: RuleState
  delivered: number
  verified: number
  enforced: number
  misses: number
  created_at: number
  updated_at: number
}

export interface RuleRevisionRow {
  id: string
  rule_id: string
  title: string
  // JSON: "always", the keys of `when`, or null for a settlement.
  keys: string
  verify: string | null
  enforce: number
  // JSON list of the tree paths a settlement settles, and the one it lets stand.
  settles: string | null
  holds: string | null
  body: string
  hash: string
  source_host: string | null
  source_path: string | null
  author_agent: string | null
  state: RuleRevisionState
  confirmed_by: string | null
  // The Agent that carried its user's yes, when the owner did not confirm by hand (D13).
  carried_by: string | null
  created_at: number
  confirmed_at: number | null
}

export type SkillRevisionState = "current" | "superseded" | "failed" | "waiting" | "reverted"

export interface SkillRow {
  id: string
  scope: LibraryScope
  space_key: string
  name: string
  // Its place under `skills/`: the ideas above it, then its own name (§7.3).
  path: string
  current_revision: string | null
  state: RuleState
  hinted: number
  read: number
  required_blocks: number
  misses: number
  created_at: number
  updated_at: number
}

export interface SkillRevisionRow {
  id: string
  skill_id: string
  // The revision this one was written from. A commit that follows anything but the current revision was changed apart.
  follows: string | null
  description: string
  // JSON of the skill's `masp` block.
  front_matter: string
  body: string
  hash: string
  source_host: string | null
  source_path: string | null
  author_agent: string | null
  // Why MASP's part of the regression check failed, or what a waiting revision waits for.
  regression: string | null
  state: SkillRevisionState
  created_at: number
}

export interface SkillSectionRow {
  revision_id: string
  path: string
  file: string
  title: string
  level: number
  summary: string
  keys: string | null
  derived: string
  required: number
  inject: number
  text: string
  tokens: number
  // How many times in a row a pointer through this section's derived keys was not followed by a read (§4.4).
  unread?: number | undefined
}

export interface CiteRow {
  from_kind: "rule" | "skill"
  from_revision: string
  from_section: string
  to_kind: "rule" | "skill" | "file"
  to_path: string
  to_id: string | null
  state: "resolved" | "waiting" | "broken"
}

// A row of the word channel's index. `summary` is read by the search beside the text (the author's sentence about a
// section, or its first sentence); `line` is not searched: it is the entry's small context, shown beside its path (§8.3).
export interface FtsRow { kind: "skill" | "section"; entry_id: string; revision_id: string; section: string; path: string; title: string; keywords: string; summary: string; body: string; line: string }

// LLD 17 §8.5: the semantic channel's index. One vector for each skill, section and rule under one model, as raw
// 32-bit floats; `path`, `title` and `summary` are kept beside it so a hit needs no second read.
export interface VectorRow { kind: "skill" | "section" | "rule"; entry_id: string; revision_id: string; section: string; model: string; path: string; title: string; summary: string; vector: Uint8Array }
export interface VectorHit { kind: "skill" | "section" | "rule"; entry_id: string; section: string; path: string; title: string; summary: string; vector: Uint8Array }
// `text` is the entry's short form (path, title, the sentence the word channel reads, keywords); `context`, where
// there is one, is its own text under the name and description of its skill and its headings. `summary`, here and
// in a hit of either channel, is the entry's small context, shown beside its path.
export interface VectorText { kind: "skill" | "section" | "rule"; entry_id: string; revision_id: string; section: string; path: string; title: string; summary: string; text: string; context?: string }
export interface FtsHit { kind: "skill" | "section"; entry_id: string; section: string; path: string; title: string; summary: string; score: number }

// One copy of an entry on one host: the text it holds, by the hash its adapter computed, and the revision that text is
// (§9.3, one line of revisions per skill).
export interface SourceRow { kind: "rule" | "skill"; entry_id: string; platform: string; path: string; hash: string; revision_id: string | null; seen_at: number; absent_at: number | null }

export interface ConflictRow { id: string; a_kind: string; a_id: string; b_kind: string; b_id: string; found: "marked" | "met"; state: "open" | "asking" | "settled"; asker: string | null; asked_at: number | null; settlement: string | null; created_at: number; updated_at: number }

// LLD 17 §7.8 (schema v15): a report an Agent sent when a task ended, one row per skill in it, and the revision an
// update it asked for made. All three are only ever added to.
export interface SkillReportRow { id: string; agent_id: string; space_key: string; platform: string | null; task: string | null; new_skill: string | null; created_at: number }
export interface SkillReportEntryRow { report_id: string; idx: number; skill_path: string; skill_id: string | null; read: number; used: "yes" | "part" | "no"; why: string; update_needed: number; evidence: string | null }
export type SkillReportView = SkillReportEntryRow & { agent_id: string; handle: string | null; platform: string | null; task: string | null; created_at: number; revision_id: string | null }
export interface SkillReportCounts { skill_path: string; reports: number; read: number; used: number; part: number; unused: number; update_needed: number; updated: number; last_at: number }

export type RuleCounter = "delivered" | "verified" | "enforced" | "misses"
export type SkillCounter = "hinted" | "read" | "required_blocks" | "misses"

export interface LibraryRepository {
  // Every rule and every skill, for the owner: by scope, space and path.
  listRules(): RuleRow[]
  listSkills(): SkillRow[]
  ruleRevisions(ruleID: string): RuleRevisionRow[]
  skillRevisions(skillID: string): SkillRevisionRow[]
  setSkillState(skillID: string, state: RuleState, now: number): void
  // The owner's revert (§9.3): the current revision becomes `reverted` and the skill points back to an earlier one.
  revertSkill(skillID: string, revisionID: string, now: number): void
  // Additive counters, written apart from the read that caused them (§9.5).
  bumpRule(ruleID: string, counter: RuleCounter): void
  bumpSkill(skillID: string, counter: SkillCounter): void
  listConflicts(): ConflictRow[]
  getConflict(id: string): ConflictRow | undefined
  findConflict(aID: string, bID: string): ConflictRow | undefined
  // A conflict's state moves forward (open, asking, settled), and back to open only when its settlement is blocked.
  setConflictAsking(id: string, asker: string, now: number): void
  setConflictSettled(id: string, settlement: string, now: number): void
  reopenConflict(id: string, now: number): void
  conflictsSettledBy(settlement: string): ConflictRow[]
  // The conflicts not settled yet between two revisions of one skill.
  openConflictsOfSkill(skillID: string): ConflictRow[]
  // Every active skill an entry of one space may cite, with or without a current revision yet.
  skillsCiteable(spaceKey: string): SkillRow[]
  newestWaitingRevision(skillID: string): SkillRevisionRow | undefined
  // The places a skill had before it moved; a path there still answers (§7.3).
  skillPlaces(skillID: string): string[]
  placesCovering(path: string): { skill_id: string; path: string }[]
  addSkillPlace(skillID: string, path: string): void
  // The other ideas a skill is a leaf of (`masp.also`): these places are listed and searched like its own. One that is
  // no longer named becomes an old place, which still answers.
  setAlsoPlaces(skillID: string, paths: string[]): void
  listAlsoPlaces(): { skill_id: string; path: string }[]
  moveSkill(skillID: string, path: string, now: number): void
  // Whether some space has a rule at this path, and the places of every space's own skills.
  anySpaceRule(path: string): boolean
  spaceSkillPaths(): string[]
  // The copies one host reported, and a copy no longer found where it was.
  sourcesOfPlatform(platform: string): SourceRow[]
  setSourceAbsent(row: SourceRow, now: number): void
  // Active skills every folder copy of which has been gone since before `cutoff`.
  skillsAbsentSince(cutoff: number): string[]
  // A derived key's pointer went out, or the section was read.
  bumpSectionUnread(revisionID: string, path: string): void
  resetSectionUnread(revisionID: string, path: string): void
  // Additive check counters per Agent (§13).
  addChecks(agentID: string, counts: { run: number; found: number; late: number; skipped: number }, now: number): void
  listChecks(): { agent_id: string; run: number; found: number; late: number; skipped: number; updated_at: number }[]
  // Every copy of one entry, on every host, with the revision it holds.
  listSources(kind: SourceRow["kind"], entryID: string): SourceRow[]
  insertRule(row: RuleRow): void
  getRule(id: string): RuleRow | undefined
  findRule(scope: LibraryScope, spaceKey: string, path: string): RuleRow | undefined
  insertRuleRevision(row: RuleRevisionRow): void
  getRuleRevision(id: string): RuleRevisionRow | undefined
  // The newest revision of a rule that is still a proposal.
  ruleProposal(ruleID: string): RuleRevisionRow | undefined
  // Every proposal that waits for the owner, oldest first, with its rule.
  listRuleProposals(): { rule: RuleRow; revision: RuleRevisionRow }[]
  // Marks a rule's open proposals superseded; a confirmed revision is never touched.
  supersedeRuleProposals(ruleID: string): void
  // Puts one revision in force: it becomes `confirmed`, the one before it `superseded`, and the rule points to it.
  confirmRuleRevision(ruleID: string, revisionID: string, confirmedBy: string, carriedBy: string | null, now: number): void
  setRuleState(ruleID: string, state: RuleState, now: number): void
  // The rules in force for an Agent of one space: active, confirmed, of that space or of every space.
  rulesInForce(spaceKey: string): { rule: RuleRow; revision: RuleRevisionRow }[]

  insertSkill(row: SkillRow): void
  getSkill(id: string): SkillRow | undefined
  findSkill(scope: LibraryScope, spaceKey: string, name: string): SkillRow | undefined
  // The skills an Agent of one space can use: active, with a current revision, its space's first.
  skillsInForce(spaceKey: string): SkillRow[]
  insertSkillRevision(row: SkillRevisionRow): void
  getSkillRevision(id: string): SkillRevisionRow | undefined
  // The newest revision of each skill that waits for something it cites.
  waitingSkillRevisions(): SkillRevisionRow[]
  setSkillRevisionState(id: string, state: SkillRevisionState, regression: string | null): void
  // Makes one revision current: the one before it becomes `superseded` and the skill points to the new one.
  setSkillCurrent(skillID: string, revisionID: string, now: number): void
  insertSkillSections(rows: SkillSectionRow[]): void
  skillSections(revisionID: string): SkillSectionRow[]
  insertCites(rows: CiteRow[]): void
  citesFrom(revisionID: string): CiteRow[]
  // Every citation that leads to one entry, from any revision of any other.
  citesTo(kind: CiteRow["to_kind"], entryID: string): CiteRow[]
  resolveCite(row: CiteRow): void
  insertFts(rows: FtsRow[]): void
  // Lexical search over the current revisions of the skills one space can use, best first.
  searchFts(spaceKey: string, match: string, limit: number): FtsHit[]
  ftsHolds(rows: number): boolean
  // The semantic channel (§8.5). Vectors are only ever added.
  textsWithoutVector(model: string, limit: number): VectorText[]
  insertVectors(rows: VectorRow[]): void
  skillVectors(spaceKey: string, model: string): VectorHit[]
  sectionVectors(skillIDs: string[], model: string): VectorHit[]
  ruleVectors(spaceKey: string, model: string): VectorHit[]
  findSource(kind: SourceRow["kind"], entryID: string, platform: string, path: string): SourceRow | undefined
  sourceWithHash(kind: SourceRow["kind"], entryID: string, hash: string): SourceRow | undefined
  upsertSource(row: SourceRow): void
  insertConflict(row: { id: string; a_kind: string; a_id: string; b_kind: string; b_id: string; found: "marked" | "met"; now: number }): void
  // §7.8: reports, as sent; newest first; per skill, what they say; and the revision an asked-for update made.
  insertSkillReport(row: SkillReportRow, entries: SkillReportEntryRow[]): void
  // `agent_id`: an Agent's id or its handle.
  listSkillReports(filter: { skill_path?: string | undefined; agent_id?: string | undefined; since?: number | undefined; limit: number }): SkillReportView[]
  skillReportCounts(since?: number): SkillReportCounts[]
  // The newest report of this Agent that asked for an update of this skill and has no revision yet.
  openUpdateReport(agentID: string, skillPath: string): string | undefined
  linkSkillReport(reportID: string, revisionID: string, now: number): void
}
