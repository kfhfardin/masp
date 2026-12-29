import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { expect, it } from "vitest"
import { TASK_STEP, type AgentUsage } from "@masp/shared"
import { harnesses, type HostSession, type Rig } from "../harness/index.js"
import { get, startServer, waitFor } from "../helpers/server.js"
import { asOwner } from "../helpers/connectors.js"
import { ruleFile, skillFile } from "../helpers/library.js"

// LLD 17 §8.1 on every host (I124, approved by the owner on 2026-12-25): rules and skills come per task. An agent states
// each new task once, in one sentence, and gets the rules for it, the section declared for it and its skills as cards;
// a context that acts before stating one gets one line that asks for it, once, and again after a compaction.
const write = (root: string, path: string, text: string) => { const file = join(root, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text) }
const DRY = "Run the dry run before every publish."
const RETAG = "Never move a tag once it is published."
const SKILL = skillFile("i124-release", [
  "# Releasing", "How this project is released.", "",
  "## Cutting it", '<!-- masp: when.tasks ["release"] -->', "Cut the release from a clean main, then tag it.", "",
  "## Publishing", "Publish the package with provenance.",
].join("\n"))

type Task = { kind: string; rules: { path: string; text: string }[]; rule_paths: string[]; section?: { path: string; text: string }; whole?: { path: string; text: string }[]; skills: { path: string; line: string; parts: string[] }[] }

for (const h of harnesses) it.skipIf(!h.available())(`I124 [${h.platform}]: a task is stated once and brings its rules and skills; a context that acts first is asked for it once`, async () => {
  const rig: Rig = await h.open()
  const server = await startServer()
  try {
    write(rig.projectA, ".agents/rules/release/dry-run.md", ruleFile("Dry run first", "when:\n  tasks: [release]", DRY))
    write(rig.projectA, ".agents/rules/release/no-retag.md", ruleFile("No re-tagging", "when:\n  tasks: [release]", RETAG))
    write(rig.projectA, ".agents/skills/i124-release/SKILL.md", SKILL)
    await rig.install(server.baseUrl)
    const agentOf = async (s: HostSession) => ((await get(server.baseUrl, "/v1/agents?limit=100")).json.agents as { host_session_id: string; agent_id: string }[]).find((a) => a.host_session_id === s.id)?.agent_id
    const open = async (title: string) => {
      const s = await rig.openSession(title, rig.projectA)
      await waitFor(async () => Boolean(await agentOf(s)), 20_000, "the session registered")
      await rig.prompt(s, "start the work")
      return s
    }
    const counted = async (s: HostSession) => new Map(((await asOwner(server.baseUrl, `/v1/agents/${await agentOf(s)}/usage?period=1h`)).body as AgentUsage).conditions?.map((c) => [c.condition, c.requests]) ?? [])

    // The rules are proposals until the owner confirms them; the skill is current once catalogued.
    const acting = await open("I124 acting first")
    const rules = async () => (await asOwner(server.baseUrl, "/v1/rules")).body.rules as { id: string }[]
    await waitFor(async () => (await rules()).length === 2, 30_000, "both rules catalogued")
    for (const r of await rules()) expect((await asOwner(server.baseUrl, `/v1/rules/${r.id}/confirm`, {})).status).toBe(200)
    await waitFor(async () => ((await asOwner(server.baseUrl, "/v1/skills")).body.skills as { name: string }[]).some((k) => k.name === "i124-release"), 30_000, "the skill catalogued")

    // No task stated: the context's first command gets the one line at the tail, and is not held back. Once.
    expect(await rig.toolAttempt(acting, "command", "git status")).toEqual({ held: false, given: TASK_STEP })
    expect(await rig.toolAttempt(acting, "command", "git status")).toEqual({ held: false, given: "" })
    // A compaction starts a new context: its first command is asked again.
    await rig.compact(acting)
    await rig.prompt(acting, "carry on")
    expect(await rig.toolAttempt(acting, "command", "git status")).toEqual({ held: false, given: TASK_STEP })

    // A context that states its task first: the rules as text, the skill the search is sure of whole (§7.8: the section
    // declared for the task is in it, so not given again), and no line at its first command.
    const stating = await open("I124 stating first")
    const task = await rig.callTool(stating, "masp_tool_find", { task: "cut the release of 0.14", keywords: ["tag", "publish", "npm"] }) as unknown as Task
    expect(task).toMatchObject({ kind: "task", whole: [{ path: "skills/i124-release", text: expect.stringContaining("clean main") }] })
    expect(task.section).toBeUndefined()
    expect(task.rules.map((r) => r.text).sort()).toEqual([DRY, RETAG].sort())
    expect(task.skills.map((c) => c.path)).not.toContain("skills/i124-release")
    expect(await rig.toolAttempt(stating, "command", "git status")).toEqual({ held: false, given: "" })
    // Stated again in the same context: what it holds is named by path, not given again.
    const again = await rig.callTool(stating, "masp_tool_find", { task: "cut the release of 0.14" }) as unknown as Task
    expect(again.rules).toEqual([])
    expect([...again.rule_paths].sort()).toEqual(["rules/release/dry-run", "rules/release/no-retag"])
    expect(again.section).toBeUndefined()
    expect(again.whole).toEqual([])

    // The owner sees how often the line was needed and how often a task was stated, per agent.
    await waitFor(async () => (await counted(acting)).get("task_nudge") === 2, 20_000, "the two lines counted")
    expect((await counted(acting)).get("task_find")).toBeUndefined()
    expect((await counted(stating)).get("task_find")).toBe(2)
    expect((await counted(stating)).get("task_nudge")).toBeUndefined()
  } finally {
    await rig.close()
    await server.stop()
  }
}, 600_000)
