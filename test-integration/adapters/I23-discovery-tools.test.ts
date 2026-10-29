import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { harnesses, type Rig } from "../harness/index.js"
import { get, startServer, waitFor, type RunningServer } from "../helpers/server.js"

// Box 2 duty D7 (LLD 05): the discovery tools through each platform's own tool path, with the caller bound to
// its session (OpenCode: the in-process tool; Claude Code: MCP with the injected agent_id).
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

    it.skipIf(skip)("I23: from a session, masp_whoami is itself, masp_agents lists the others with self marked, masp_describe changes the registry", async () => {
      const a = await rig.openSession("A")
      const b = await rig.openSession("B")
      await waitFor(async () => Boolean(await agentOf(a.id)) && Boolean(await agentOf(b.id)), 10_000, "both registered")
      const rowA = await agentOf(a.id)
      const rowB = await agentOf(b.id)

      const me = await rig.callTool(a, "masp_whoami", {})
      expect(me).toMatchObject({ agent_id: rowA.agent_id, handle: rowA.handle, platform: h.platform, self: true })

      const all = (await rig.callTool(a, "masp_agents", { active_only: true })) as { agents: { agent_id: string; self?: boolean }[]; total_active: number }
      const ids = all.agents.map((e) => e.agent_id)
      expect(ids).toEqual(expect.arrayContaining([rowA.agent_id, rowB.agent_id]))
      expect(all.agents.find((e) => e.agent_id === rowA.agent_id)!.self).toBe(true)
      expect(all.agents.find((e) => e.agent_id === rowB.agent_id)!.self).toBeFalsy()
      expect(JSON.stringify(all)).not.toContain("agent_key")

      const described = await rig.callTool(a, "masp_describe", { handle: "@auth-lead", summary: "owning the OAuth rewrite" })
      expect(described).toMatchObject({ agent_id: rowA.agent_id, handle: "@auth-lead", summary: "owning the OAuth rewrite" })
      expect(await agentOf(a.id)).toMatchObject({ handle: "@auth-lead", summary: "owning the OAuth rewrite" })

      const taken = await rig.callTool(b, "masp_describe", { handle: "@auth-lead" })
      expect(taken).toMatchObject({ error: "HANDLE_TAKEN", by: rowA.agent_id })
      expect((await agentOf(b.id)).handle).toBe(rowB.handle)

      const events = (await get(server.baseUrl, "/v1/events?type=agent.described")).json.events
      expect(events).toHaveLength(1)
      expect(events[0].actor).toBe(rowA.agent_id)
    }, 90_000)
  })
}
