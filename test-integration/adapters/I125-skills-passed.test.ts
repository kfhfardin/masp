import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { expect, it } from "vitest"
import { REPORT_LINE, REPORT_REMIND, RESUME_LINE, type AgentUsage } from "@masp/shared"
import { harnesses, type HostSession, type Rig } from "../harness/index.js"
import { get, startServer, waitFor } from "../helpers/server.js"
import { asOwner } from "../helpers/connectors.js"
import { attemptOf, skillFile } from "../helpers/library.js"

// LLD 17 §7.8 on every host (I125, approved by the owner on 2026-12-28): a task's answer serves whole the skill the
// search is sure of and the rest as cards, ending with the line that asks for a report; an action a skill applies to
// serves it whole once a context; after a compaction the task's skills come back as cards in the new context's block,
// and nothing is ever added to a context except at its tail.
const write = (root: string, path: string, text: string) => { const file = join(root, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text) }
// What the host's model was given: printed by the hook where the host has one, read from its request otherwise (OpenCode
// shows its whole request as JSON, with the text's quotes and line ends escaped).
const plain = (body: string) => body.startsWith("{") ? body.replaceAll(String.fromCharCode(92) + "\"", "\"").replaceAll(String.fromCharCode(92) + "n", String.fromCharCode(10)) : body
const SKILL = skillFile("i125-release", [
  "# Releasing", "How this project is released.", "",
  "## Cutting it", '<!-- masp: when.commands ["git tag v*"] -->', "Cut the release from a clean main, then tag it.", "",
  "## Publishing", "Publish the package with provenance.",
].join("\n"))
const OTHER = skillFile("i125-docs", "# Docs\nHow the documentation is written.\n\n## Diagrams\nDraw every diagram in Mermaid.")
const RELEASE = "skills/i125-release"

async function setup(rig: Rig, base: string) {
  write(rig.projectA, ".agents/skills/i125-release/SKILL.md", SKILL)
  write(rig.projectA, ".agents/skills/i125-docs/SKILL.md", OTHER)
  await rig.install(base)
  const agentOf = async (s: HostSession) => ((await get(base, "/v1/agents?limit=100")).json.agents as { host_session_id: string; agent_id: string }[]).find((a) => a.host_session_id === s.id)?.agent_id
  const open = async (title: string) => {
    const s = await rig.openSession(title, rig.projectA)
    await waitFor(async () => Boolean(await agentOf(s)), 20_000, "the session registered")
    const block = await rig.prompt(s, "start the work")
    await waitFor(async () => ((await asOwner(base, "/v1/skills")).body.skills as { name: string }[]).filter((k) => k.name.startsWith("i125-")).length === 2, 30_000, "both skills catalogued")
    return { s, agent: (await agentOf(s))!, block }
  }
  const counted = async (agent: string) => new Map(((await asOwner(base, `/v1/agents/${agent}/usage?period=1h`)).body as AgentUsage).conditions?.map((c) => [c.condition, c.requests]) ?? [])
  return { open, counted }
}
type Task = { kind: string; whole?: { path: string; line: string; text: string }[]; skills: { path: string }[]; report?: string }

for (const h of harnesses) it.skipIf(!h.available())(`I125 [${h.platform}]: skills are passed whole by confidence, once a context, and come back as cards after a compaction`, async () => {
  const rig: Rig = await h.open()
  const server = await startServer()
  const attempt = attemptOf(rig)
  try {
    const { open, counted } = await setup(rig, server.baseUrl)
    const { s, agent, block } = await open("I125 stating")
    // The context's first block holds no cards: nothing was given yet.
    expect(plain(block ?? (await rig.modelContext(s, agent)) ?? "")).not.toContain(RESUME_LINE)

    const task = await rig.callTool(s, "masp_tool_find", { task: "cut the release of 0.14", keywords: ["tag", "release", "publish"] }) as unknown as Task
    expect(task.whole).toEqual([{ path: RELEASE, line: "About i125-release.", text: expect.stringContaining("Publish the package with provenance.") }])
    expect(task.whole![0]!.text).toContain("Cut the release from a clean main")
    expect(task.skills.map((c) => c.path)).not.toContain(RELEASE)
    expect(task.report).toBe(REPORT_LINE)
    // The context holds the skill whole: an action it applies to gets nothing more.
    expect(await attempt(s, "command", "git tag v0.14.0")).toEqual({ held: false, given: "" })

    // A context that acts first is served the skill whole at the action, once, at the tail of that call.
    const other = await open("I125 acting")
    const first = await attempt(other.s, "command", "git tag v0.14.0")
    expect(first.held).toBe(false)
    expect(first.given).toContain(`[MASP skill] ${RELEASE} applies to this action, whole:`)
    expect(first.given).toContain("Publish the package with provenance.")
    expect(first.given).toContain(REPORT_LINE)
    expect(await attempt(other.s, "command", "git tag v0.14.1")).toEqual({ held: false, given: "" })

    // A compaction starts a new context: its block carries the task's skills as cards with where to read them, not their text.
    const compacted = await rig.compact(s)
    const after = plain((h.activeHookDelivery ? compacted : await rig.prompt(s, "after the compaction")) ?? (await rig.modelContext(s, agent)) ?? "")
    expect(after).toContain(RESUME_LINE)
    expect(after).toContain(`- ${RELEASE}: About i125-release. Read: masp_tool_find {path: "${RELEASE}"}`)
    expect(after).not.toContain("Publish the package with provenance.")
    // In the new context the skill is not held: the action serves it whole again.
    expect((await attempt(s, "command", "git tag v0.14.2")).given).toContain(`${RELEASE} applies to this action, whole:`)

    await waitFor(async () => (await counted(agent)).get("skill_resume") === 1, 20_000, "the cards counted")
    expect((await counted(agent)).get("skill_whole")).toBe(2)
    expect((await counted(other.agent)).get("skill_whole")).toBe(1)
  } finally {
    await rig.close()
    await server.stop()
  }
}, 600_000)
