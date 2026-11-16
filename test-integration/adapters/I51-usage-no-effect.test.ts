import { expect, it } from "vitest"
import type { AgentUsage, Dispatch } from "@masp/shared"
import { harnesses } from "../harness/index.js"
import { startServer, waitFor } from "../helpers/server.js"
import { ok } from "../helpers/subspaces.js"

// The owner's condition for LLD 11 (Q1, Q7): reading token usage must never break a prompt cache, add input or output, or
// start a turn. With usage being reported after every turn, the watcher's pass running and the owner's metrics polled
// throughout, on every host: the context block is still given once and never again; the end-of-turn hook prints nothing for
// metering; the Agent's stored context mark is untouched; no dispatch is created. OpenCode, where the whole model request is
// observable, also proves each request is a byte-for-byte prefix of the next, the tool list is unchanged, and exactly one
// model request is made per prompt.
const U = { input: 900, cacheRead: 20_000, output: 300 }

for (const h of harnesses) it.skipIf(!h.available())(`I51 [${h.platform}]: metering adds nothing to the conversation`, async () => {
  const server = await startServer()
  const rig = await h.open()
  try {
    await rig.install(server.baseUrl)
    const s = await rig.openSession("Metered session")
    const rows = async () => (await ok<{ agents: { agent_id: string; host_session_id: string }[] }>(server.baseUrl, "/v1/agents?limit=100")).agents
    await waitFor(async () => (await rows()).some(a => a.host_session_id === s.id), 15000, "registered")
    const id = (await rows()).find(a => a.host_session_id === s.id)!.agent_id

    type Request = { messages: { role: string; content: unknown }[]; tools?: unknown }
    const j = (v: unknown) => JSON.stringify(v)
    const parse = (out: string | undefined): Request | undefined => {
      try { const parsed = JSON.parse(out ?? "") as Request; return Array.isArray(parsed.messages) ? parsed : undefined } catch { return undefined }
    }
    const request = async (text: string): Promise<Request | undefined> => {
      const r = parse((await rig.prompt(s, text)) ?? await rig.modelContext(s, id))
      if (r || h.platform !== "opencode") return r
      // OpenCode's model request is captured by the loopback model; a slow runner may not have it yet.
      let late: Request | undefined
      await waitFor(async () => Boolean(late = parse(await rig.modelContext(s, id))), 15_000, "the captured model request")
      return late
    }
    const blocks = (r: Request) => (j(r.messages).match(/\[MASP\] You are/g) ?? []).length
    const system = (r: Request) => j(r.messages.filter(m => m.role === "system"))
    const tail = (r: Request) => r.messages.filter(m => m.role !== "system")
    const isPrefix = (x: Request, y: Request) => system(x) === system(y) && j(tail(y).slice(0, tail(x).length)) === j(tail(x))

    const r1 = await request("first turn")
    const calls = await rig.modelRequestCount(id)
    const mark = rig.contextMark(s)
    if (!r1) expect(mark).toEqual({ given: true })

    // Metering at work: three answered requests, each turn ended, the watcher's pass and the owner's metrics in between.
    for (let i = 0; i < 3; i++) {
      await rig.respond(s, U)
      const stop = await rig.finishTurn(s)
      expect(stop?.blocked ?? false).toBe(false)                  // nothing continues a turn because of usage
      expect(stop?.reason).toBeUndefined()
      await rig.sweepUsage()
      await ok(server.baseUrl, "/v1/usage/metrics?period=1h")
      await ok(server.baseUrl, `/v1/agents/${id}/usage`)
    }
    await waitFor(async () => (await ok<AgentUsage>(server.baseUrl, `/v1/agents/${id}/usage?period=all`)).totals.output >= 3 * U.output, 30000, "usage reported")

    expect(rig.contextMark(s)).toEqual(mark)                       // metering never wrote the Agent's record
    expect((await ok<{ dispatches: Dispatch[] }>(server.baseUrl, `/v1/dispatches?agent_id=${id}`)).dispatches).toEqual([])
    if (r1) {
      // OpenCode: the next request still extends the first byte for byte, with the same tools and one block.
      const r2 = await request("second turn")
      expect(r2).toBeDefined()
      expect(system(r2!)).not.toContain("[MASP] You are")
      expect(blocks(r2!)).toBe(1)
      expect(isPrefix(r1, r2!)).toBe(true)
      expect(j(r2!.tools)).toBe(j(r1.tools))
      expect(await rig.modelRequestCount(id)).toBe(calls! + 4)   // one model request per prompt: three answered, one more turn; none for usage
    } else {
      // Claude Code and Codex: the block is not given again, and the hook printed nothing for usage.
      expect(await rig.prompt(s, "second turn")).toBeUndefined()
    }
  } finally { await rig.close(); await server.stop() }
}, 180000)
