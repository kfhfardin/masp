import { expect, it } from "vitest"
import { join } from "node:path"
import { harnesses } from "../harness/index.js"
import { authHeaders, startServer, waitFor } from "../helpers/server.js"

// The uniform invitation contract (AGENTS.md platform-uniformity rule, LLD 07 §7, LLD 14 §4.8): on every host an invitation
// reaches the invited session at the first moment that host can act, framed identically, and the invited Agent decides.
// Joining needs no confirmation: no prompt appears, and the Agent's own accept call joins at once. OpenCode delivers the
// frame to the session itself; Claude Code and Codex deliver it at the session's next turn. I43 keeps OpenCode's
// idle/busy/child routing details.
for (const h of harnesses) it.skipIf(!h.available())(`I46 [${h.platform}]: an invitation reaches the invited session promptly in the uniform frame, raises no prompt, and the Agent's own accept joins at once`, async () => {
  const rig = await h.open()
  const server = await startServer({ dataDir: join(rig.home, ".masp") })
  try {
    await rig.install(server.baseUrl)
    const a = await rig.openSession("Uniform invitation owner"), b = await rig.openSession("Uniform invitation peer")
    const rows = async () => (await (await fetch(server.baseUrl + "/v1/agents?limit=100")).json() as { agents: { agent_id: string; host_session_id: string }[] }).agents
    await waitFor(async () => (await rows()).length >= 2, 15000, "thread registrations")
    const bID = (await rows()).find(r => r.host_session_id === b.id)!.agent_id
    for (const s of [a, b]) await rig.allowAllTools(s)

    const room = await rig.callTool(a, "masp_subspace_open", { purpose: "Uniform invitation room", members: [bID] })
    const subspace_id = String(room.subspace_id)
    expect(subspace_id).toMatch(/^sub_/)
    const member = async () => ((await (await fetch(`${server.baseUrl}/v1/subspaces/${subspace_id}`, { headers: authHeaders(server.baseUrl) })).json()).members as { id: string; ended_at: number | null }[]).some(m => m.id === bID && m.ended_at === null)

    let delivered: string
    if (h.activeHookDelivery) {
      delivered = (await rig.prompt(b, "next step")) ?? ""
    } else {
      await waitFor(async () => (await rig.modelInputs(b)).some(t => t.includes("Uniform invitation room")), 30000, "invitation frame in the invited OpenCode session")
      delivered = (await rig.modelInputs(b)).find(t => t.includes("Uniform invitation room"))!
    }
    expect(delivered).toContain("Uniform invitation room")
    expect(delivered).toContain(`join with masp_subspace_accept {subspace_id: "${subspace_id}"} if it fits your task, or decline with masp_subspace_decline`)
    expect(delivered).toContain("joining needs no confirmation from your user, so keep working")
    expect(delivered).not.toContain("Only your user decides")
    // Nothing asks either user, and nobody is joined until the invited Agent itself accepts.
    for (const s of [a, b]) expect(await rig.consentPrompts(s)).toEqual([])
    expect(await member()).toBe(false)
    expect(await rig.callTool(b, "masp_subspace_accept", { subspace_id })).toMatchObject({ subspace_id, relation: "member" })
    expect(await member()).toBe(true)
    for (const s of [a, b]) expect(await rig.consentPrompts(s)).toEqual([])
    expect(await rig.callTool(b, "masp_subspace_say", { subspace_id, text: "joined through the uniform path" })).toHaveProperty("message_id")
  } finally { await server.stop(); await rig.close() }
}, 150000)
