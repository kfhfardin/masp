import { expect, it } from "vitest"
import { join } from "node:path"
import { harnesses } from "../harness/index.js"
import { startServer, waitFor } from "../helpers/server.js"

for (const h of harnesses) it.skipIf(!h.available())(`I34 [${h.platform}]: joining and secrets run with no prompt; a secret reaches only its addressee, once; independent child membership and free conversation`, async () => {
  const rig = await h.open()
  const server = await startServer({ dataDir: join(rig.home, ".masp") })
  try {
    await rig.install(server.baseUrl)
    const a = await rig.openSession("Consent owner"), b = await rig.openSession("Consent peer")
    const child = await rig.spawnSubagent(a, "Consent child")
    const rows = async () => (await (await fetch(server.baseUrl + "/v1/agents?limit=100")).json() as { agents: { agent_id: string; host_session_id: string }[] }).agents
    await waitFor(async () => (await rows()).length >= 3, 15000, "thread registrations")
    const agents = await rows(), aID = agents.find(r => r.host_session_id === a.id)!.agent_id, bID = agents.find(r => r.host_session_id === b.id)!.agent_id, childID = agents.find(r => r.host_session_id === child.id)!.agent_id
    for (const s of [a, b, child]) await rig.allowAllTools(s)
    const noPrompts = async () => { for (const s of [a, b, child]) expect(await rig.consentPrompts(s), s.id).toEqual([]) }
    // LLD 14 §3: the creator is not asked; opening runs at once and shows its own user nothing.
    const room = await rig.callTool(a, "masp_subspace_open", { purpose: "Native permission roundtrip", members: [bID, childID] })
    expect(room.error, JSON.stringify(room)).toBeUndefined()
    const subspace_id = room.subspace_id
    expect(typeof subspace_id).toBe("string")
    await noPrompts()
    // An invited session that has not joined cannot talk; the child is its own Agent, and its parent's room is not its membership.
    expect(await rig.callTool(b, "masp_subspace_say", { subspace_id, text: "Not joined yet" })).toHaveProperty("error")
    expect(await rig.callTool(child, "masp_whoami", { agent_id: aID })).toMatchObject({ agent_id: childID })
    expect(await rig.callTool(child, "masp_subspace_say", { subspace_id, text: "Parent membership is not mine" })).toHaveProperty("error")
    // LLD 14 §4.8: joining needs no confirmation. Each invited session's own accept joins at once and shows no prompt.
    expect(await rig.callTool(b, "masp_subspace_accept", { subspace_id })).toMatchObject({ relation: "member" })
    await noPrompts()
    expect(await rig.callTool(child, "masp_subspace_say", { subspace_id, text: "Still not mine" })).toHaveProperty("error")
    expect(await rig.callTool(child, "masp_subspace_accept", { subspace_id })).toMatchObject({ relation: "member" })
    await noPrompts()
    for (const s of [a, b, child]) {
      expect(await rig.callTool(s, "masp_subspace_say", { subspace_id, text: "Free after joining: " + s.id })).toHaveProperty("message_id")
      expect(await rig.callTool(s, "masp_field_set", { subspace_id, name: "status", type: "text", value: "ready" })).toMatchObject({ value: "ready" })
      expect(await rig.consentPrompts(s)).toEqual([])
    }
    // LLD 14 §4.9: secrets run at once too, with no prompt in any session. The value never enters the room; it is given once,
    // to the member it is addressed to, and to nobody else.
    const put = await rig.callTool(a, "masp_secret_put", { subspace_id, name: "token", value: "synthetic-I34", for: bID })
    expect(put, JSON.stringify(put)).toMatchObject({ name: "token" })
    expect(put).not.toHaveProperty("approval_id")
    expect(JSON.stringify(put)).not.toContain("synthetic-I34")
    await noPrompts()
    expect(JSON.stringify(await rig.callTool(b, "masp_subspace_read", { subspace_id, since_seq: 0 }))).not.toContain("synthetic-I34")
    expect(await rig.callTool(child, "masp_secret_take", { subspace_id, name: "token" })).toHaveProperty("error")
    expect(await rig.callTool(b, "masp_secret_take", { subspace_id, name: "token" })).toMatchObject({ value: "synthetic-I34" })
    expect(await rig.callTool(b, "masp_secret_take", { subspace_id, name: "token" })).toMatchObject({ error: "TAKEN" })
    await noPrompts()
  } finally { await server.stop(); await rig.close() }
}, 120000)
