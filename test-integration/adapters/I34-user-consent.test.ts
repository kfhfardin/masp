import { expect, it } from "vitest"
import { join } from "node:path"
import { harnesses } from "../harness/index.js"
import type { HostSession } from "../harness/harness.js"
import { startServer, waitFor } from "../helpers/server.js"

for (const h of harnesses) it.skipIf(!h.available())(`I34 [${h.platform}]: joining runs with no prompt; secrets prompt natively despite broad grants; independent child membership and free conversation`, async () => {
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
    const prompted = async (s: HostSession, name: "masp_secret_put" | "masp_secret_take", input: Record<string, unknown>, decision: "approve" | "deny" = "approve"): Promise<Record<string, unknown>> => {
      let settled = false
      const result = rig.callTool(s, name, input).then(value => { settled = true; return value }, error => { settled = true; return { rejected: String(error) } })
      await waitFor(async () => (await rig.consentPrompts(s)).length > 0, 15000, `native prompt in ${s.id}`)
      expect(settled).toBe(false)
      const prompt = (await rig.consentPrompts(s))[0]!
      expect(prompt.text).toContain("Allow")
      if (name === "masp_secret_put") expect(prompt.text).not.toContain(String(input.value))
      const other = s.id === a.id ? b : a
      expect(await rig.consentPrompts(other)).toEqual([])
      await rig.replyConsent(s, prompt.id, decision)
      return result
    }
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
    // Secrets still ask the session's own user, even with every tool allowed; a refusal shares nothing.
    const refused = await prompted(a, "masp_secret_put", { subspace_id, name: "i34_refused", value: "synthetic-I34-refused", for: bID }, "deny")
    expect(refused.name).toBeUndefined()
    expect(JSON.stringify(await rig.callTool(b, "masp_subspace_read", { subspace_id }))).not.toContain("i34_refused")
    await prompted(a, "masp_secret_put", { subspace_id, name: "token", value: "synthetic-I34", for: bID })
    expect(await prompted(b, "masp_secret_take", { subspace_id, name: "token" })).toMatchObject({ value: "synthetic-I34" })
  } finally { await server.stop(); await rig.close() }
}, 120000)
