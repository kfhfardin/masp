import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { harnesses, normDir, type HostSession, type Rig } from "../harness/index.js"
import { get, startServer, waitFor, type RunningServer } from "../helpers/server.js"

for (const h of harnesses) {
  describe(`[${h.platform}]`, () => {
    const skip = !h.available()
    let server: RunningServer
    let rig: Rig
    let p1: HostSession, c1: HostSession, p2: HostSession

    beforeAll(async () => {
      if (skip) return
      server = await startServer()
      rig = await h.open()
      // History: a parent and its subagent in project A, one session in project B. Then install, activating A only.
      ;[p1] = await rig.seed([{ title: "A parent" }])
      ;[c1] = await rig.seed([{ title: "A child", parent: p1 }])
      ;[p2] = await rig.seed([{ title: "B session", directory: rig.projectB }])
      await rig.install(server.baseUrl)
    }, 120_000)

    afterAll(async () => {
      if (skip) return
      await server.stop()
      await rig.close()
    })

    it.skipIf(skip)("I13: backfill covers every project and links a historical child to its parent", async () => {
      await waitFor(
        async () => (await get(server.baseUrl, "/v1/agents?origin=backfill&limit=100")).json.agents.length >= 3,
        30_000,
        "backfill of the three seeded sessions",
      )
      const agents = (await get(server.baseUrl, "/v1/agents?limit=100")).json.agents as {
        agent_id: string; host_session_id: string; kind: string; parent_agent_id: string | null; directory: string; origin: string; created_at: number
      }[]
      const by = (s: HostSession) => agents.find((a) => a.host_session_id === s.id)!

      expect(by(p1)).toMatchObject({ kind: "thread", origin: "backfill" })
      expect(by(c1)).toMatchObject({ kind: "subagent", origin: "backfill", parent_agent_id: by(p1).agent_id })
      expect(by(p2)).toMatchObject({ kind: "thread", origin: "backfill" })
      expect(normDir(by(p1).directory)).toBe(normDir(rig.projectA))
      expect(normDir(by(p2).directory)).toBe(normDir(rig.projectB))
      expect(by(p1).created_at).toBeLessThanOrEqual(by(c1).created_at)

      // No agent.parent_linked was needed: the parent registered first, so the child was linked on insert.
      const linked = await get(server.baseUrl, "/v1/events?type=agent.parent_linked")
      expect(linked.json.events).toHaveLength(0)
    })
  })
}
