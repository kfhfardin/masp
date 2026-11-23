import { expect, it } from "vitest"
import { join } from "node:path"
import { openOpenCode, opencode } from "../harness/opencode.js"
import type { HostSession } from "../harness/harness.js"
import { startServer, waitFor } from "../helpers/server.js"
import { consented, ok, request } from "../helpers/subspaces.js"

it.skipIf(!opencode.available())("I43: invitations reach idle/busy/child threads at once, independently of model calls and other deliveries, with no prompt; each session's own accept joins", async () => {
  const rig = await openOpenCode()
  const server = await startServer({ dataDir: join(rig.home, ".masp") }), base = server.baseUrl
  let release: (() => void) | undefined
  try {
    await rig.install(base, { activate: [rig.projectB] })
    const owner = await rig.openSession("I43 owner"), idle = await rig.openSession("I43 idle")
    const busy = await rig.openSession("I43 busy other location", rig.projectB), child = await rig.spawnSubagent(owner, "I43 child")
    const rows = async () => (await ok<{ agents: { agent_id: string; host_session_id: string }[] }>(base, "/v1/agents?limit=100")).agents
    await waitFor(async () => (await rows()).length === 4, 15000, "four recipient identities")
    const agents = await rows()
    const agent = (s: HostSession) => agents.find(a => a.host_session_id === s.id)!.agent_id
    for (const s of [owner, idle, busy, child]) await rig.allowAllTools(s)
    release = await rig.holdTurn(busy)
    const room = await rig.callTool(owner, "masp_subspace_open", { purpose: "I43 immediate invitation", members: [agent(idle), agent(busy), agent(child)] })
    const id = String(room.subspace_id)
    expect(room.error, JSON.stringify(room)).toBeUndefined()
    const framed = async (s: HostSession, purpose: string) => {
      await waitFor(async () => (await rig.modelInputs(s)).some(t => t.includes(purpose)), 10000, "invitation frame in " + s.id)
      return (await rig.modelInputs(s)).find(t => t.includes(purpose))!
    }
    const noPrompts = async () => { for (const s of [owner, idle, busy, child]) expect(await rig.consentPrompts(s), s.id).toEqual([]) }
    const reads = async (s: HostSession, room: unknown) => (await request(base, `/v1/subspaces/${String(room)}?agent_id=${agent(s)}`)).status
    // LLD 14 §4.8: the plugin hands each invitation to its session at once and raises no permission prompt; nobody is a
    // member until its own accept. The busy session's copy is queued into it while its model is still held.
    const invitation = async (s: HostSession) => (await ok<{ dispatches: { kind: string; subspace_id?: string; state: string }[] }>(base, `/v1/dispatches?agent_id=${agent(s)}&limit=100`)).dispatches.find(d => d.kind === "invitation" && d.subspace_id === id)
    const checkFrame = (text: string) => {
      expect(text).toContain(`join with masp_subspace_accept {subspace_id: "${id}"} if it fits your task`)
      expect(text).toContain("joining needs no confirmation from your user")
    }
    for (const s of [idle, child]) checkFrame(await framed(s, "I43 immediate invitation"))
    await waitFor(async () => (await invitation(busy))?.state === "delivered", 10000, "invitation queued into the busy session")
    for (const s of [idle, busy, child]) expect(await reads(s, id)).toBe(403)
    await noPrompts()
    const notice = await ok(base, `/v1/agents/${agent(owner)}/dispatches`, { text: "I43 unrelated work while invitations wait" })
    await waitFor(async () => (await rig.modelInputs(owner)).some(t => t.includes(String(notice.dispatch_id))), 10000, "unrelated delivery without answering invitations")

    // A second invitation to the same session is its own delivery, decided separately.
    const concurrent = await rig.callTool(owner, "masp_subspace_open", { purpose: "I43 concurrent invitation", members: [agent(idle)] })
    await framed(idle, "I43 concurrent invitation")
    expect(await rig.callTool(idle, "masp_subspace_accept", { subspace_id: id })).toMatchObject({ relation: "member" })
    expect(await rig.callTool(idle, "masp_subspace_decline", { subspace_id: concurrent.subspace_id })).not.toHaveProperty("error")
    expect(await reads(idle, concurrent.subspace_id)).toBe(403)
    expect(await rig.callTool(child, "masp_subspace_accept", { subspace_id: id })).toMatchObject({ relation: "member" })
    release(); release = undefined
    checkFrame(await framed(busy, "I43 immediate invitation"))
    expect(await rig.callTool(busy, "masp_subspace_accept", { subspace_id: id })).toMatchObject({ relation: "member" })
    await noPrompts()
    for (const s of [idle, busy, child]) expect(await reads(s, id)).toBe(200)
    expect(await rig.callTool(busy, "masp_subspace_say", { subspace_id: id, text: "Joined by its own accept" })).toHaveProperty("message_id")

    // An invitation to a room closed before the Agent answered joins nothing.
    const stale = await rig.callTool(owner, "masp_subspace_open", { purpose: "I43 stale invitation", members: [agent(child)] })
    await framed(child, "I43 stale invitation")
    await rig.callTool(owner, "masp_subspace_close", { subspace_id: stale.subspace_id })
    expect(await rig.callTool(child, "masp_subspace_accept", { subspace_id: stale.subspace_id })).toHaveProperty("error")
    expect(await reads(child, stale.subspace_id)).toBe(403)

    // A queued invitation whose room closed before host delivery raises no prompt, and accepting it joins nothing.
    await rig.pauseDelivery()
    const closed = await consented(base, "/v1/subspaces", { agent_id: agent(owner), purpose: "I43 already closed", members: [agent(child)] })
    await consented(base, `/v1/subspaces/${closed.subspace_id}/close`, { agent_id: agent(owner) })
    await rig.install(base, { activate: [rig.projectB] })
    await framed(child, "I43 already closed")
    expect(await rig.callTool(child, "masp_subspace_accept", { subspace_id: closed.subspace_id })).toHaveProperty("error")
    await noPrompts()
    const deliveries = await ok<{ events: { subject_id: string }[] }>(base, "/v1/events?type=dispatch.delivered&limit=200")
    expect(new Set(deliveries.events.map(e => e.subject_id)).size).toBe(deliveries.events.length)
  } finally { release?.(); await server.stop(); await rig.close() }
}, 150000)
