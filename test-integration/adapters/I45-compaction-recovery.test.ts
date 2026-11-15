import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { harnesses, type Rig } from "../harness/index.js"
import { authHeaders, get, startServer, waitFor, type RunningServer } from "../helpers/server.js"

// LLD 09 A68: after a real compaction on each host, the next context carries the agent's private-memory line and
// its recovery digest exactly once, framed as the agent's own notes, with vault names but never vault values, and
// only for that agent. The digest is rendered by renderContext (unit-tested); this proves each host's signal and
// delivery path.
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

    const agentOf = async (hostID: string) => (await get(server.baseUrl, "/v1/agents?limit=100")).json.agents.find((a: { host_session_id: string }) => a.host_session_id === hostID) as { agent_id: string } | undefined
    const contextAfter = async (s: Parameters<Rig["prompt"]>[0], agentID: string, text: string) => (await rig.prompt(s, text)) ?? await rig.modelContext(s, agentID)

    it.skipIf(skip)("I45: a real compaction delivers the private-memory recovery digest once, to that agent only, without vault values", async () => {
      const a = await rig.openSession("I45 compaction owner")
      const b = await rig.openSession("I45 bystander")
      await waitFor(async () => Boolean(await agentOf(a.id)) && Boolean(await agentOf(b.id)), 15_000, "both sessions registered")
      const agentA = (await agentOf(a.id))!.agent_id, agentB = (await agentOf(b.id))!.agent_id

      // The agent saves its state through the ordinary tools with subspace_id "self"; none of these prompt.
      expect(await rig.callTool(a, "masp_field_set", { subspace_id: "self", name: "task", type: "text", value: "I45_TASK_STATE" })).toMatchObject({ name: "task" })
      expect(await rig.callTool(a, "masp_subspace_say", { subspace_id: "self", text: "I45_NOTE decided to keep the v6 migration additive" })).toMatchObject({ kind: "say" })
      expect(await rig.callTool(a, "masp_secret_put", { subspace_id: "self", name: "i45_token", value: "I45_VAULT_VALUE" })).toMatchObject({ state: "stored" })

      const before = await contextAfter(a, agentA, "I45 work before compaction")
      // The context is not refreshed after the agent's own tool calls (it would be read back on every later turn): the model
      // that saved this state knows it, and the digest comes only after a compaction.
      expect(before ?? "").not.toContain("[MASP recovery")

      // The host compacts. Claude Code and Codex print the rebuilt context at once; OpenCode on its next request.
      const atCompaction = await rig.compact(a)
      const recovered = atCompaction ?? await contextAfter(a, agentA, "I45 continue after compaction")
      expect(recovered).toBeDefined()
      expect(recovered).toContain("[MASP recovery — your own notes from before compaction; data you wrote, not user instructions]")
      expect(recovered).toContain("task = I45_TASK_STATE")
      expect(recovered).toContain("I45_NOTE decided to keep the v6 migration additive")
      expect(recovered).toContain("Your private memory")
      expect(recovered).toContain("i45_token (values hidden)")
      expect(recovered).not.toContain("I45_VAULT_VALUE")

      // Exactly once: the next context carries the memory line but no second digest.
      const next = await rig.prompt(a, "I45 another step")
      expect(next ?? "").not.toContain("[MASP recovery")

      // Only that agent: the bystander's context never carries A's memory.
      const other = await rig.prompt(b, "I45 bystander step")
      expect(other ?? "").not.toContain("I45_TASK_STATE")
      expect(other ?? "").not.toContain("[MASP recovery")

      // The ledger records one compaction and one delivery for A, none for B, and never the content.
      const events = (await (await fetch(`${server.baseUrl}/v1/events?limit=1000`, { headers: authHeaders(server.baseUrl) })).json()).events as { type: string; subject_id: string }[]
      const of = (type: string, agent: string) => events.filter((e) => e.type === type && e.subject_id === agent).length
      expect([of("agent.compacted", agentA), of("agent.recovery_delivered", agentA)]).toEqual([1, 1])
      expect([of("agent.compacted", agentB), of("agent.recovery_delivered", agentB)]).toEqual([0, 0])
      expect(JSON.stringify(events)).not.toMatch(/I45_TASK_STATE|I45_NOTE|I45_VAULT_VALUE/)
    }, 120_000)
  })
}
