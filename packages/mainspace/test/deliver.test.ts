import { expect, it } from "vitest"
import { LOCAL_PRINCIPAL_ID } from "@masp/shared"
import type { AgentRow } from "../src/db/repository.js"
import { SqliteRepository } from "../src/db/sqlite.js"
import { Ledger } from "../src/services/ledger.js"
import { LibraryService } from "../src/services/library.js"
import { LibraryCheck } from "../src/services/libraryCheck.js"
import { LibraryFind } from "../src/services/libraryFind.js"
import { RegistryService } from "../src/services/registry.js"

// LibraryCheck.deliver (LLD 17 §10), with find, top and started: what a context holds, as MainSpace knows it.
function setup() {
  const t = { now: 1_800_000_000_000 }
  const repo = SqliteRepository.open(":memory:")
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "ana", 0)
  const library = new LibraryService(repo, new Ledger(repo), () => ++t.now)
  const check = new LibraryCheck(library, new LibraryFind(library, repo), repo)
  library.addRule({ scope: "space", space_key: "c:/app", path: "release/owner-authorizes", text: "---\ntitle: The owner authorizes\nwhen:\n  commands: [\"git tag v*\"]\n---\nEvery release needs the owner's authorization.\n" })
  library.addRule({ scope: "space", space_key: "c:/other", path: "private/one", text: "---\ntitle: Another space's rule\nwhen: always\n---\nOnly for the other space.\n" })
  library.commitSkill({ scope: "space", space_key: "c:/app", text: "---\nname: release-npm\ndescription: Releasing.\nmasp:\n  path: release/npm\n---\n# Release\nThree steps.\n\n## Before you tag\n<!-- masp: when.commands [\"git tag v*\"]; inject -->\nThis follows `rule:release/owner-authorizes`.\n\n## Publishing\nRun the dry run.\n" })
  const agent = { id: "agt_a", directory: "c:/app" } as AgentRow
  const rule = () => repo.listRules().find((r) => r.path === "release/owner-authorizes")!
  const skill = () => repo.listSkills()[0]!
  const registry = new RegistryService(repo, new Ledger(repo), () => t.now, 1_800_000)
  const register = (id: string, tools_contract: number) => registry.register({ platform: "claude-code", host_session_id: id, handle: `@claude-code-${id}`, directory: "c:/app", host_version: "2", host_created_at: t.now, host_updated_at: t.now, origin: "live", idempotency_key: id, tools_contract }).body.agent_id
  return { check, agent, rule, skill, repo, register }
}

it("gives the texts a check asked for, counts them, and says which pointed sections this context has read", () => {
  const { check, agent, rule, skill } = setup()
  const out = check.deliver("agt_a", "c:/app", { rules: ["rules/release/owner-authorizes", "rules/private/one"], inject: ["skills/release/npm/before-you-tag"], sections: ["skills/release/npm/publishing"] })
  expect(out.texts).toEqual({ "rules/release/owner-authorizes": "Every release needs the owner's authorization.", "skills/release/npm/before-you-tag": expect.stringContaining("rule:release/owner-authorizes") })
  expect(out.read).toEqual([])
  expect(rule().delivered).toBe(1)
  expect(skill()).toMatchObject({ read: 1, hinted: 1 })
  expect([...check.seenOf("agt_a").rules]).toEqual(["rules/release/owner-authorizes"])
  // The Agent reads the section it was pointed to: the next check learns that, and it is not counted as a hint again.
  expect(check.find(agent, { path: "skills/release/npm/publishing" })).toMatchObject({ kind: "section" })
  expect(check.deliver("agt_a", "c:/app", { sections: ["skills/release/npm/publishing"] })).toEqual({ texts: {}, read: ["skills/release/npm/publishing"] })
  expect(skill().hinted).toBe(1)
})

