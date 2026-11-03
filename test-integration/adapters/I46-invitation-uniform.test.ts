import { expect, it } from "vitest"
import { join } from "node:path"
import { harnesses } from "../harness/index.js"
import type { HostSession } from "../harness/harness.js"
import { consentedTool } from "../harness/harness.js"
import { authHeaders, startServer, waitFor } from "../helpers/server.js"

// The uniform invitation contract (AGENTS.md platform-uniformity rule, LLD 07 §7): on every host an invitation
// reaches the invited session at the first moment that host can act, framed identically, and leads to that
// session's own native confirmation without the user having to ask. Membership exists only after the user allows
// it. OpenCode can raise the confirmation itself while the session is idle; Claude Code and Codex deliver the
// uniform frame at the session's next turn, and the agent's accept call opens the form. I43 keeps OpenCode's
// idle/busy/child routing details.
for (const h of harnesses) it.skipIf(!h.available())(`I46 [${h.platform}]: an invitation opens the invited session's native confirmation promptly and joins only after the user allows it`, async () => {
  const rig = await h.open()
  const server = await startServer({ dataDir: join(rig.home, ".masp") })
  try {
    await rig.install(server.baseUrl)
    const a = await rig.openSession("Uniform invitation owner"), b = await rig.openSession("Uniform invitation peer")
    const rows = async () => (await (await fetch(server.baseUrl + "/v1/agents?limit=100")).json() as { agents: { agent_id: string; host_session_id: string }[] }).agents
    await waitFor(async () => (await rows()).length >= 2, 15000, "thread registrations")
    const bID = (await rows()).find(r => r.host_session_id === b.id)!.agent_id
    for (const s of [a, b]) await rig.allowAllTools(s)

    const room = await consentedTool(rig, a, "masp_subspace_open", { purpose: "Uniform invitation room", members: [bID] })
    const subspace_id = String(room.subspace_id)
    expect(subspace_id).toMatch(/^sub_/)
    // Read from the server, not the session: a host may run one tool call per thread while the form is open.
    const member = async (_s: HostSession) => ((await (await fetch(`${server.baseUrl}/v1/subspaces/${subspace_id}`, { headers: authHeaders(server.baseUrl) })).json()).members as { id: string; ended_at: number | null }[]).some(m => m.id === bID && m.ended_at === null)

    let accept: Promise<Record<string, unknown>> | undefined
    if (h.activeHookDelivery) {
      // The next turn carries the uniform frame; following it, the agent opens the user's confirmation.
      const delivered = await rig.prompt(b, "next step")
      expect(delivered).toContain(`call masp_subspace_accept {subspace_id: "${subspace_id}"} now`)
      expect(delivered).toContain("Only your user decides")
      accept = rig.callTool(b, "masp_subspace_accept", { subspace_id })
      void accept.catch(() => {})
    }
    // Either way the invited session's own native confirmation appears without the user asking for it.
    await waitFor(async () => (await rig.consentPrompts(b)).length > 0, 30000, "native invitation confirmation in the invited session")
    expect(await rig.consentPrompts(a)).toEqual([])
    expect(await member(b)).toBe(false)
    const prompt = (await rig.consentPrompts(b))[0]!
    expect(prompt.text).toContain("Uniform invitation room")
    await rig.replyConsent(b, prompt.id, "approve")
    if (accept) await accept
    await waitFor(async () => member(b), 20000, "membership after the user allowed it")
    if (!h.activeHookDelivery) {
      await waitFor(async () => (await rig.modelInputs(b)).some(t => t.includes("MASP invitation status")), 20000, "OpenCode invitation outcome")
      const text = (await rig.modelInputs(b)).find(t => t.includes("MASP invitation status"))!
      expect(text).toContain("Only your user decides")
      expect(text).toContain("Do not repeat acceptance")
    }
    expect(await rig.callTool(b, "masp_subspace_say", { subspace_id, text: "joined through the uniform path" })).toHaveProperty("message_id")
  } finally { await server.stop(); await rig.close() }
}, 150000)
