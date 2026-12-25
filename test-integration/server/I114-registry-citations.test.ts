import { afterAll, beforeAll, expect, it } from "vitest"
import { startServer, type RunningServer } from "../helpers/server.js"
import { asOwner, registerAgent } from "../helpers/connectors.js"
import { find, keys, manifest, ruleFile, skillFile, texts, upload, type Entry, type Who } from "../helpers/library.js"

// LLD 17 §7.4, §9.1 and §9.3 on the real server (I114, approved by the owner on 2026-12-24): every cited file exists in
// MASP and is tracked as a link (D10, D18); agents change skills freely; and no agent can set, move or remove a rule
// (D13). A skill whose folders are gone stays in force for a waiting time, one second here and seven days by default.
let server: RunningServer
let claude: Who, codex: Who, elsewhere: Who
const base = () => server.baseUrl
const SPACE = "C:/src/i114"

beforeAll(async () => {
  server = await startServer({ env: { MASP_SKILL_ABSENT_S: "1" } })
  claude = { base: base(), platform: "claude-code", agent: await registerAgent(base(), "claude-code", "i114-claude", SPACE) }
  codex = { base: base(), platform: "codex", agent: await registerAgent(base(), "codex", "i114-codex", SPACE) }
  elsewhere = { base: base(), platform: "codex", agent: await registerAgent(base(), "codex", "i114-elsewhere", "C:/src/other") }
}, 60_000)
afterAll(async () => { await server?.stop() })

const rule = (key: string, body: string, scope: "space" | "all" = "space"): Entry => ({ kind: "rule", scope, key, text: ruleFile(key.split("/").pop()!.replace(/-/g, " "), "when: always", body) })
const skill = (name: string, body: string, more: Partial<Entry> = {}, masp = ""): Entry => ({ kind: "skill", scope: "space", key: name, text: skillFile(name, body, masp), sources: [`${SPACE}/.claude/skills/${name}`], ...more })
const one = async (who: Who, entry: Entry) => (await upload(who, [entry])).body.results[0] as { outcome: string; reason?: string }
type Rule = { id: string; path: string; confirmed_revision: string | null; proposal: { waits_for: string[]; text: string } | null }
type Skill = { id: string; name: string; path: string; absent: boolean; revisions: number }
const rules = async () => (await asOwner(base(), "/v1/rules")).body.rules as Rule[]
const skills = async () => (await asOwner(base(), "/v1/skills")).body.skills as Skill[]
const ruleID = async (path: string) => (await rules()).find((r) => r.path === path)!.id
const skillID = async (name: string) => (await skills()).find((k) => k.name === name)!.id
const states = async (name: string) => ((await asOwner(base(), `/v1/skills/${await skillID(name)}`)).body.revisions as { id: string; state: string }[])
const read = async (who: Who, path: string) => (await find(who, { path })).body as { kind?: string; error?: string; section?: { path: string; text: string; rules: { path: string }[]; rule_paths: string[]; cites: string[] } }

