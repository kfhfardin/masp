import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { fixtureFetch as fetch } from "../helpers/server.js"
import { harnesses, type Rig } from "../harness/index.js"
import { get, startServer, waitFor, type RunningServer } from "../helpers/server.js"

// Box 6 Part 1, duty D8 (LLD 06 §1.2): a dispatch for one of the adapter's sessions reaches the session's model
// through the platform's own channel, framed; the registry reads delivered with the right channel and the agent
// as actor; what the adapter does not own stays pending; nothing is delivered twice.
for (const h of harnesses) {
  describe(`[${h.platform}]`, () => {
    const skip = !h.available()
    let server: RunningServer
    let rig: Rig

    beforeAll(async () => {
      if (skip) return
      server = await startServer()
      rig = await h.open()
      await rig.install(server.baseUrl)
    }, 120_000)

    afterAll(async () => {
      if (skip) return
      await server.stop()
      await rig.close()
    })

    const agentOf = async (hostID: string) => (await get(server.baseUrl, "/v1/agents?limit=100")).json.agents.find((a: { host_session_id: string }) => a.host_session_id === hostID)
    const send = async (agentID: string, text: string, mode = "queue") => (await (await fetch(`${server.baseUrl}/v1/agents/${agentID}/dispatches`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, mode }) })).json()).dispatch_id as string
    const state = async (id: string) => (await get(server.baseUrl, `/v1/dispatches/${id}`)).json as { state: string; delivered_via: string | null; ack_note: string | null }

    it.skipIf(skip)("I26: a dispatch reaches the session's model framed, once, through the platform's channel; the registry and ledger agree; foreign ones stay pending", async () => {
      const a = await rig.openSession("A")
      await waitFor(async () => Boolean(await agentOf(a.id)), 10_000, "A registered")
      const rowA = await agentOf(a.id)
      await rig.prompt(a, "hello")   // Claude Code: the session's channel is its next hook; OpenCode: the session exists on the host

      const d1 = await send(rowA.agent_id, "move the OAuth callback to /auth/cb")
      // OpenCode: the poller delivers within its long-poll; Claude Code: the next synchronous hook carries it.
      if (h.platform === "claude-code") await rig.prompt(a, "next")
      await waitFor(async () => (await state(d1)).state === "delivered", 15_000, "d1 delivered")
      const via = (await state(d1)).delivered_via!
      expect(via.startsWith(h.platform === "opencode" ? "opencode." : "claude-code.")).toBe(true)
      // Report-then-deliver: the registry can read delivered a moment before the host has the message.
      await waitFor(async () => (await rig.lastModelInput(a))?.includes(d1) === true, 10_000, "the framed text on the session")
      const seen = await rig.lastModelInput(a)
      expect(seen).toContain(`[MASP dispatch ${d1} from the owner (`)
      expect(seen).toContain("move the OAuth callback to /auth/cb")
      expect(seen).toContain("not from the user in this session")
      const delivered = (await get(server.baseUrl, `/v1/events?type=dispatch.delivered&subject_id=${d1}`)).json.events
      expect(delivered).toHaveLength(1)
      expect(delivered[0]).toMatchObject({ actor: rowA.agent_id, payload: { via } })

      // The agent closes the loop through its own tool binding.
      await rig.callTool(a, "masp_ack", { dispatch_id: d1, note: "callback moved" })
      expect(await state(d1)).toMatchObject({ state: "acknowledged", ack_note: "callback moved" })

      // A dispatch for an agent this adapter never registered stays pending (another adapter's session).
      const foreign = (await (await fetch(`${server.baseUrl}/v1/agents`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ platform: h.platform, host_session_id: h.platform === "opencode" ? "ses_foreign000000000000000" : "6f1e0c2a-0000-4000-8000-00000000f0f0", handle: h.platform === "opencode" ? "@opencode-f0f0" : "@claude-f0f0", directory: a.directory, host_version: "x", host_created_at: Date.now(), host_updated_at: Date.now(), origin: "live", idempotency_key: "foreign" }) })).json()).agent_id as string
      const d2 = await send(foreign, "for someone else")
      if (h.platform === "claude-code") await rig.prompt(a, "again")
      await new Promise((r) => setTimeout(r, 3_000))
      expect((await state(d2)).state).toBe("pending")

      // Claude Code: a turn ending with a dispatch pending is continued by Stop, once; the follow-up Stop never blocks.
      if (h.platform === "claude-code") {
        const d3 = await send(rowA.agent_id, "then run the suite")
        const stop = await rig.finishTurn(a)
        expect(stop?.blocked).toBe(true)
        expect(stop?.reason).toContain(`[MASP dispatch ${d3}`)
        expect((await state(d3))).toMatchObject({ state: "delivered", delivered_via: "claude-code.stop" })
        const d4 = await send(rowA.agent_id, "and this")
        expect((await rig.finishTurn(a, true))?.blocked).toBe(false)
        expect((await state(d4)).state).toBe("pending")
        expect((await rig.prompt(a, "back"))).toContain(`[MASP dispatch ${d4}`)                // delivered at the next prompt
      }
    }, 90_000)
  })
}
