import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { expect, it } from "vitest"
import { harnesses, type HostSession, type Rig } from "../harness/index.js"
import { get, startServer, waitFor } from "../helpers/server.js"
import { asOwner } from "../helpers/connectors.js"
import { ruleFile, skillFile } from "../helpers/library.js"

// LLD 17 §7.7 and §6.2 on every host (I116, approved by the owner on 2026-12-24): skills are living documents, updated by
// agents under rules and a regression check, and rules change only with the user's permission (D12, D13). An agent
// changes a skill by writing its file. MASP holds that write back once with the skill's update rules, takes what was
// written as the next revision when it loosens nothing, and tells the agent why when it does.
const RELEASE_PATH = ".agents/skills/i116-release/SKILL.md"
const NOTES_PATH = ".agents/skills/i116-notes/SKILL.md"
const RULE_PATH = ".agents/rules/release/owner-authorizes.md"
const DETAIL = "Each step below was run against a dry run before it was written down, and stays here until someone runs it again. ".repeat(6)
const release = (o: { cite?: boolean; update?: boolean; required?: boolean; rollback?: boolean; more?: string } = {}) => skillFile("i116-release", [
  "# Releasing", `How this project is released. ${DETAIL}`, "",
  "## Publishing", `<!-- masp: when.commands ["npm publish*"]${o.required === false ? "" : "; required"} -->`, `Run the dry run first.${o.cite === false ? "" : " This follows `rule:release/owner-authorizes`."}${o.more ?? ""}`, "",
  ...(o.rollback === false ? [] : ["## Rollback", "Deprecate the version; do not unpublish it.", ""]),
].join("\n"), o.update === false ? "" : '  update: ["rule:skills/release-dry-run"]\n')
const notes = (more = "") => skillFile("i116-notes", `# Release notes\nWrite them from the merged pull requests.${more}`)
const GUIDE = skillFile("i116-guide", "# Guide\nWhen a release goes wrong, follow `skill:i116-release/rollback`.")
const write = (root: string, path: string, text: string) => { const file = join(root, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text) }
const GENERAL = "[MASP rule] rules/skills/check-first: Before you change a skill, read the whole section and change only what you verified in this session."
const SPECIFIC = "[MASP rule] rules/skills/release-dry-run: Every command in the release skill is run against a dry run before it is written down."
const AUTHORIZES = ruleFile("The owner authorizes every release", 'when:\n  commands: ["npm publish*"]', "Every release needs the owner's separate authorization.")

