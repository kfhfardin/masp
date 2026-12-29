import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { expect, it } from "vitest"
import { REPORT_LINE, REPORT_REMIND, RESUME_LINE, type AgentUsage } from "@masp/shared"
import { harnesses, type HostSession, type Rig } from "../harness/index.js"
import { get, startServer, waitFor } from "../helpers/server.js"
import { asOwner } from "../helpers/connectors.js"
import { attemptOf, skillFile } from "../helpers/library.js"

// LLD 17 §7.8 on every host (I127, approved by the owner on 2026-12-28): MASP keeps every report as the audit:
// each with its agent, host and time and a ledger event; the owner reads it per skill (the route the panel and
// `masp skill audit` use), an agent reads the last reports on a skill by its path, and the revision an agent writes after
// reporting that a skill needs an update is linked to that report.
const write = (root: string, path: string, text: string) => { const file = join(root, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text) }
// What the host's model was given: printed by the hook where the host has one, read from its request otherwise (OpenCode
// shows its whole request as JSON, with the text's quotes and line ends escaped).
const plain = (body: string) => body.startsWith("{") ? body.replaceAll(String.fromCharCode(92) + "\"", "\"").replaceAll(String.fromCharCode(92) + "n", String.fromCharCode(10)) : body
const SKILL = skillFile("i127-release", [
  "# Releasing", "How this project is released.", "",
  "## Cutting it", '<!-- masp: when.commands ["git tag v*"] -->', "Cut the release from a clean main, then tag it.", "",
  "## Publishing", "Publish the package with provenance.",
].join("\n"))
const OTHER = skillFile("i127-docs", "# Docs\nHow the documentation is written.\n\n## Diagrams\nDraw every diagram in Mermaid.")
const RELEASE = "skills/i127-release"

async function setup(rig: Rig, base: string) {
  write(rig.projectA, ".agents/skills/i127-release/SKILL.md", SKILL)
  write(rig.projectA, ".agents/skills/i127-docs/SKILL.md", OTHER)
  await rig.install(base)
  const agentOf = async (s: HostSession) => ((await get(base, "/v1/agents?limit=100")).json.agents as { host_session_id: string; agent_id: string }[]).find((a) => a.host_session_id === s.id)?.agent_id
  const open = async (title: string) => {
    const s = await rig.openSession(title, rig.projectA)
    await waitFor(async () => Boolean(await agentOf(s)), 20_000, "the session registered")
    const block = await rig.prompt(s, "start the work")
    await waitFor(async () => ((await asOwner(base, "/v1/skills")).body.skills as { name: string }[]).filter((k) => k.name.startsWith("i127-")).length === 2, 30_000, "both skills catalogued")
    return { s, agent: (await agentOf(s))!, block }
  }
  const counted = async (agent: string) => new Map(((await asOwner(base, `/v1/agents/${agent}/usage?period=1h`)).body as AgentUsage).conditions?.map((c) => [c.condition, c.requests]) ?? [])
  return { open, counted }
}
type Task = { kind: string; whole?: { path: string; line: string; text: string }[]; skills: { path: string }[]; report?: string }

for (const h of harnesses) it.skipIf(!h.available())(`I127 [${h.platform}]: every report is kept for the audit, read by the owner and by agents, and the update it asked for is linked to it`, async () => {
  const rig: Rig = await h.open()
  const server = await startServer()
  const attempt = attemptOf(rig)
  try {
    const { open } = await setup(rig, server.baseUrl)
    const { s, agent } = await open("I127 auditing")
    await rig.callTool(s, "masp_tool_find", { task: "cut the release of 0.14", keywords: ["tag", "release", "publish"] })
    const kept = await rig.callTool(s, "masp_tool_find", { report: { skills: [{ skill: RELEASE, read: true, used: "part", why: "It does not say which registry to publish to.", update: "needed", evidence: "npm publish --dry-run printed the default registry" }] } }) as { recorded: string }

    // The ledger has the report's event, in the same write.
    const events = (await get(server.baseUrl, "/v1/events?type=skill.reported&limit=10")).json.events as { actor: string; payload: { report: string; skills: string[] } }[]
    expect(events).toEqual([expect.objectContaining({ actor: agent, payload: expect.objectContaining({ report: kept.recorded, skills: [RELEASE] }) })])

    // The owner's audit, per skill and report by report, with the agent's host.
    type Audit = { skills: { skill_path: string; reports: number; part: number; update_needed: number; updated: number }[]; reports: { agent: string; platform: string; skill: string; used: string; why: string; update: string; evidence?: string; revision?: string }[] }
    const audit = async () => (await asOwner(server.baseUrl, `/v1/skills/audit?skill=${RELEASE}`)).body as Audit
    expect((await audit()).skills).toEqual([expect.objectContaining({ skill_path: RELEASE, reports: 1, part: 1, update_needed: 1, updated: 0 })])
    expect((await audit()).reports).toEqual([expect.objectContaining({ platform: h.platform, skill: RELEASE, used: "part", update: "needed", evidence: "npm publish --dry-run printed the default registry" })])
    // Another agent reads what the last ones found, by the skill's path.
    const next = await open("I127 next agent")
    expect(await rig.callTool(next.s, "masp_tool_find", { path: `${RELEASE}/audit` })).toMatchObject({ kind: "audit", skill: RELEASE, reports: [{ used: "part", why: "It does not say which registry to publish to." }] })

    // The user said yes: the agent writes the update, and the revision it makes answers its report.
    const updated = SKILL.replace("Publish the package with provenance.", "Publish the package with provenance, to the registry named in .npmrc.")
    expect(await attempt(s, "edit", ".agents/skills/i127-release/SKILL.md", updated)).toMatchObject({ held: false })
    await waitFor(async () => Boolean((await audit()).reports[0]?.revision), 60_000, "the revision linked to the report")
    expect((await audit()).reports[0]!.revision).toMatch(/^srv_/)
    expect((await audit()).skills[0]).toMatchObject({ updated: 1 })
  } finally {
    await rig.close()
    await server.stop()
  }
}, 600_000)
