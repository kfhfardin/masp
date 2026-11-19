import { expect, it } from "vitest"
import type { AgentIdle } from "@masp/shared"
import { CHECKPOINT_TEXT, KEEP_INSTRUCTIONS, coldResumeLine } from "@masp/adapter-core"
import { harnesses } from "../harness/index.js"
import { startServer, waitFor } from "../helpers/server.js"
import { ok } from "../helpers/subspaces.js"
import { idleEnv, sleep } from "../helpers/idle.js"

// LLD 13 §7: Claude Code and Codex reach the warm-window outcomes with their own mechanisms; MASP cannot start a turn in them
// and does not. With the timers that give an OpenCode session a keep-alive and a close-out within 25 s, a large session here
// goes idle and nothing happens: no turn, no idle action in the ledger. Where the host has the mechanism (Claude Code), the
// built hook answers PreCompact with the keep-instructions and nothing else, and a resume the host reports as cold at or
// above the Agent's floor shows the user one line and gives the model nothing. On both hosts, a turn ending close to the host's
// own compaction is continued once with the checkpoint, the Agent's saves are checked, and the next turn's end continues nothing
// (§7.2; no host setting is changed, owner decision 2026-11-18). Codex has no summary instructions (S2); OpenCode is I62–I64.
const U = { input: 2_000, cacheRead: 60_000, output: 50 }

// OpenCode: the `Stop` checkpoint is not its mechanism (the close-out is, I63). With both of MASP's own turns switched off, a
// turn that ends past any window gets no continuation and no idle action of any kind: the checkpoint never runs here.
for (const h of harnesses.filter(x => x.platform === "opencode")) it.skipIf(!h.available())(`I65 [${h.platform}]: no Stop checkpoint; with keep-alive and close-out off, nothing of MASP's runs`, async () => {
  const server = await startServer({ env: idleEnv({ MASP_KEEPALIVE: "off", MASP_CLOSEOUT: "off" }) })
  const rig = await h.open()
  try {
    await rig.install(server.baseUrl)
    const s = await rig.openSession("I65 idle thread")
    const rows = async () => (await ok<{ agents: { agent_id: string; host_session_id: string }[] }>(server.baseUrl, "/v1/agents?limit=100")).agents
    await waitFor(async () => (await rows()).some(a => a.host_session_id === s.id), 20_000, "registered")
    const id = (await rows()).find(a => a.host_session_id === s.id)!.agent_id
    await rig.prompt(s, "I65 work")
    await rig.respond(s, { input: 2_000, cacheRead: 4_000_000, output: 50 })
    expect((await rig.finishTurn(s))?.blocked ?? false).toBe(false)
    await waitFor(async () => (await ok<AgentIdle>(server.baseUrl, `/v1/agents/${id}/idle`)).context >= 20_000, 30_000, "the large context reported")
    await sleep(15_000)                                                         // past the warm deadline of these timers
    const events = (await ok<{ events: { type: string }[] }>(server.baseUrl, `/v1/events?limit=1000&subject_id=${id}`)).events
    expect(events.filter(e => e.type === "agent.checkpointed" || e.type === "agent.kept_warm" || e.type === "agent.closed_out")).toEqual([])
    expect((await ok<AgentIdle>(server.baseUrl, `/v1/agents/${id}/idle`)).added).toBe(0)
  } finally {
    await rig.close()
    await server.stop()
  }
}, 120_000)

for (const h of harnesses.filter(x => x.platform !== "opencode")) it.skipIf(!h.available())(`I65 [${h.platform}]: no MASP-started turn; the host's own compaction and resume carry the outcome`, async () => {
  const server = await startServer({ env: idleEnv() })
  const rig = await h.open()
  try {
    await rig.install(server.baseUrl)
    const s = await rig.openSession("I65 idle thread")
    const rows = async () => (await ok<{ agents: { agent_id: string; host_session_id: string }[] }>(server.baseUrl, "/v1/agents?limit=100")).agents
    await waitFor(async () => (await rows()).some(a => a.host_session_id === s.id), 20_000, "registered")
    const id = (await rows()).find(a => a.host_session_id === s.id)!.agent_id
    const idle = () => ok<AgentIdle>(server.baseUrl, `/v1/agents/${id}/idle`)

    await rig.prompt(s, "I65 work")
    await rig.respond(s, U)
    expect((await rig.finishTurn(s))?.blocked ?? false).toBe(false)
    await rig.sweepUsage()
    await waitFor(async () => (await idle()).context >= 20_000, 30_000, "the large context reported")

    // Past the warm deadline and the window: nothing of MASP's ran.
    await sleep(27_000)
    const events = (await ok<{ events: { type: string; subject_id: string }[] }>(server.baseUrl, `/v1/events?limit=1000&subject_id=${id}`)).events
    expect(events.filter(e => e.type === "agent.kept_warm" || e.type === "agent.closed_out")).toEqual([])
    expect((await idle()).added).toBe(0)

    // §7.2: a turn ends with the context past 85% of any window the host states or MainSpace knows: one continuation to save.
    const near = { input: 2_000, cacheRead: 4_000_000, output: 50 }
    await rig.respond(s, near)
    expect(await rig.finishTurn(s)).toEqual({ blocked: true, reason: CHECKPOINT_TEXT })
    for (const name of ["task", "state", "next"]) await rig.callTool(s, "masp_field_set", { subspace_id: "self", name, type: "text", value: "I65 " + name })
    expect((await rig.finishTurn(s, true))?.blocked ?? false).toBe(false)
    const checkpoints = async () => (await ok<{ events: { type: string; payload: { outcome?: string } }[] }>(server.baseUrl, `/v1/events?limit=1000&subject_id=${id}`)).events.filter(e => e.type === "agent.checkpointed")
    await waitFor(async () => (await checkpoints()).length === 1, 10_000, "the checkpoint recorded")
    expect((await checkpoints())[0]!.payload.outcome).toBe("done")
    // At most one per compaction: the next turn ending as close continues nothing.
    await rig.respond(s, near)
    expect((await rig.finishTurn(s))?.blocked ?? false).toBe(false)
    expect(await checkpoints()).toHaveLength(1)

    if (h.platform === "claude-code") {
      // PreCompact: exactly the keep-instructions on stdout, no JSON, nothing for the model.
      expect((await rig.preCompact!(s)).trim()).toBe(KEEP_INSTRUCTIONS)
      const floor = (await idle()).floor
      const cold = await rig.resume!(s, floor + 10_000, true)
      expect(cold.systemMessage).toBe(coldResumeLine(floor + 10_000))
      expect(cold.context ?? "").not.toContain("prompt cache has expired")
      expect((await rig.resume!(s, floor + 10_000, false)).systemMessage).toBeUndefined()
      expect((await rig.resume!(s, Math.max(0, floor - 10_000), true)).systemMessage).toBeUndefined()
    }
  } finally {
    await rig.close()
    await server.stop()
  }
}, 180_000)