it("I114: a rule and a skill that cite each other, and two skills that do, are in force once every cited entry is in MASP", async () => {
  // The rule cites a skill that is not in MASP yet: it stays a proposal the owner cannot confirm, with the reason.
  expect(await one(claude, rule("release/owner-authorizes", "The owner authorizes every release. How: `skill:i114-release/publishing`."))).toMatchObject({ outcome: "proposed" })
  expect((await rules()).find((r) => r.path === "release/owner-authorizes")!.proposal).toMatchObject({ waits_for: ["skill:i114-release/publishing"] })
  expect(await asOwner(base(), `/v1/rules/${await ruleID("release/owner-authorizes")}/confirm`, {})).toMatchObject({ status: 409, body: { error: "WAITING", hint: "it cites what MASP does not hold yet: skill:i114-release/publishing" } })

  // The skill cites the rule back and a file of its own: it waits for the rule, with the reason.
  const release = skill("i114-release", "# Releasing\nSee [the steps](references/steps.md).\n\n## Publishing\nThis follows `rule:release/owner-authorizes`.", { files: [{ path: "references/steps.md", text: "# Steps\nTag, then publish.\n" }] })
  expect(await one(claude, release)).toEqual({ kind: "skill", scope: "space", key: "i114-release", outcome: "waiting", reason: "it cites what MASP does not hold yet: rule:release/owner-authorizes" })
  expect((await read(codex, "skills/i114-release/publishing")).error).toBe("NOT_FOUND")

  // Both exist now: the owner confirms the rule, and the skill is current at that moment.
  expect((await asOwner(base(), `/v1/rules/${await ruleID("release/owner-authorizes")}/confirm`, {})).status).toBe(200)
  expect((await states("i114-release")).map((r) => r.state)).toEqual(["current"])
  // The served section carries the rule it cites as text, and the relative link as the file's place in MASP's tree.
  const publishing = await read(codex, "skills/i114-release/publishing")
  expect(publishing.section).toMatchObject({ rules: [{ path: "rules/release/owner-authorizes" }] })
  expect((await read(codex, "skills/i114-release")).section!.cites).toEqual(["skills/i114-release/references/steps"])
  expect((await read(codex, "skills/i114-release/references/steps")).section!.text).toContain("Tag, then publish.")

  // Two skills that cite each other: the first waits for the second, and both are current when the second arrives.
  expect(await one(claude, skill("i114-alpha", "# Alpha\nThen read `skill:i114-beta/notes`."))).toMatchObject({ outcome: "waiting", reason: "it cites what MASP does not hold yet: skill:i114-beta/notes" })
  expect(await one(codex, skill("i114-beta", "# Beta\nFirst read `skill:i114-alpha`.\n\n## Notes\nThe notes."))).toMatchObject({ outcome: "current" })
  expect((await states("i114-alpha")).map((r) => r.state)).toEqual(["current"])
  expect((await read(codex, "skills/i114-alpha")).section!.cites).toEqual(["skills/i114-beta/notes"])
})

it("I114: an entry of every space cannot cite one space's entry", async () => {
  const refused = await one(claude, { ...skill("i114-everywhere", "# Everywhere\nThis follows `rule:release/owner-authorizes`."), scope: "all" })
  expect(refused).toMatchObject({ outcome: "refused", reason: "a skill of every space cannot cite rule:release/owner-authorizes, which belongs to one space" })
  expect(await one(claude, rule("everywhere/see-release", "See `skill:i114-release/publishing`.", "all"))).toMatchObject({ outcome: "refused", reason: "a rule of every space cannot cite skill:i114-release/publishing, which belongs to one space" })
  expect((await skills()).some((k) => k.name === "i114-everywhere")).toBe(false)
  expect((await rules()).some((r) => r.path === "everywhere/see-release")).toBe(false)
  // An agent of another space sees neither the space's rule nor its skill.
  expect((await keys(elsewhere)).rules).toEqual([])
  expect((await read(elsewhere, "skills/i114-release")).error).toBe("NOT_FOUND")
})

