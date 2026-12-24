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

export interface LibraryRepository {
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
}
