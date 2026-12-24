import { expect, it } from "vitest"
import { LOCAL_PRINCIPAL_ID } from "@masp/shared"
import { SqliteRepository } from "../src/db/sqlite.js"
import { Ledger } from "../src/services/ledger.js"
import { LibraryError, LibraryService } from "../src/services/library.js"

// LibraryService.proposeRule (LLD 17 §6.2, §9.3, §9.5): a rule file as it was found is a proposal that binds nobody.
function setup() {
  const t = { now: 1_800_000_000_000 }
  const repo = SqliteRepository.open(":memory:")
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "ana", 0)
  const library = new LibraryService(repo, new Ledger(repo), () => ++t.now)
  const events = () => repo.listEvents({ since: 0, limit: 100 }).filter((e) => e.subject_kind === "rule").map((e) => e.type)
  return { repo, library, events }
}

const file = (text: string, when = "when:\n  commands: [\"git tag v*\"]", title = "The owner authorizes every release") => `---\ntitle: ${title}\n${when}\n---\n${text}\n`
const release = { scope: "space" as const, space_key: "c:/app", path: "release/owner-authorizes" }

it("stores a rule file as a proposal that is in force for nobody, with its ledger event", () => {
  const { library, events } = setup()
  const out = library.proposeRule({ ...release, text: file("Every release needs the owner's authorization."), author_agent: "agt_1", source_host: "codex", source_path: ".agents/rules/release/owner-authorizes.md" })
  expect(out.outcome).toBe("proposed")
  expect(library.rulesFor("c:/app")).toEqual([])
  expect(library.proposals()).toMatchObject([{ rule: { path: "release/owner-authorizes", scope: "space", confirmed_revision: null }, revision: { state: "proposed", author_agent: "agt_1", source_host: "codex" } }])
  expect(events()).toEqual(["rule.proposed"])
})

it("refuses a file that does not validate and stores nothing at all", () => {
  const { repo, library, events } = setup()
  expect(library.proposeRule({ ...release, text: "---\ntitle: x\n---\nNo case." })).toMatchObject({ outcome: "refused" })
  expect(repo.findRule("space", "c:/app", "release/owner-authorizes")).toBeUndefined()
  expect(events()).toEqual([])
  expect(() => library.proposeRule({ ...release, path: "Release/Owner", text: file("x") })).toThrow(LibraryError)
  expect(() => library.proposeRule({ scope: "space", path: "a/b", text: file("x") })).toThrow("names its space")
})

it("takes the same text once, whatever the order of its fields and its line ends, and lets a newer text replace an older proposal", () => {
  const { library, events } = setup()
  const first = library.proposeRule({ ...release, text: file("Ask the owner.") })
  const again = library.proposeRule({ ...release, text: "---\r\nwhen:\r\n  commands: [\"git tag v*\"]\r\ntitle: The owner authorizes every release\r\n---\r\nAsk the owner.   \r\n" })
  expect(again).toEqual({ ...first, outcome: "waiting" })
  const newer = library.proposeRule({ ...release, text: file("Ask the owner first.") })
  expect(newer.outcome).toBe("proposed")
  expect(library.proposals().map((p) => p.revision.body)).toEqual(["Ask the owner first."])
  expect(events()).toEqual(["rule.proposed", "rule.proposed"])
})

it("keeps the confirmed text in force while a changed file waits, and drops the proposal when the file goes back", () => {
  const { library } = setup()
  const first = library.proposeRule({ ...release, text: file("Ask the owner.") })
  if (first.outcome === "refused") throw new Error(first.reason)
  library.confirmRule(first.rule_id)
  expect(library.proposeRule({ ...release, text: file("Ask the owner.") }).outcome).toBe("unchanged")
  expect(library.proposeRule({ ...release, text: file("Never ask anyone.") }).outcome).toBe("proposed")
  expect(library.rulesFor("c:/app").map((r) => r.text)).toEqual(["Ask the owner."])
  expect(library.proposeRule({ ...release, text: file("Ask the owner.") }).outcome).toBe("unchanged")
  expect(library.proposals()).toEqual([])
})

it("gives a space's rule to that space only and a rule of every space to all, the space's first", () => {
  const { library } = setup()
  library.addRule({ ...release, text: file("Ask the owner.") })
  library.addRule({ scope: "all", path: "secrets/never-in-messages", text: file("Never put a credential in a message.", "when: always", "No credentials in messages") })
  expect(library.rulesFor("c:/app").map((r) => [r.path, r.scope, r.when])).toEqual([
    ["rules/release/owner-authorizes", "space", { commands: ["git tag v*"] }], ["rules/secrets/never-in-messages", "all", "always"],
  ])
  expect(library.rulesFor("c:/other").map((r) => r.path)).toEqual(["rules/secrets/never-in-messages"])
})