it("serves a cited rule as text once per context, and again after the context starts anew", () => {
  const { check, agent } = setup()
  expect(check.find(agent, { path: "skills/release/npm/before-you-tag" })).toMatchObject({ section: { rules: [{ path: "rules/release/owner-authorizes" }], rule_paths: [] } })
  expect(check.find(agent, { path: "skills/release/npm/before-you-tag" })).toMatchObject({ section: { rules: [], rule_paths: ["rules/release/owner-authorizes"] } })
  check.started("agt_a")
  expect(check.find(agent, { path: "skills/release/npm/before-you-tag" })).toMatchObject({ section: { rules: [{ path: "rules/release/owner-authorizes" }] } })
})

it("answers a place that holds nothing with how to look, and names both branches at the top of the tree", () => {
  const { check, agent } = setup()
  expect(check.find(agent, { path: "skills/none" })).toMatchObject({ error: "NOT_FOUND", hint: expect.stringContaining("masp_tool_find") })
  expect(check.find(agent, { task: "release" })).toMatchObject({ kind: "task" })
  expect(check.top(agent)).toEqual([
    { path: "rules", kind: "rules", summary: expect.stringContaining("1 rule of this MainSpace") },
    { path: "skills", kind: "skills", summary: expect.stringContaining("1 skill:") },
  ])
  expect(check.top({ id: "agt_b", directory: "c:/empty" } as AgentRow).map((c) => c.summary)).toEqual(["No rules yet.", "No skills yet."])
})

it("adds up the checks an Agent's hooks ran, and switches a derived key off once its pointers keep going unread", () => {
  const t = { now: 1_800_000_000_000 }
  const repo = SqliteRepository.open(":memory:")
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "ana", 0)
  const library = new LibraryService(repo, new Ledger(repo), () => ++t.now, { derivedUnread: 3, absentMs: 7 * 24 * 3_600_000 })
  const check = new LibraryCheck(library, new LibraryFind(library, repo), repo)
  library.commitSkill({ scope: "space", space_key: "c:/app", text: "---\nname: db\ndescription: The database.\n---\n# Database\n\n## Migrating\n```sh\ndbtool migrate --all\n```\n" })
  const derived = () => library.keyTable("c:/app").sections.filter((s) => s.derived).map((s) => s.path)
  expect(derived()).toEqual(["skills/db/migrating"])
  check.deliver("agt_a", "c:/app", { counts: { run: 5, found: 2, late: 1, skipped: 0 } })
  check.deliver("agt_a", "c:/app", { counts: { run: 3, found: 0, late: 0, skipped: 1 } })
  expect(check.checks()).toEqual([{ agent_id: "agt_a", handle: null, platform: null, run: 8, found: 2, late: 1, skipped: 1 }])
  // Two pointers unread, then a read: the count starts again. Three in a row: the key is switched off and listed.
  const point = () => { check.started("agt_a"); check.deliver("agt_a", "c:/app", { sections: ["skills/db/migrating"] }) }
  point(); point()
  check.find({ id: "agt_a", directory: "c:/app" } as AgentRow, { path: "skills/db/migrating" })
  point(); point()
  expect(derived()).toEqual(["skills/db/migrating"])
  point()
  expect(derived()).toEqual([])
  expect(library.overview().skills[0]).toMatchObject({ name: "db", switched_off: ["skills/db/migrating"] })
  // Read again (found by search or by its path), it points again.
  check.find({ id: "agt_a", directory: "c:/app" } as AgentRow, { path: "skills/db/migrating" })
  expect(derived()).toEqual(["skills/db/migrating"])
})

it("says whether a context stated a task, until it starts anew, and never asks one for a sentence its tool list cannot take", () => {
  const { check, repo, register } = setup()
  const id = register("s1", 5)
  expect(check.deliver(id, "c:/app", { stated: true })).toMatchObject({ stated: false })
  check.find(repo.getAgent(id)!, { task: "cut the release" })
  expect(check.deliver(id, "c:/app", { stated: true })).toMatchObject({ stated: true })
  check.started(id)
  expect(check.deliver(id, "c:/app", { stated: true })).toMatchObject({ stated: false })
  // A request that does not ask is not answered about it; an older tool list is never told to state one.
  expect(check.deliver(id, "c:/app", {})).not.toHaveProperty("stated")
  expect(check.deliver(register("s2", 4), "c:/app", { stated: true })).toMatchObject({ stated: true })
})
