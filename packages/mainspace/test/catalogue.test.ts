import { expect, it } from "vitest"
import { LOCAL_PRINCIPAL_ID } from "@masp/shared"
import { SqliteRepository } from "../src/db/sqlite.js"
import { Ledger } from "../src/services/ledger.js"
import { LibraryService, type Finder, type Upload } from "../src/services/library.js"

// LibraryService.catalogue (LLD 17 §9.1, §9.3), with wanted: an Agent's start tells MainSpace what its host can read.
function setup() {
  const t = { now: 1_800_000_000_000 }
  const repo = SqliteRepository.open(":memory:")
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "ana", 0)
  const library = new LibraryService(repo, new Ledger(repo), () => ++t.now)
  return { repo, library }
}
const claude: Finder = { agent_id: "agt_claude", platform: "claude-code", space_key: "c:/app" }
const codex: Finder = { agent_id: "agt_codex", platform: "codex", space_key: "c:/app" }
const skillText = (body: string) => `---\nname: deploy\ndescription: Deploying.\n---\n# Deploy\n${body}\n`
const skill = (body: string, sha256: string, source = "c:/app/.claude/skills/deploy", more: Partial<Upload> = {}): Upload => ({ kind: "skill", scope: "space", key: "deploy", sha256, text: skillText(body), sources: [source], ...more })
const rule = (text: string, sha256: string): Upload => ({ kind: "rule", scope: "all", key: "secrets/never-in-messages", sha256, text: `---\ntitle: No credentials in messages\nwhen: always\n---\n${text}\n`, sources: ["c:/users/ana/.agents/rules/secrets/never-in-messages.md"] })
const line = ({ kind, scope, key, sha256 }: Upload) => ({ kind, scope, key, sha256 })

it("asks for everything at a first start, takes it, and asks for nothing at a second start", () => {
  const { library } = setup()
  const found = [rule("Never.", "r1"), skill("Ship it.", "s1", undefined, { files: [{ path: "references/steps.md", text: "# Steps\nOne.\n" }, { path: "scripts/go.sh" }] })]
  expect(library.wanted(claude, found.map(line))).toEqual(found.map(line))
  expect(library.catalogue(claude, found)).toEqual([
    { kind: "rule", scope: "all", key: "secrets/never-in-messages", outcome: "proposed" }, { kind: "skill", scope: "space", key: "deploy", outcome: "current" },
  ])
  expect(library.wanted(claude, found.map(line))).toEqual([])
  expect(library.readSection("c:/app", "skills/deploy/references/steps")?.section.text).toContain("One.")
  expect(library.rulesFor("c:/app")).toEqual([])
})

it("does not ask a second host for a text it already holds, and notes that host's copy", () => {
  const { repo, library } = setup()
  const first = library.catalogue(claude, [skill("Ship it.", "s1")])
  expect(library.wanted(codex, [line(skill("Ship it.", "s1"))])).toEqual([])
  const id = library.skillsFor("c:/app")[0]!
  expect(repo.findSource("skill", id.id, "codex", "manifest:c:/app")).toMatchObject({ hash: "s1", revision_id: id.current_revision })
  expect(first[0]!.outcome).toBe("current")
})

it("takes a change from a copy that held the current revision as the next revision", () => {
  const { library } = setup()
  library.catalogue(claude, [skill("Ship it.", "s1")])
  expect(library.catalogue(claude, [skill("Ship it twice.", "s2")])).toMatchObject([{ outcome: "current" }])
  expect(library.readSection("c:/app", "skills/deploy")?.section.text).toContain("twice")
})

it("changes nothing for a copy that is out of date, and makes a conflict of one that was changed apart", () => {
  const { library } = setup()
  library.catalogue(claude, [skill("Ship it.", "s1")])
  library.catalogue(codex, [skill("Ship it.", "s1", "c:/app/.agents/skills/deploy")])
  library.catalogue(claude, [skill("Ship it twice.", "s2")])
  expect(library.wanted(codex, [line(skill("Ship it.", "s1"))])).toEqual([])
  expect(library.readSection("c:/app", "skills/deploy")?.section.text).toContain("twice")
  expect(library.catalogue(codex, [skill("Ship it my way.", "s3", "c:/app/.agents/skills/deploy")])).toMatchObject([{ outcome: "conflict", reason: expect.stringContaining("changed apart") }])
  expect(library.readSection("c:/app", "skills/deploy")?.section.text).toContain("twice")
})

it("treats a copy MainSpace never saw as a stranger's, unless the adapter saw its Agent write it", () => {
  const { library } = setup()
  library.catalogue(claude, [skill("Ship it.", "s1")])
  expect(library.catalogue(codex, [skill("A different deploy.", "s9", "c:/app/.codex/skills/deploy")])).toMatchObject([{ outcome: "conflict" }])
  expect(library.catalogue(codex, [skill("Ship it, and announce it.", "s4", "c:/app/.agents/skills/deploy", { written: true })])).toMatchObject([{ outcome: "current" }])
  expect(library.readSection("c:/app", "skills/deploy")?.section.text).toContain("announce")
})

it("reports what it refused with the reason, and keeps the rest", () => {
  const { library } = setup()
  const out = library.catalogue(claude, [{ ...rule("x", "bad"), text: "---\ntitle: x\n---\nNo case." }, skill("Ship it.", "s1")])
  expect(out).toEqual([
    { kind: "rule", scope: "all", key: "secrets/never-in-messages", outcome: "refused", reason: expect.stringContaining("`when` is required") }, { kind: "skill", scope: "space", key: "deploy", outcome: "current" },
  ])
  expect(library.wanted(claude, [line(rule("x", "bad"))])).toHaveLength(1)
})
