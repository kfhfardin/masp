import { expect, it } from "vitest"
import { join } from "node:path"
import { harnesses } from "../harness/index.js"
import type { HostSession } from "../harness/harness.js"
import { startServer, waitFor } from "../helpers/server.js"

for (const h of harnesses) it.skipIf(!h.available())(`I34 [${h.platform}]: native participation prompts despite broad grants, independent child consent and free conversation`, async () => {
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
    const prompted = async (s: HostSession, name: string, input: Record<string, unknown>, decision: "approve" | "deny" = "approve", refreshed = false): Promise<Record<string, unknown>> => {
      let settled = false
      const result = rig.callTool(s, name, input).then(value => { settled = true; return value }, error => { settled = true; return { rejected: String(error) } })
      await waitFor(async () => (await rig.consentPrompts(s)).length > 0, 15000, `native prompt in ${s.id}`)
      // OpenCode raises an invitation prompt on receipt (I43). Another invitee joining first makes that proposal
      // stale, so an explicit accept can return "stale" before any answer. Stale never authorizes: clear the
      // outdated prompt and require a fresh, human-answered confirmation, as after a stale answer below.
      if (settled && h.platform === "opencode" && name === "masp_subspace_accept" && !refreshed) {
        const early = await result
        if ("status" in early && early.status === "stale") {
          for (const outdated of await rig.consentPrompts(s)) await rig.replyConsent(s, outdated.id, "approve")
          return prompted(s, name, input, decision, true)
        }
      }
      expect(settled).toBe(false)
      const prompt = (await rig.consentPrompts(s))[0]!
      expect(prompt.text).toContain("Allow")
      if (name === "masp_secret_put") expect(prompt.text).not.toContain(String(input.value))
      const other = s.id === a.id ? b : a
      expect(await rig.consentPrompts(other)).toEqual([])
      await rig.replyConsent(s, prompt.id, decision)
      const value = await result
      if (h.platform === "opencode" && name === "masp_subspace_accept" && "status" in value && value.status === "stale" && !refreshed) return prompted(s, name, input, decision, true)
      return value
    }
    // LLD 14 §3: the creator is not asked; opening runs at once and shows its own user nothing.
    const room = await rig.callTool(a, "masp_subspace_open", { purpose: "Native permission roundtrip", members: [bID, childID] })
    expect(room.error, JSON.stringify(room)).toBeUndefined()
    const subspace_id = room.subspace_id
    expect(typeof subspace_id).toBe("string")
    expect(await rig.consentPrompts(a)).toEqual([])
    // Joining asks the invited thread's user; a refusal joins nothing.
    const denied = await prompted(b, "masp_subspace_accept", { subspace_id }, "deny")
    expect(denied.relation).toBeUndefined()
    expect(await rig.callTool(b, "masp_subspace_say", { subspace_id, text: "Not joined yet" })).toHaveProperty("error")
    expect(await rig.callTool(child, "masp_whoami", { agent_id: aID })).toMatchObject({ agent_id: childID })
    expect(await rig.callTool(child, "masp_subspace_say", { subspace_id, text: "Parent consent is not mine" })).toHaveProperty("error")
    expect(await prompted(b, "masp_subspace_accept", { subspace_id })).toMatchObject({ relation: "member" })
    expect(await prompted(child, "masp_subspace_accept", { subspace_id })).toMatchObject({ relation: "member" })
    for (const s of [a, b, child]) {
      expect(await rig.callTool(s, "masp_subspace_say", { subspace_id, text: "Free after joining: " + s.id })).toHaveProperty("message_id")
      expect(await rig.callTool(s, "masp_field_set", { subspace_id, name: "status", type: "text", value: "ready" })).toMatchObject({ value: "ready" })
      expect(await rig.consentPrompts(s)).toEqual([])
    }
    await prompted(a, "masp_secret_put", { subspace_id, name: "token", value: "synthetic-I34", for: bID })
    expect(await prompted(b, "masp_secret_take", { subspace_id, name: "token" })).toMatchObject({ value: "synthetic-I34" })
  } finally { await server.stop(); await rig.close() }
}, 120000)
