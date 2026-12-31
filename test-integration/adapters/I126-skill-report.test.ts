import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { expect, it } from "vitest"
import { REPORT_LINE, REPORT_REMIND, RESUME_LINE, type AgentUsage } from "@masp/shared"
import { harnesses, type HostSession, type Rig } from "../harness/index.js"
import { get, startServer, waitFor } from "../helpers/server.js"
import { asOwner } from "../helpers/connectors.js"
import { attemptOf, skillFile } from "../helpers/library.js"

// LLD 17 §7.8 on every host (I126, approved by the owner on 2026-12-28): every agent reports on each skill it was
// given when its task ends: a skill read by the host's own route counts as given; a turn's end asks once a task when no
// report came, and not after one; a report is kept and says what follows (the user's yes for an update or a new skill);
// a report holding a key is refused.
const write = (root: string, path: string, text: string) => { const file = join(root, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text) }
// What the host's model was given: printed by the hook where the host has one, read from its request otherwise (OpenCode
// shows its whole request as JSON, with the text's quotes and line ends escaped).
const plain = (body: string) => body.startsWith("{") ? body.replaceAll(String.fromCharCode(92) + "\"", "\"").replaceAll(String.fromCharCode(92) + "n", String.fromCharCode(10)) : body
const SKILL = skillFile("i126-release", [
  "# Releasing", "How this project is released.", "",
  "## Cutting it", '<!-- masp: when.commands ["git tag v*"] -->', "Cut the release from a clean main, then tag it.", "",
  "## Publishing", "Publish the package with provenance.",
].join("\n"))
const OTHER = skillFile("i126-docs", "# Docs\nHow the documentation is written.\n\n## Diagrams\nDraw every diagram in Mermaid.")
const RELEASE = "skills/i126-release"

async function setup(rig: Rig, base: string) {
  write(rig.projectA, ".agents/skills/i126-release/SKILL.md", SKILL)
  write(rig.projectA, ".agents/skills/i126-docs/SKILL.md", OTHER)
  await rig.install(base)
  const agentOf = async (s: HostSession) => ((await get(base, "/v1/agents?limit=100")).json.agents as { host_session_id: string; agent_id: string }[]).find((a) => a.host_session_id === s.id)?.agent_id
  const open = async (title: string) => {
    const s = await rig.openSession(title, rig.projectA)
    await waitFor(async () => Boolean(await agentOf(s)), 20_000, "the session registered")
    const block = await rig.prompt(s, "start the work")
    await waitFor(async () => ((await asOwner(base, "/v1/skills")).body.skills as { name: string }[]).filter((k) => k.name.startsWith("i126-")).length === 2, 30_000, "both skills catalogued")
    return { s, agent: (await agentOf(s))!, block }
  }
  const counted = async (agent: string) => new Map(((await asOwner(base, `/v1/agents/${agent}/usage?period=1h`)).body as AgentUsage).conditions?.map((c) => [c.condition, c.requests]) ?? [])
  return { open, counted }
}
type Task = { kind: string; whole?: { path: string; line: string; text: string }[]; skills: { path: string }[]; report?: string }

for (const h of harnesses) it.skipIf(!h.available())(`I126 [${h.platform}]: an agent reports on the skills of its task, is asked once when it has not, and a report with a key is refused`, async () => {
  const rig: Rig = await h.open()
  const server = await startServer()
  try {
    const { open, counted } = await setup(rig, server.baseUrl)
    const { s, agent } = await open("I126 reporting")
    // The skill read by the host's own route, as a model reads a SKILL.md it knows: given, and in this context.
    expect(await rig.toolAttempt(s, "read", join(rig.projectA, ".agents/skills/i126-release/SKILL.md"))).toMatchObject({ held: false })

    // The turn ends with no report: the reminder, once. Claude Code and Codex hold the turn's end back with it; OpenCode
    // queues it as one message.
    const end = await rig.finishTurn(s)
    if (end) {
      expect(end).toEqual({ blocked: true, reason: REPORT_REMIND })
      expect(await rig.finishTurn(s, true)).toEqual({ blocked: false })
    } else {
      await waitFor(async () => (await rig.modelInputs(s)).some((t) => plain(t).includes(REPORT_REMIND)), 30_000, "the reminder queued at the turn's end")
    }
    await rig.prompt(s, "go on")
    await rig.toolStep(s, "command", "git status")
    const again = await rig.finishTurn(s)
    if (again) expect(again).toEqual({ blocked: false })
    else expect((await rig.modelInputs(s)).filter((t) => plain(t).includes(REPORT_REMIND))).toHaveLength(1)

    // A report with a key in it is refused and kept nowhere.
    const keyed = await rig.callTool(s, "masp_tool_find", { report: { skills: [{ skill: "skills/i126-release", read: true, used: "yes", why: "Followed with ghp_abcdefghijklmnopqrstuvwxyz0123", update: "not_needed" }] } })
    expect(keyed).toMatchObject({ error: "SECRET_IN_REPORT" })

    // The report: kept, and what follows from it.
    const kept = await rig.callTool(s, "masp_tool_find", { report: { skills: [{ skill: "skills/i126-release/publishing", read: true, used: "part", why: "It does not say which registry to publish to.", update: "needed", evidence: "npm publish --dry-run printed the default registry" }], new_skill: "Releasing to a private registry" } })
    expect(kept).toMatchObject({ kind: "report", recorded: expect.stringMatching(/^srp_/), skills: ["skills/i126-release"] })
    expect((kept as { next: string[] }).next).toEqual([expect.stringContaining("skills/i126-release: propose the change to your user"), expect.stringContaining("A new skill: propose it to your user")])

    // A task stated and reported on: its turn's end asks nothing.
    await rig.callTool(s, "masp_tool_find", { task: "cut the release of 0.14", keywords: ["tag", "release", "publish"] })
    await rig.callTool(s, "masp_tool_find", { report: { skills: [{ skill: "skills/i126-release", read: true, used: "yes", why: "Followed every step.", update: "not_needed" }] } })
    await rig.toolStep(s, "command", "git status")
    const done = await rig.finishTurn(s)
    if (done) expect(done).toEqual({ blocked: false })
    else expect((await rig.modelInputs(s)).filter((t) => plain(t).includes(REPORT_REMIND))).toHaveLength(1)

    await waitFor(async () => (await counted(agent)).get("skill_report") === 2, 20_000, "the reports counted")
    expect((await counted(agent)).get("skill_remind")).toBe(1)
  } finally {
    await rig.close()
    await server.stop()
  }
}, 600_000)
