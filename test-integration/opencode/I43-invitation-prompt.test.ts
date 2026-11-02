import { expect, it } from "vitest"
import { join } from "node:path"
import { openOpenCode, opencode } from "../harness/opencode.js"
import { consentedTool, type HostSession } from "../harness/harness.js"
import { authHeaders, startServer, waitFor } from "../helpers/server.js"
import { consented, ok, request } from "../helpers/subspaces.js"

it.skipIf(!opencode.available())("I43: invitations ask immediately in idle/busy/child threads, independently of model calls and other deliveries", async () => {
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
    const room = await consentedTool(rig, owner, "masp_subspace_open", { purpose: "I43 immediate native invitation", members: [agent(idle), agent(busy), agent(child)] })
    const id = String(room.subspace_id)
    expect(room.error, JSON.stringify(room)).toBeUndefined()
    const prompt = async (s: HostSession, purpose: string) => {
      await waitFor(async () => (await rig.consentPrompts(s)).some(p => p.text.includes(purpose)), 10000, "automatic invitation prompt in " + s.id)
      return (await rig.consentPrompts(s)).find(p => p.text.includes(purpose))!
    }
    // No prompt or accept tool is sent to idle/child, and the busy recipient's model is still held.
    const prompts = await Promise.all([idle, busy, child].map(s => prompt(s, "I43 immediate native invitation")))
    expect(await rig.consentPrompts(owner)).toEqual([])
    for (const s of [idle, busy, child]) {
      expect(await rig.consentPrompts(s)).toHaveLength(1)
      expect((await request(base, `/v1/subspaces/${id}?agent_id=${agent(s)}`)).status).toBe(403)
    }
    expect(await rig.modelInputs(idle)).toEqual([])
    const notice = await ok(base, `/v1/agents/${agent(owner)}/dispatches`, { text: "I43 unrelated work while invitations wait" })
    await waitFor(async () => (await rig.modelInputs(owner)).some(t => t.includes(String(notice.dispatch_id))), 10000, "unrelated delivery without answering invitations")

    const concurrent = await consentedTool(rig, owner, "masp_subspace_open", { purpose: "I43 concurrent invitation", members: [agent(idle)] })
    const concurrentPrompt = await prompt(idle, "I43 concurrent invitation")
    expect(await rig.consentPrompts(idle)).toHaveLength(2)

    let settled = false
    const explicit = rig.callTool(idle, "masp_subspace_accept", { subspace_id: id }).finally(() => { settled = true })
    void explicit.catch(() => {})
    await rig.callTool(idle, "masp_whoami", {})
    expect(settled).toBe(false)
    expect(await rig.consentPrompts(idle)).toHaveLength(2)
    await rig.replyConsent(idle, prompts[0]!.id, "approve")
    expect(await explicit).toMatchObject({ relation: "member" })
    await rig.replyConsent(idle, concurrentPrompt.id, "deny")
    await rig.replyConsent(child, prompts[2]!.id, "deny")
    await rig.replyConsent(busy, prompts[1]!.id, "approve")
    // The audience changed when idle joined: approval must refresh, never reuse the stale answer.
    await waitFor(async () => (await rig.consentPrompts(busy)).some(p => p.id !== prompts[1]!.id), 10000, "fresh native preview after membership changed")
    expect((await request(base, `/v1/subspaces/${id}?agent_id=${agent(busy)}`)).status).toBe(403)
    const refreshed = (await rig.consentPrompts(busy))[0]!
    expect(refreshed.text).toContain("I43 immediate native invitation")
    await rig.replyConsent(busy, refreshed.id, "approve")
    release(); release = undefined
    await waitFor(async () => (await rig.modelInputs(busy)).some(t => t.includes("Automatic native confirmation result")), 15000, "busy recipient outcome")
    await waitFor(async () => (await rig.modelInputs(child)).some(t => t.includes("Do not repeat acceptance")), 10000, "child refusal outcome")
    expect(await rig.consentPrompts(child)).toEqual([])
    expect((await request(base, `/v1/subspaces/${id}?agent_id=${agent(child)}`)).status).toBe(403)
    expect((await request(base, `/v1/subspaces/${concurrent.subspace_id}?agent_id=${agent(idle)}`)).status).toBe(403)
    expect(await rig.callTool(busy, "masp_subspace_say", { subspace_id: id, text: "Joined only after native acceptance" })).toHaveProperty("message_id")

    const stale = await consentedTool(rig, owner, "masp_subspace_open", { purpose: "I43 stale invitation", members: [agent(child)] })
    const stalePrompt = await prompt(child, "I43 stale invitation")
    const approvalID = (JSON.parse(stalePrompt.text) as { metadata: { maspApprovalID: string } }).metadata.maspApprovalID
    await consentedTool(rig, owner, "masp_subspace_close", { subspace_id: stale.subspace_id })
    await rig.replyConsent(child, stalePrompt.id, "approve")
    const status = async () => (await (await fetch(`${base}/v1/approvals/${approvalID}`, { headers: authHeaders(base, agent(child)) })).json()) as { status: string }
    await waitFor(async () => (await status()).status === "stale", 10000, "closed-room acceptance invalidated")
    expect((await request(base, `/v1/subspaces/${stale.subspace_id}?agent_id=${agent(child)}`)).status).toBe(403)

    const cancelA = await consentedTool(rig, owner, "masp_subspace_open", { purpose: "I43 cancel pending A", members: [agent(child)] })
    const cancelB = await consentedTool(rig, owner, "masp_subspace_open", { purpose: "I43 cancel pending B", members: [agent(child)] })
    const cancelPrompts = await Promise.all(["I43 cancel pending A", "I43 cancel pending B"].map(title => prompt(child, title)))
    await rig.replyConsent(child, cancelPrompts[1]!.id, "deny")
    await waitFor(async () => (await rig.modelInputs(child)).filter(t => t.includes("I43 cancel pending") && t.includes("Do not repeat acceptance")).length === 2, 10000, "same-thread rejection/cancellation outcomes")
    expect(await rig.consentPrompts(child)).toEqual([])
    for (const cancelled of [cancelA, cancelB]) expect((await request(base, `/v1/subspaces/${cancelled.subspace_id}?agent_id=${agent(child)}`)).status).toBe(403)

    // A queued invitation whose room closed before host delivery must not raise a fresh ask.
    await rig.pauseDelivery()
    const closed = await consented(base, "/v1/subspaces", { agent_id: agent(owner), purpose: "I43 already closed", members: [agent(child)] })
    await consented(base, `/v1/subspaces/${closed.subspace_id}/close`, { agent_id: agent(owner) })
    await rig.install(base, { activate: [rig.projectB] })
    await waitFor(async () => (await rig.modelInputs(child)).some(t => t.includes("I43 already closed") && t.includes("CLOSED")), 15000, "closed invitation handled without a prompt")
    expect(await rig.consentPrompts(child)).toEqual([])
    expect(await rig.consentPrompts(idle)).toEqual([])
    const deliveries = await ok<{ events: { subject_id: string }[] }>(base, "/v1/events?type=dispatch.delivered&limit=200")
    expect(new Set(deliveries.events.map(e => e.subject_id)).size).toBe(deliveries.events.length)
  } finally { release?.(); await server.stop(); await rig.close() }
}, 150000)