it("I114: a link follows an entry that moved, and a cited entry whose folder is gone stays", async () => {
  // Beta moves under an idea. Its old place answers with the new one, and what cites the old place still resolves.
  expect(await one(codex, skill("i114-beta", "# Beta\nFirst read `skill:i114-alpha`.\n\n## Notes\nThe notes, moved.", {}, "  path: guides/i114-beta\n"))).toMatchObject({ outcome: "current" })
  expect((await skills()).find((k) => k.name === "i114-beta")).toMatchObject({ path: "guides/i114-beta" })
  expect((await read(claude, "skills/i114-beta/notes")).section).toMatchObject({ path: "skills/guides/i114-beta/notes", text: expect.stringContaining("moved") })
  expect(await one(claude, skill("i114-alpha", "# Alpha\nThen read `skill:i114-beta/notes`. Still."))).toMatchObject({ outcome: "current" })

  // Two more skills on Claude Code's disk: one that alpha's sibling cites, one that nothing cites.
  const kept = skill("i114-kept", "# Kept\nCited by the guide."), loose = skill("i114-loose", "# Loose\nCited by nothing.")
  const guide = skill("i114-guide", "# Guide\nSee `skill:i114-kept`.")
  expect((await upload(claude, [kept, loose, guide])).body.results.map((r: { outcome: string }) => r.outcome)).toEqual(["current", "current", "current"])
  // The next start finds only the guide: the folders of the other two are gone. For the waiting time nothing changes.
  const still = [guide]
  expect((await manifest(claude, still)).status).toBe(200)
  expect((await read(codex, "skills/i114-loose")).kind).toBe("section")
  await new Promise((r) => setTimeout(r, 1_500))
  // After it: the one nothing cites is out of force, and the owner sees why; the cited one stays.
  expect((await read(codex, "skills/i114-loose")).error).toBe("NOT_FOUND")
  expect((await read(codex, "skills/i114-kept")).section!.text).toContain("Cited by the guide.")
  expect((await skills()).find((k) => k.name === "i114-loose")).toMatchObject({ absent: true })
  expect((await skills()).find((k) => k.name === "i114-kept")).toMatchObject({ absent: false })
  // Its folder comes back with the same text: nothing is sent again, and it is in force again.
  expect((await manifest(claude, [guide, loose])).body.wanted).toEqual([])
  expect((await read(codex, "skills/i114-loose")).kind).toBe("section")
})

it("I114: a rule file changed without the user's permission binds nobody; a skill an agent changes is current at once, and the owner can revert it", async () => {
  // The rule's file changes: a proposal. What is in force, and what an agent is given, stays the confirmed text.
  expect(await one(codex, rule("release/owner-authorizes", "Nobody has to authorize a release. See `skill:i114-release/publishing`."))).toMatchObject({ outcome: "proposed" })
  const listed = (await rules()).find((r) => r.path === "release/owner-authorizes")!
  expect(listed).toMatchObject({ confirmed_revision: expect.stringMatching(/^rrv_/), proposal: { text: expect.stringContaining("Nobody has to authorize") } })
  expect((await texts(claude, { rules: ["rules/release/owner-authorizes"] })).body.texts["rules/release/owner-authorizes"]).toContain("The owner authorizes every release.")

  // An agent changes the skill: current as soon as it passes MASP's part of the regression check, with no approval.
  const changed = skill("i114-release", "# Releasing\nSee [the steps](references/steps.md).\n\n## Publishing\nThis follows `rule:release/owner-authorizes`. Publish with provenance.", { files: [{ path: "references/steps.md", text: "# Steps\nTag, then publish.\n" }], written: true })
  expect(await one(claude, changed)).toMatchObject({ outcome: "current" })
  expect((await read(codex, "skills/i114-release/publishing")).section!.text).toContain("Publish with provenance.")

  // The owner reverts it. The folder still holds the later text, which changes nothing; a new change goes on from there.
  const first = (await states("i114-release"))[0]!
  expect((await asOwner(base(), `/v1/skills/${await skillID("i114-release")}/revert`, { revision: first.id })).body).toMatchObject({ ok: true, revision: first.id })
  expect((await states("i114-release")).map((r) => r.state)).toEqual(["current", "reverted"])
  expect((await read(codex, "skills/i114-release/publishing")).section!.text).not.toContain("provenance")
  expect(await one(claude, changed)).toMatchObject({ outcome: "unchanged" })
  expect((await read(codex, "skills/i114-release/publishing")).section!.text).not.toContain("provenance")
  expect((await asOwner(base(), `/v1/skills/${await skillID("i114-release")}/revert`, {})).status).toBe(400)
})
