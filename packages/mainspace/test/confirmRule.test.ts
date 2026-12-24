import { expect, it } from "vitest"
import { LOCAL_PRINCIPAL_ID } from "@masp/shared"
import { SqliteRepository } from "../src/db/sqlite.js"
import { Ledger } from "../src/services/ledger.js"
import { LibraryService } from "../src/services/library.js"

// LibraryService.confirmRule (LLD 17 §6.2, D13), with setRuleState: only the owner's word puts a rule in force.
function setup() {
  const t = { now: 1_800_000_000_000 }
  const repo = SqliteRepository.open(":memory:")
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "ana", 0)
  const library = new LibraryService(repo, new Ledger(repo), () => ++t.now)
  const events = () => repo.listEvents({ since: 0, limit: 100 }).filter((e) => e.subject_kind === "rule").map((e) => e.type)
  return { repo, library, events }
}
const file = (text: string) => `---\ntitle: The owner authorizes every release\nwhen:\n  commands: ["git tag v*"]\n---\n${text}\n`
const release = { scope: "space" as const, space_key: "c:/app", path: "release/owner-authorizes" }
const proposed = (library: ReturnType<typeof setup>["library"], text: string) => {
  const out = library.proposeRule({ ...release, text: file(text) })
  if (out.outcome === "refused") throw new Error(out.reason)
  return out
}

it("puts the waiting proposal in force, records who carried the user's yes, and retires the text before it", () => {
  const { repo, library, events } = setup()
  const first = proposed(library, "Ask the owner.")
  expect(library.confirmRule(first.rule_id)).toMatchObject({ state: "confirmed", confirmed_by: LOCAL_PRINCIPAL_ID, carried_by: null })
  const second = proposed(library, "Ask the owner first.")
  expect(library.confirmRule(first.rule_id, { carried_by: "agt_9" })).toMatchObject({ id: second.revision_id, carried_by: "agt_9" })
  expect(repo.getRuleRevision(first.revision_id)!.state).toBe("superseded")
  expect(library.rulesFor("c:/app")).toMatchObject([{ text: "Ask the owner first.", revision: second.revision_id, enforce: false, verify: null }])
  expect(events()).toEqual(["rule.proposed", "rule.confirmed", "rule.proposed", "rule.confirmed"])
})

it("confirms nothing when no proposal waits, when a newer one replaced the one named, or when the rule is unknown", () => {
  const { library } = setup()
  const first = proposed(library, "Ask the owner.")
  const second = proposed(library, "Ask the owner first.")
  expect(() => library.confirmRule(first.rule_id, { revision_id: first.revision_id })).toThrow("no proposal of this rule waits")
  library.confirmRule(first.rule_id, { revision_id: second.revision_id })
  expect(() => library.confirmRule(first.rule_id)).toThrow("no proposal of this rule waits")
  expect(() => library.confirmRule("rul_none")).toThrow("no such rule")
})

it("blocks a rule for every Agent until it is let back, and retires one for good with its rows kept", () => {
  const { repo, library, events } = setup()
  const rule = proposed(library, "Ask the owner.")
  library.confirmRule(rule.rule_id)
  library.setRuleState(rule.rule_id, "blocked")
  expect(library.rulesFor("c:/app")).toEqual([])
  library.setRuleState(rule.rule_id, "active")
  expect(library.rulesFor("c:/app")).toHaveLength(1)
  library.setRuleState(rule.rule_id, "retired")
  expect(library.rulesFor("c:/app")).toEqual([])
  expect(repo.getRuleRevision(rule.revision_id)!.body).toBe("Ask the owner.")
  expect(() => library.setRuleState(rule.rule_id, "active")).toThrow("retired")
  expect(() => library.proposeRule({ ...release, text: file("Back again.") })).toThrow("retired")
  expect(events().slice(2)).toEqual(["rule.blocked", "rule.unblocked", "rule.retired"])
})
