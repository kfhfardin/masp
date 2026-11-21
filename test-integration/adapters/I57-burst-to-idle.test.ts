import { expect, it } from "vitest"
import type { Dispatch } from "@masp/shared"
import { harnesses, consentedTool, type Rig } from "../harness/index.js"
import { startServer, waitFor } from "../helpers/server.js"
import { ok } from "../helpers/subspaces.js"
import { reportUsage, usageSample } from "../helpers/usage.js"

// LLD 12 §9.2 and §9.3: three room messages within five seconds to an idle session. OpenCode starts one turn carrying all three
// when the recipient's cache is warm and none when it is cold with a large context; Claude Code and Codex start none and
// deliver all three with the recipient's next prompt.
for (const h of harnesses) it.skipIf(!h.available())(`I57 [${h.platform}]: a burst to an idle session is one turn when warm and none when cold and large`, async () => {
  const server = await startServer({ env: { MASP_CACHE_TTL_DEFAULT_S: "60" } })   // warm for 30 s after a request
  const rig = await h.open()
  const tool: Rig["callTool"] = (session, name, input) => consentedTool(rig, session, name, input)
  try {
    await rig.install(server.baseUrl)
    const a = await rig.openSession("Burst sender"), warm = await rig.openSession("Warm recipient"), cold = await rig.openSession("Cold recipient")
    const rows = async () => (await ok<{ agents: { agent_id: string; host_session_id: string }[] }>(server.baseUrl, "/v1/agents?limit=100")).agents
    await waitFor(async () => (await rows()).length >= 3, 20000, "three sessions registered")
    const idOf = async (id: string) => (await rows()).find(r => r.host_session_id === id)!.agent_id
    const warmID = await idOf(warm.id), coldID = await idOf(cold.id)
    const room = String((await tool(a, "masp_subspace_open", { purpose: "I57 burst", members: [warmID, coldID] })).subspace_id)
    for (const s of [warm, cold]) await tool(s, "masp_subspace_accept", { subspace_id: room })
    // Both joined with their user's consent (OpenCode also raises the confirmation on its own as the invitation arrives).
    for (const s of [warm, cold]) await waitFor(async () => Array.isArray((await tool(s, "masp_subspace_read", { subspace_id: room })).messages), 30000, "joined")
    for (const s of [warm, cold]) { await rig.prompt(s, "settle"); await rig.callTool(s, "masp_subspace_read", { subspace_id: room }) }
    if (h.activeHookDelivery) for (const s of [warm, cold]) await rig.finishTurn(s)
    await new Promise(r => setTimeout(r, 2000))                                   // both sessions idle

    // The cache model: the cold recipient's newest request has a 300k-token context and is older than its cache lifetime by the
    // time of the burst; the warm one asks just before it.
    await reportUsage(server.baseUrl, coldID, h.platform, [usageSample(Date.now(), { cache_read: 300_000 })])
    await new Promise(r => setTimeout(r, 32_000))
    await reportUsage(server.baseUrl, warmID, h.platform, [usageSample(Date.now())])
    const turns = { warm: await rig.modelRequestCount(warmID), cold: await rig.modelRequestCount(coldID) }

    for (const i of [1, 2, 3]) { await rig.callTool(a, "masp_subspace_say", { subspace_id: room, text: `I57-burst-${i}` }); await new Promise(r => setTimeout(r, 1500)) }
    const pending = async (id: string) => (await ok<{ dispatches: Dispatch[] }>(server.baseUrl, `/v1/dispatches?state=pending&agent_id=${id}`)).dispatches.filter(d => d.kind === "message" && d.subspace_id === room)
    const all = async (id: string) => JSON.stringify((await ok<{ dispatches: Dispatch[] }>(server.baseUrl, `/v1/agents/${id}/dispatches?limit=50`)).dispatches.map(d => [d.kind, d.state, d.delivered_via, d.wake, d.cache]))
    const held = await pending(coldID)
    expect(held, await all(coldID)).toHaveLength(3)
    expect(held.every(d => d.wake === false && d.cache === "cold")).toBe(true)

    if (turns.warm !== undefined) {
      // OpenCode: after the coalescing time, one started turn carries all three; the cold recipient's session is not started.
      await waitFor(async () => (await rig.modelInputs(warm)).some(t => t.includes("I57-burst-3")), 40000, "the burst in the warm session")
      const burst = (await rig.modelInputs(warm)).filter(t => t.includes("I57-burst-"))
      expect(burst).toHaveLength(1)
      for (const i of [1, 2, 3]) expect(burst[0]).toContain(`I57-burst-${i}`)
      await new Promise(r => setTimeout(r, 3000))
      expect((await rig.modelRequestCount(warmID))! - turns.warm).toBe(1)
      expect(await rig.modelRequestCount(coldID)).toBe(turns.cold)
      expect(await pending(coldID), await all(coldID)).toHaveLength(3)
    } else {
      // Claude Code and Codex: an idle session cannot be started; nothing is delivered until the recipient's next prompt.
      await new Promise(r => setTimeout(r, 3000))
      expect(await pending(warmID)).toHaveLength(3)
      expect(await pending(coldID)).toHaveLength(3)
      const next = await rig.prompt(warm, "back") ?? (await rig.modelInputs(warm)).join("\n")
      for (const i of [1, 2, 3]) expect(next).toContain(`I57-burst-${i}`)
      expect(await pending(warmID)).toHaveLength(0)
    }
  } finally { await rig.close(); await server.stop() }
}, 240000)