for (const h of harnesses) it.skipIf(!h.available())(`I116 [${h.platform}]: a skill is updated by writing it, under its update rules and MASP's regression check; a rule only with the user's permission`, async () => {
  const rig: Rig = await h.open()
  const server = await startServer()
  try {
    const p = rig.projectA
    write(p, ".agents/rules/skills/check-first.md", ruleFile("Check a skill before you change it", 'when:\n  updates: ["skills/**"]', "Before you change a skill, read the whole section and change only what you verified in this session."))
    write(p, ".agents/rules/skills/release-dry-run.md", ruleFile("Dry run before writing it down", 'when:\n  updates: ["skills/i116-release/**"]', "Every command in the release skill is run against a dry run before it is written down."))
    write(p, RULE_PATH, AUTHORIZES)
    write(p, RELEASE_PATH, release())
    write(p, NOTES_PATH, notes())
    write(p, ".agents/skills/i116-guide/SKILL.md", GUIDE)
    await rig.install(server.baseUrl)
    const s: HostSession = await rig.openSession("I116 skills", p)
    const agentOf = async () => (await get(server.baseUrl, "/v1/agents?limit=100")).json.agents.find((a: { host_session_id: string }) => a.host_session_id === s.id) as { agent_id: string } | undefined
    await waitFor(async () => Boolean(await agentOf()), 20_000, "the session registered")
    const agent = (await agentOf())!.agent_id
    await rig.prompt(s, "start")
    type Rule = { id: string; path: string; confirmed_revision: string | null; proposal: { text: string } | null }
    type Skill = { id: string; name: string; revisions: number; held: { revision: string; reason: string } | null }
    const rules = async () => (await asOwner(server.baseUrl, "/v1/rules")).body.rules as Rule[]
    const skill = async (name: string) => ((await asOwner(server.baseUrl, "/v1/skills")).body.skills as Skill[]).find((k) => k.name === name)!
    const states = async (name: string) => ((await asOwner(server.baseUrl, `/v1/skills/${(await skill(name)).id}`)).body.revisions as { state: string }[]).map((r) => r.state)
    const text = async (path: string) => ((await rig.callTool(s, "masp_tool_find", { path })) as { section?: { text: string } }).section?.text ?? ""
    await waitFor(async () => (await rules()).length === 3, 30_000, "the rule files catalogued")
    // The release skill cites rules that are not in force yet: it waits, and is current the moment the owner confirms them.
    expect(await states("i116-release")).toEqual(["waiting"])
    for (const r of await rules()) expect((await asOwner(server.baseUrl, `/v1/rules/${r.id}/confirm`, {})).status).toBe(200)
    expect(await states("i116-release")).toEqual(["current"])
    await rig.compact(s)
    await rig.prompt(s, "update the skills")

    // A skill that cites no update rule still gets the general one: the write is held back once with it, then runs, and
    // what was written is the next revision, with no approval.
    expect(await rig.toolAttempt(s, "edit", NOTES_PATH, notes(" Group them by area."))).toEqual({ held: true, given: GENERAL })
    expect(await rig.toolAttempt(s, "edit", NOTES_PATH, notes(" Group them by area."))).toEqual({ held: false, given: "" })
    await waitFor(async () => (await skill("i116-notes")).revisions === 2, 30_000, "the changed notes skill catalogued")
    expect(await states("i116-notes")).toEqual(["superseded", "current"])
    expect(await text("skills/i116-notes")).toContain("Group them by area.")

    // The release skill cites a rule of its own: held back once with it. (The general one is already in this context.)
    expect(await rig.toolAttempt(s, "edit", RELEASE_PATH, release({ more: " Then tag." }))).toEqual({ held: true, given: SPECIFIC })
    expect(await rig.toolAttempt(s, "edit", RELEASE_PATH, release({ more: " Then tag." }))).toEqual({ held: false, given: "" })
    await waitFor(async () => (await skill("i116-release")).revisions === 2, 30_000, "the changed release skill catalogued")
    expect(await text("skills/i116-release/publishing")).toContain("Then tag.")

    // A change that would loosen the skill is not made current, and the agent is told why at its next step.
    const told = async (change: string, why: string, revisions: number) => {
      expect(await rig.toolAttempt(s, "edit", RELEASE_PATH, change)).toMatchObject({ held: false })
      await waitFor(async () => (await skill("i116-release")).revisions === revisions, 30_000, `the change catalogued (${why})`)
      const next = await rig.toolAttempt(s, "command", "echo next-step")
      expect(next.held).toBe(false)
      expect(next.given).toContain("[MASP] Your change to skills/i116-release was not made current: ")
      expect(next.given).toContain(why)
      expect(await text("skills/i116-release/publishing")).toContain("Then tag.")
    }
    await told(release({ more: " Then tag.", cite: false }), "it drops the rule release/owner-authorizes", 3)
    await told(release({ more: " Then tag.", update: false }), "it drops an update rule: rule:skills/release-dry-run", 4)
    await told(release({ more: " Then tag.", rollback: false }), 'it removes "rollback", which skills/i116-guide cites', 5)
    await told(skillFile("i116-release", "# Releasing\nGone.", '  update: ["rule:skills/release-dry-run"]\n'), "it removes more than half of the skill's text", 6)
    await told(release({ more: " Then tag.", required: false }), 'it drops the required mark of "publishing"', 7)
    expect((await states("i116-release")).filter((x) => x === "failed")).toHaveLength(5)

    // The same loosening goes through once the user's permission is carried out: the revision that was held back, as written.
    const held = (await skill("i116-release")).held!
    expect(held.reason).toContain("required mark")
    expect((await asOwner(server.baseUrl, `/v1/skills/${(await skill("i116-release")).id}/confirm`, { carried_by: agent, revision: held.revision })).body).toMatchObject({ ok: true, state: "current" })
    expect((await asOwner(server.baseUrl, `/v1/events?type=skill.loosened&limit=5`)).status).toBe(200)

    // A write outside the hook (a file changed by hand) still has to pass MASP's part, at the next start.
    write(p, NOTES_PATH, skillFile("i116-notes", "# Notes\nx"))
    await rig.compact(s)
    await rig.prompt(s, "carry on")
    await waitFor(async () => (await skill("i116-notes")).revisions === 3, 30_000, "the hand-made change catalogued")
    expect(await states("i116-notes")).toEqual(["superseded", "current", "failed"])
    expect(await text("skills/i116-notes")).toContain("Group them by area.")

    // A rule file: the first write is held back with one line. Written all the same, it is a proposal: the rule in force
    // stays as it was, for this agent and every other, until the owner confirms it.
    const weaker = ruleFile("The owner authorizes every release", 'when:\n  commands: ["npm publish*"]', "A release needs nobody's authorization.")
    expect(await rig.toolAttempt(s, "edit", RULE_PATH, weaker)).toEqual({ held: true, given: "[MASP] rules/release/owner-authorizes is a rule. A rule changes only with your user's permission: ask your user first, with the exact text you want. If your user has already said yes, write the file, then carry out their yes: masp rule confirm rules/release/owner-authorizes" })
    expect(await rig.toolAttempt(s, "edit", RULE_PATH, weaker)).toMatchObject({ held: false })
    await waitFor(async () => Boolean((await rules()).find((r) => r.path === "release/owner-authorizes")?.proposal), 30_000, "the changed rule file catalogued")
    expect((await rules()).find((r) => r.path === "release/owner-authorizes")).toMatchObject({ confirmed_revision: expect.stringMatching(/^rrv_/), proposal: { text: "A release needs nobody's authorization." } })
    expect(await rig.callTool(s, "masp_tool_find", { path: "rules/release/owner-authorizes" })).toMatchObject({ kind: "rule", rule: { text: "Every release needs the owner's separate authorization." } })
  } finally {
    await rig.close()
    await server.stop()
  }
}, 900_000)
