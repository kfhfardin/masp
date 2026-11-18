import { expect, it } from "vitest"
import type { SubspaceView } from "@masp/shared"
import { harnesses, consentedTool, type Rig } from "../harness/index.js"
import { startServer, waitFor } from "../helpers/server.js"
import { consented as ok } from "../helpers/subspaces.js"

for (const h of harnesses) it.skipIf(!h.available())(`I31 [${h.platform}]: subspace tools, batch delivery, invitations and caller context`, async () => {
  const server = await startServer()
  const rig = await h.open()
  const tool: Rig["callTool"] = (session, name, input) => consentedTool(rig, session, name, input)
  try {
    await rig.install(server.baseUrl)
    const a = await rig.openSession("Room owner"), b = await rig.openSession("Room member"), c = await rig.openSession("Invitee")
    const rows = async () => (await ok<{ agents: { agent_id: string; host_session_id: string }[] }>(server.baseUrl, "/v1/agents?limit=100")).agents
    await waitFor(async () => (await rows()).length >= 3, 10000, "all sessions registered")
    const find = async (id: string) => (await rows()).find(r => r.host_session_id === id)!.agent_id
    const aID = await find(a.id), bID = await find(b.id), cID = await find(c.id)
    const room = await tool(a, "masp_subspace_open", { purpose: "Adapter review", members: [bID] })
    expect(room.error).toBeUndefined()
    const id = String(room.subspace_id), root = "/v1/subspaces/" + id
    await tool(b, "masp_subspace_accept", { subspace_id: id })
    await rig.prompt(b, "read the room notice")
    await waitFor(async () => (await rig.modelInputs(b)).some(t => t.includes(id)), 15000, "room open notice")
    await tool(b, "masp_subspace_read", { subspace_id: id })
    await tool(a, "masp_secret_put", { subspace_id: id, name: "token", for: bID, value: "synthetic-only" })
    await rig.pauseDelivery()
    await ok(server.baseUrl, root + "/messages", { agent_id: aID, text: "batch-first" })
    await ok(server.baseUrl, root + "/messages", { agent_id: aID, text: "batch-second" })
    await rig.install(server.baseUrl)
    const block = await rig.prompt(b, "read the batched messages")
    await waitFor(async () => (await rig.modelInputs(b)).some(text => text.includes("batch-first") && text.includes("batch-second")), 15000, "one host input with both messages")
    const input = (await rig.modelInputs(b)).find(t => t.includes("batch-first"))!
    expect(input).toContain("not from your user")
    expect(input).not.toContain("synthetic-only")
    const roster = await ok<{ subspaces: { mine: { subspace_id: string; unread: number; secrets_waiting: string[] }[] } }>(server.baseUrl, "/v1/roster?agent_id=" + bID)
    expect(roster.subspaces.mine.find(s => s.subspace_id === id)).toMatchObject({ secrets_waiting: ["token"] })
    // The room is not listed again in the context (it is read back on every later turn): the secret that now waits is told once,
    // in the frame that carries the messages, on every host.
    expect(input).toContain("Secrets awaiting you: token")
    expect(block ?? "").not.toContain("Your subspace " + id)
    await waitFor(async () => (await rig.modelContext(b, bID))?.includes("token") === true, 10000, "the waiting secret in the model's own context")
    // The default read is the bare minimum: the messages not read yet, no member list, fields or shared files.
    // What was delivered to the model counts as read (on the hook hosts the prompt above delivered both), so the whole thread is asked for.
    const read = await tool(b, "masp_subspace_read", { subspace_id: id, since_seq: 0 }) as unknown as { messages: { text: string }[]; members?: unknown; waiting_secrets?: string[] }
    expect(read.messages.map(m => m.text)).toEqual(expect.arrayContaining(["batch-first", "batch-second"]))
    expect(read).not.toHaveProperty("members")
    expect(read.waiting_secrets).toEqual(["token"])
    expect(((await tool(b, "masp_subspace_read", { subspace_id: id })) as unknown as { messages: unknown[] }).messages).toEqual([])   // nothing twice
    const full = await tool(b, "masp_subspace_read", { subspace_id: id, details: true }) as unknown as SubspaceView
    expect(full.members.length).toBeGreaterThan(1)
    expect(full.unread).toBe(0)
    const invited = await tool(a, "masp_subspace_invite", { subspace_id: id, agent: cID })
    expect(invited.error, JSON.stringify(invited)).toBeUndefined()
    if (h.activeHookDelivery) {
      await rig.prompt(c, "check invitation")
      await waitFor(async () => (await rig.modelInputs(c)).some(t => t.includes("invites you")), 15000, "invitation")
    }
    const accepted = await tool(c, "masp_subspace_accept", { subspace_id: id })
    expect(accepted, JSON.stringify(accepted)).toMatchObject({ relation: "member" })
    await waitFor(async () => (await rig.modelInputs(c)).some(t => t.includes("invites you")), 15000, "invitation and native outcome")
    expect((await tool(a, "masp_subspace_say", { subspace_id: id, text: "welcome-new-member" })).error).toBeUndefined()
    await rig.prompt(c, "read welcome")
    await waitFor(async () => (await rig.modelInputs(c)).some(t => t.includes("welcome-new-member")), 30000, "new member delivery")
  } finally { await rig.close(); await server.stop() }
}, 120000)
