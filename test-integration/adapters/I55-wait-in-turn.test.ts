import { expect, it } from "vitest"
import type { Dispatch } from "@masp/shared"
import { harnesses, consentedTool, type Rig } from "../harness/index.js"
import { startServer, waitFor } from "../helpers/server.js"
import { ok } from "../helpers/subspaces.js"

// LLD 12 §9.4: a read that waits inside one tool call. It returns as soon as a message for the caller arrives, the message is
// claimed `tool.wait` and reaches no hook again, an empty wait ends at its time, the unattended bound is reset by the user's
// next prompt, and a non-member cannot wait. On every host, through its own tool channel.
for (const h of harnesses) it.skipIf(!h.available())(`I55 [${h.platform}]: waiting in turn returns the message at once and claims it once`, async () => {
  const server = await startServer({ env: { MASP_WAIT_BUDGET_READS: "1" } })
  const rig = await h.open()
  const tool: Rig["callTool"] = (session, name, input) => consentedTool(rig, session, name, input)
  try {
    await rig.install(server.baseUrl)
    const a = await rig.openSession("Waiter"), b = await rig.openSession("Speaker"), c = await rig.openSession("Outsider")
    const rows = async () => (await ok<{ agents: { agent_id: string; host_session_id: string }[] }>(server.baseUrl, "/v1/agents?limit=100")).agents
    await waitFor(async () => (await rows()).length >= 3, 20000, "three sessions registered")
    const idOf = async (id: string) => (await rows()).find(r => r.host_session_id === id)!.agent_id
    const aID = await idOf(a.id), bID = await idOf(b.id)
    const room = String((await tool(b, "masp_subspace_open", { purpose: "I55 waiting", members: [aID] })).subspace_id)
    await tool(a, "masp_subspace_accept", { subspace_id: room })
    await rig.prompt(a, "settle")
    await tool(a, "masp_subspace_read", { subspace_id: room })                     // nothing unread from here on

    // A waits; B speaks a moment later; A's one call returns with it.
    const started = Date.now()
    const waiting = rig.callTool(a, "masp_subspace_read", { subspace_id: room, wait_s: 60 })
    await new Promise(r => setTimeout(r, 2000))
    const said = await rig.callTool(b, "masp_subspace_say", { subspace_id: room, text: "I55-arrives" })
    expect((said.delivery as { state: string }[] | undefined)?.[0]?.state).toBe("delivered")   // the receipt knows A is waiting
    const saidAt = Date.now()
    const got = await waiting as unknown as { messages: { text: string }[]; waited_s?: number }
    expect(Date.now() - saidAt).toBeLessThan(2000)
    expect(Date.now() - started).toBeLessThan(10000)
    expect(got.messages.map(m => m.text)).toEqual(["I55-arrives"])
    expect(got.waited_s).toBeGreaterThanOrEqual(1)
    const mine = (await ok<{ dispatches: Dispatch[] }>(server.baseUrl, `/v1/agents/${aID}/dispatches?limit=50`)).dispatches.filter(d => d.kind === "message" && d.subspace_id === room)
    expect(mine.map(d => d.delivered_via)).toEqual(["tool.wait"])
    if (h.activeHookDelivery) expect((await rig.finishTurn(a))?.blocked ?? false).toBe(false)   // no hook delivers it again
    expect(JSON.stringify(await rig.modelInputs(a))).not.toContain("I55-arrives")

    // The bound (one waited read that returned a message, in this test) is reached: the call says so and does not wait.
    const t0 = Date.now()
    expect(await rig.callTool(a, "masp_subspace_read", { subspace_id: room, wait_s: 60 })).toMatchObject({ messages: [], wait_budget_reached: true })
    expect(Date.now() - t0).toBeLessThan(5000)
    // A new prompt from the user resets it; an empty wait then ends at its time with nothing.
    await rig.prompt(a, "keep going")
    const t1 = Date.now()
    const empty = await rig.callTool(a, "masp_subspace_read", { subspace_id: room, wait_s: 30 })
    expect(empty).toMatchObject({ messages: [] })
    expect(empty.wait_budget_reached).toBeUndefined()
    expect(Date.now() - t1).toBeGreaterThanOrEqual(29000)

    // A non-member cannot wait on the room.
    const refused = await rig.callTool(c, "masp_subspace_read", { subspace_id: room, wait_s: 30 })
    expect(JSON.stringify(refused)).toContain("NOT_MEMBER")
    expect(bID).toMatch(/^agt_/)
  } finally { await rig.close(); await server.stop() }
}, 240000)
