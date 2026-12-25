import { expect, it } from "vitest"
import { LOCAL_PRINCIPAL_ID } from "@masp/shared"
import { SqliteRepository } from "../src/db/sqlite.js"
import { Ledger } from "../src/services/ledger.js"
import { LibraryService, type Finder, type Upload } from "../src/services/library.js"

// LibraryService.wanted (LLD 17 §9.1): a copy no longer found where it was is marked absent there, and a skill whose
// every folder copy has been gone for the whole waiting time is no longer in force, unless something cites it. With
// confirmRule's part of §7.4: a rule's own citations.
function setup(absentMs = 1_000) {
  const t = { now: 1_800_000_000_000 }
  const repo = SqliteRepository.open(":memory:")
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "ana", 0)
  const library = new LibraryService(repo, new Ledger(repo), () => ++t.now, { derivedUnread: 20, absentMs })
  return { repo, library, t }
}
const claude: Finder = { agent_id: "agt_claude", platform: "claude-code", space_key: "c:/app" }
const skill = (name: string, body: string, sha256 = name): Upload => ({ kind: "skill", scope: "space", key: name, sha256, text: `---\nname: ${name}\ndescription: About ${name}.\n---\n# ${name}\n${body}\n`, sources: [`c:/app/.claude/skills/${name}`] })
const line = ({ kind, scope, key, sha256, sources }: Upload) => ({ kind, scope, key, sha256, sources })

it("keeps a skill whose folder is gone for the waiting time, then takes it out of force unless something cites it, and brings it back with its folder", () => {
  const { library, t } = setup()
  const guide = skill("guide", "Follow `skill:runbook`."), runbook = skill("runbook", "The steps."), notes = skill("notes", "Some notes.")
  library.catalogue(claude, [runbook, notes, guide])
  expect(library.skillsFor("c:/app").map((s) => s.name)).toEqual(["guide", "notes", "runbook"])
  // The next start finds only the guide: the other two folders are gone. Nothing changes yet.
  expect(library.wanted(claude, [line(guide)])).toEqual([])
  expect(library.skillsFor("c:/app").map((s) => s.name)).toEqual(["guide", "notes", "runbook"])
  expect(library.overview().skills.map((s) => s.absent)).toEqual([false, false, false])
  // The waiting time passes: the skill nobody cites is out of force; the one the guide cites stays.
  t.now += 2_000
  expect(library.skillsFor("c:/app").map((s) => s.name)).toEqual(["guide", "runbook"])
  expect(library.readSection("c:/app", "skills/notes")).toBeUndefined()
  expect(library.searchLexical("c:/app", "notes")).toEqual([])
  expect(library.overview().skills.find((s) => s.name === "notes")).toMatchObject({ state: "active", absent: true })
  // Its folder is back, with the same text: nothing is sent again, and it is in force again.
  expect(library.wanted(claude, [line(guide), line(notes)])).toEqual([])
  expect(library.skillsFor("c:/app").map((s) => s.name)).toEqual(["guide", "notes", "runbook"])
})

it("does not mark another space's copies absent, and never takes a rule out of force for a missing file", () => {
  const { library, t } = setup()
  const other: Finder = { agent_id: "agt_b", platform: "claude-code", space_key: "c:/other" }
  library.catalogue(other, [skill("elsewhere", "Another project's skill.")])
  library.catalogue(claude, [{ kind: "rule", scope: "space", key: "build/lint-first", sha256: "r1", text: "---\ntitle: Lint first\nwhen: always\n---\nLint before you build.\n", sources: ["c:/app/.agents/rules/build/lint-first.md"] }])
  library.confirmRule(library.overview().rules[0]!.id)
  library.wanted(claude, [])
  t.now += 5_000
  expect(library.skillsFor("c:/other").map((s) => s.name)).toEqual(["elsewhere"])
  expect(library.rulesFor("c:/app").map((r) => r.path)).toEqual(["rules/build/lint-first"])
})

it("stores what a rule cites, and lets the owner confirm it only once every cited entry is in MASP", () => {
  const { library } = setup()
  const rule = (path: string, body: string, scope: "space" | "all" = "space") => library.proposeRule({ scope, ...(scope === "space" ? { space_key: "c:/app" } : {}), path, text: `---\ntitle: ${path}\nwhen: always\n---\n${body}\n` })
  const proposed = rule("release/owner-authorizes", "The owner authorizes. How: `skill:release/publishing`.")
  if (proposed.outcome !== "proposed") throw new Error("setup")
  expect(library.overview().rules[0]!.proposal).toMatchObject({ waits_for: ["skill:release/publishing"] })
  expect(() => library.confirmRule(proposed.rule_id)).toThrow("it cites what MASP does not hold yet: skill:release/publishing")
  expect(library.rulesFor("c:/app")).toEqual([])
  // The skill cites the rule back, so it waits for the rule; the rule can now be confirmed, and both are in force.
  expect(library.commitSkill({ scope: "space", space_key: "c:/app", text: "---\nname: release\ndescription: Releasing.\n---\n# Release\n\n## Publishing\nThis follows `rule:release/owner-authorizes`.\n" })).toMatchObject({ outcome: "waiting" })
  expect(library.overview().rules[0]!.proposal).toMatchObject({ waits_for: [] })
  library.confirmRule(proposed.rule_id)
  expect(library.rulesFor("c:/app").map((r) => r.path)).toEqual(["rules/release/owner-authorizes"])
  expect(library.skillsFor("c:/app").map((s) => s.name)).toEqual(["release"])
  // A rule of every space cannot cite what one space has.
  expect(rule("all/see-release", "See `skill:release/publishing`.", "all")).toEqual({ outcome: "refused", reason: "a rule of every space cannot cite skill:release/publishing, which belongs to one space" })
  expect(library.overview().rules).toHaveLength(1)
})
