import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { harnesses, type Rig } from "../harness/index.js"
import { agentSideGet, get, startServer, waitFor, type RunningServer } from "../helpers/server.js"

interface Agent { agent_id: string; host_session_id: string; title: string | null; presence: string; last_seen: number }

for (const h of harnesses) {
  describe(`[${h.platform}]`, () => {
    const skip = !h.available()
    let server: RunningServer
    let rig: Rig

    beforeAll(async () => {
      if (skip) return
      // Three-second active window, so "went quiet" is observable inside one test.
      server = await startServer({ env: { MASP_ACTIVE_WINDOW_MIN: "0.05" } })
      rig = await h.open()
      await rig.install(server.baseUrl)
    }, 120_000)

    afterAll(async () => {
      if (skip) return
      await server.stop()
      await rig.close()
    })

    it.skipIf(skip)("I18: a quiet session reads offline; activity reported by the adapter brings it back online with its title", async () => {
      const s = await rig.openSession("")
      const find = async () => ((await get(server.baseUrl, "/v1/agents?origin=live")).json.agents as Agent[]).find((a) => a.host_session_id === s.id)
      await waitFor(async () => (await find()) !== undefined, 30_000, "live registration")
      const agent = (await find())!
      expect(agent.presence).toBe("online")
      const byId = async () => (await get(server.baseUrl, `/v1/agents/${agent.agent_id}`)).json as Agent
      const online = async () => (await get(server.baseUrl, `/v1/events?type=agent.online&subject_id=${agent.agent_id}`)).json.events as { actor: string; payload: { via?: string } }[]

      await waitFor(async () => (await byId()).presence === "offline", 10_000, "the session to go quiet")
      expect(await online()).toHaveLength(1)   // the live registration only

      await rig.act(s)
      await waitFor(async () => (await byId()).presence === "online", 10_000, "the activity report to arrive")
      const back = await byId()
      expect(back.last_seen).toBeGreaterThan(agent.last_seen)
      const events = await online()
      expect(events).toHaveLength(2)
      expect(events[1]!.actor).toBe(agent.agent_id)
      expect(events[1]!.payload.via).toBe("activity")

      await rig.rename(s, "Named after its first exchange")
      // Agent-side callers follow the title; the owner never sees it (privacy P1).
      const titleFor = async () => ((await agentSideGet(server.baseUrl, `/v1/agents/${agent.agent_id}`, h.platform)).json as Agent).title
      await waitFor(async () => (await titleFor()) === "Named after its first exchange", 10_000, "the title to follow")
      expect((await byId()).title).toBeNull()

      const { agents } = (await get(server.baseUrl, "/v1/agents?limit=1")).json as { agents: Agent[] }
      expect(agents[0]!.agent_id).toBe(agent.agent_id)   // last used first
    })
  })
}
