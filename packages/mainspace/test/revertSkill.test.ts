import { expect, it } from "vitest"
import { LOCAL_PRINCIPAL_ID } from "@masp/shared"
import { SqliteRepository } from "../src/db/sqlite.js"
import { Ledger } from "../src/services/ledger.js"
import { LibraryError, LibraryService } from "../src/services/library.js"

// LibraryService.revertSkill (LLD 17 §9.3, §9.4), with setSkillState and confirmSkill: the owner's controls of a skill.
function setup() {
  const t = { now: 1_800_000_000_000 }
  const repo = SqliteRepository.open(":memory:")
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "ana", 0)
  const library = new LibraryService(repo, new Ledger(repo), () => ++t.now)
  const skill = (body: string, more = "") => library.commitSkill({ scope: "space", space_key: "c:/app", text: `---\nname: deploy\ndescription: Deploying.\n${more}---\n# Deploy\n${body}\n`, author_agent: "agt_a" })
  const text = () => library.readSection("c:/app", "skills/deploy")?.section.text ?? ""
  const events = () => repo.listEvents({ since: 0, limit: 200 }).map((e) => e.type)
  return { repo, library, skill, text, events }
}

it("reverts a skill to an earlier revision, and the text it replaced is not made current again by a copy that still holds it", () => {
  const { library, skill, text, events } = setup()
  const first = skill("Ship it.")
  const second = skill("Ship it twice.")
  if (first.outcome !== "current" || second.outcome !== "current") throw new Error("setup")
  expect(library.revertSkill(first.skill_id, first.revision_id)).toMatchObject({ id: first.revision_id, state: "current" })
  expect(text()).toContain("Ship it.")
  expect(library.revisionsOf(first.skill_id).map((r) => r.state)).toEqual(["current", "reverted"])
  expect(events()).toContain("skill.reverted")
  // The folder still holds the later text: it is known, and it changes nothing.
  expect(skill("Ship it twice.")).toMatchObject({ outcome: "unchanged", revision_id: first.revision_id })
  expect(text()).toContain("Ship it.")
  // A new change goes on from the revision the owner chose.
  expect(skill("Ship it three times.")).toMatchObject({ outcome: "current" })
  expect(() => library.revertSkill(first.skill_id, "srv_none")).toThrow(LibraryError)
})

it("blocks a skill from every Agent until the owner lets it back, and retires one for good", () => {
  const { library, skill, events } = setup()
  const made = skill("Ship it.")
  if (made.outcome !== "current") throw new Error("setup")
  library.setSkillState(made.skill_id, "blocked")
  expect(library.skillsFor("c:/app")).toEqual([])
  expect(library.readSection("c:/app", "skills/deploy")).toBeUndefined()
  expect(library.searchLexical("c:/app", "ship")).toEqual([])
  library.setSkillState(made.skill_id, "active")
  expect(library.skillsFor("c:/app")).toHaveLength(1)
  library.setSkillState(made.skill_id, "retired")
  expect(library.skillsFor("c:/app")).toEqual([])
  expect(() => library.setSkillState(made.skill_id, "active")).toThrow(/retired/)
  expect(() => skill("Ship it again.")).toThrow(/retired/)
  expect(library.revisionsOf(made.skill_id)).toHaveLength(1)
  expect(events()).toEqual(expect.arrayContaining(["skill.blocked", "skill.unblocked", "skill.retired"]))
})

it("makes a change that loosens a skill current only on the owner's word, as it was written, with who carried it", () => {
  const { repo, library, skill, text } = setup()
  library.addRule({ scope: "space", space_key: "c:/app", path: "release/owner-authorizes", text: "---\ntitle: The owner authorizes\nwhen:\n  tasks: [release]\n---\nEvery release needs the owner's authorization.\n" })
  const made = skill("Ship it. This follows `rule:release/owner-authorizes`.")
  const loosened = skill("Ship it, with nobody asked.")
  if (made.outcome !== "current") throw new Error("setup")
  expect(loosened).toMatchObject({ outcome: "failed", reason: expect.stringContaining("release/owner-authorizes") })
  expect(text()).toContain("rule:release/owner-authorizes")
  expect(library.overview().skills[0]).toMatchObject({ name: "deploy", revisions: 2, held: { revision: (loosened as { revision_id: string }).revision_id } })
  expect(() => library.confirmSkill(made.skill_id, { revision_id: "srv_other" })).toThrow(/no change of this skill waits/)
  expect(library.confirmSkill(made.skill_id, { carried_by: "agt_a" })).toMatchObject({ state: "current" })
  expect(text()).toContain("with nobody asked")
  expect(repo.listEvents({ since: 0, limit: 200 }).find((e) => e.type === "skill.loosened")?.payload).toMatchObject({ carried_by: "agt_a" })
  expect(() => library.confirmSkill(made.skill_id)).toThrow(/no change of this skill waits/)
})
