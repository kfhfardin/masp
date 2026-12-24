import { ENTRY_PATH, ID_PREFIX, LOCAL_PRINCIPAL_ID, uuidv7, type RuleKeys } from "@masp/shared"
import { sha256hex } from "../crypto.js"
import type { LibraryScope, RuleRevisionRow, RuleRow } from "../db/library.js"
import type { Repository } from "../db/repository.js"
import type { Ledger } from "./ledger.js"
import { parseRuleFile } from "./libraryParse.js"

// LLD 17: the registry of rules and skills in MainSpace. This file holds what happens to a rule: a rule file that is new
// or changed is a proposal that binds nobody, and it takes force only when the owner confirms it, by hand or through
// the Agent that carried its user's yes (§6.2, D13). Every write is one transaction with its ledger event (§9.5).

export class LibraryError extends Error {
  constructor(readonly code: "NOT_FOUND" | "INVALID_PATH" | "NOTHING_TO_CONFIRM" | "RETIRED", message: string) { super(message) }
}

export type RuleSource = { scope: LibraryScope; space_key?: string; path: string; text: string; source_host?: string; source_path?: string; author_agent?: string }

export type ProposeOutcome =
  | { outcome: "refused"; reason: string }
  | { outcome: "proposed" | "waiting" | "unchanged"; rule_id: string; revision_id: string }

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
  constructor(private readonly repo: Repository, private readonly ledger: Ledger, private readonly now: () => number) {}

  // A rule file as it was found: catalogued and shown, and in force for nobody (§6.2). The same text again changes
  // nothing. A file that does not validate is refused with its reason and nothing is stored (§9.3).
  proposeRule(source: RuleSource): ProposeOutcome {
    if (!ENTRY_PATH.test(source.path)) throw new LibraryError("INVALID_PATH", "a rule's path is lowercase names joined by `/`")
    const spaceKey = source.scope === "space" ? source.space_key ?? "" : ""
    if (source.scope === "space" && !spaceKey) throw new LibraryError("INVALID_PATH", "a space rule names its space")
    const parsed = parseRuleFile(source.text)
    if (!parsed.ok) return { outcome: "refused", reason: parsed.reason }
    const { meta, body } = parsed.value
    const hash = `sha256:${sha256hex(JSON.stringify(canonical(meta)) + "\n" + body)}`
    const now = this.now()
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
      this.ledger.append({ type: "rule.proposed", actor: source.author_agent ?? LOCAL_PRINCIPAL_ID, subject_kind: "rule", subject_id: rule.id, payload: { path: source.path, scope: source.scope, revision: revision.id, title: meta.title }, now })
      return { outcome: "proposed", rule_id: rule.id, revision_id: revision.id }
    })
  }

  // The owner's word puts a proposal in force. `carried_by` is the Agent that asked its user and passed the yes on: the
  // answer is the user's, and the record says who carried it.
  confirmRule(ruleID: string, by: { carried_by?: string; revision_id?: string } = {}): RuleRevisionRow {
    const now = this.now()
    return this.repo.transaction(() => {
      const rule = this.repo.getRule(ruleID)
      if (!rule) throw new LibraryError("NOT_FOUND", "no such rule")
      if (rule.state === "retired") throw new LibraryError("RETIRED", "this rule was retired by the owner")
      const proposal = this.repo.ruleProposal(ruleID)
      if (!proposal || (by.revision_id && by.revision_id !== proposal.id)) throw new LibraryError("NOTHING_TO_CONFIRM", "no proposal of this rule waits, or a newer one replaced the one named")
      this.repo.confirmRuleRevision(ruleID, proposal.id, LOCAL_PRINCIPAL_ID, by.carried_by ?? null, now)
      this.ledger.append({ type: "rule.confirmed", actor: LOCAL_PRINCIPAL_ID, subject_kind: "rule", subject_id: ruleID, payload: { path: rule.path, revision: proposal.id, carried_by: by.carried_by ?? null, replaced: rule.confirmed_revision }, now })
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
    const now = this.now()
    return this.repo.transaction(() => {
      const rule = this.repo.getRule(ruleID)
      if (!rule) throw new LibraryError("NOT_FOUND", "no such rule")
      if (rule.state === "retired") throw new LibraryError("RETIRED", "this rule was retired by the owner")
      if (rule.state === state) return rule
      this.repo.setRuleState(ruleID, state, now)
      this.ledger.append({ type: state === "blocked" ? "rule.blocked" : state === "retired" ? "rule.retired" : "rule.unblocked", actor: LOCAL_PRINCIPAL_ID, subject_kind: "rule", subject_id: ruleID, payload: { path: rule.path }, now })
      return this.repo.getRule(ruleID)!
    })
  }

  proposals(): { rule: RuleRow; revision: RuleRevisionRow }[] {
    return this.repo.listRuleProposals()
  }

  // The rules that bind an Agent of one space: its space's first, then every space's, each by its path.
  rulesFor(spaceKey: string): RuleInForce[] {
    return this.repo.rulesInForce(spaceKey).map(({ rule, revision }) => ({
      id: rule.id, path: `rules/${rule.path}`, scope: rule.scope, title: revision.title, when: JSON.parse(revision.keys) as RuleInForce["when"],
      verify: revision.verify, enforce: revision.enforce === 1, settles: revision.settles ? (JSON.parse(revision.settles) as string[]) : null, holds: revision.holds, text: revision.body, revision: revision.id,
    }))
  }
}
