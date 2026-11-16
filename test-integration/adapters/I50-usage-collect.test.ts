import { expect, it } from "vitest"
import type { AgentUsage, UsageTotals } from "@masp/shared"
import { harnesses } from "../harness/index.js"
import { startServer, waitFor } from "../helpers/server.js"
import { ok } from "../helpers/subspaces.js"

// LLD 11 §6: every host records each model request's tokens in its own format; the adapter reads them exactly once, under the
// Agent that made the request, a subagent under its own id. The loopback models (Codex, OpenCode) and the transcript records
// (Claude Code) report the same fixed counts per request, so each total is a whole number of requests of them.
const U = { input: 1_200, cacheRead: 30_000, output: 400 }

for (const h of harnesses) it.skipIf(!h.available())(`I50 [${h.platform}]: usage is collected once per request, per Agent and subagent`, async () => {
  const server = await startServer()
  const rig = await h.open()
  try {
    await rig.install(server.baseUrl)
    const thread = await rig.openSession("Usage thread")
    const child = await rig.spawnSubagent(thread, "Usage child")
    const rows = async () => (await ok<{ agents: { agent_id: string; host_session_id: string }[] }>(server.baseUrl, "/v1/agents?limit=100")).agents
    await waitFor(async () => { const r = await rows(); return [thread, child].every(s => r.some(a => a.host_session_id === s.id)) }, 20000, "both registered")
    const idOf = async (id: string) => (await rows()).find(a => a.host_session_id === id)!.agent_id
    const threadID = await idOf(thread.id), childID = await idOf(child.id)
    const usage = (id: string) => ok<AgentUsage>(server.baseUrl, `/v1/agents/${id}/usage?period=all`)

    // What setting up made (Codex: spawning the child is a real turn of the parent against the loopback model), counted first.
    await rig.finishTurn(thread)
    await rig.finishTurn(child)
    const base = { thread: (await usage(threadID)).totals, child: (await usage(childID)).totals }
    await rig.respond(thread, U)
    await rig.finishTurn(thread)
    await rig.respond(child, U)
    await rig.finishTurn(child)
    await waitFor(async () => (await usage(threadID)).totals.requests > base.thread.requests && (await usage(childID)).totals.requests > base.child.requests, 30000, "usage reported for both")

    // The host's own counts, in MASP's classes: what the requests added is uncached input, cache read and output, each a
    // whole number of one request's.
    const exact = (t: UsageTotals, before: UsageTotals) => {
      const n = t.requests - before.requests
      expect(n).toBeGreaterThan(0)
      expect([t.input - before.input, t.cache_read - before.cache_read, t.output - before.output]).toEqual([n * U.input, n * U.cacheRead, n * U.output])
    }
    const a = await usage(threadID), c = await usage(childID)
    exact(a.totals, base.thread); exact(c.totals, base.child)
    expect(a.models.length).toBeGreaterThan(0)
    expect(a.subagents.map(s => s.agent_id)).toEqual([childID])
    expect(a.with_subagents.requests).toBe(a.totals.requests + c.totals.requests)

    // Nothing counts twice: the end-of-turn hooks again, the watcher's pass, and (OpenCode) a plugin reload.
    await rig.finishTurn(thread)
    await rig.finishTurn(child)
    await rig.sweepUsage()
    if (h.platform === "opencode") await rig.install(server.baseUrl)
    await new Promise(r => setTimeout(r, 3000))
    expect((await usage(threadID)).totals).toEqual(a.totals)
    expect((await usage(childID)).totals).toEqual(c.totals)
  } finally { await rig.close(); await server.stop() }
}, 180000)
