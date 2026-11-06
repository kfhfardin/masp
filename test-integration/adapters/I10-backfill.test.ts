import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { harnesses, type HostSession, type Rig } from "../harness/index.js"
import { agentSideGet, get, startServer, waitFor, type RunningServer } from "../helpers/server.js"

for (const h of harnesses) {
  describe(`[${h.platform}]`, () => {
    const skip = !h.available()
    let server: RunningServer
    let rig: Rig
    let seeded: HostSession[] = []

    beforeAll(async () => {
      if (skip) return
      server = await startServer()
      rig = await h.open()
      // Five sessions exist before the adapter is installed.
      seeded = await rig.seed([1, 2, 3, 4, 5].map((i) => ({ title: `history ${i}` })))
      await rig.install(server.baseUrl)
    }, 120_000)

    afterAll(async () => {
      if (skip) return
      await server.stop()
      await rig.close()
    })

    it.skipIf(skip)("I10: sessions that existed before the adapter was installed are backfilled, oldest first", async () => {
      await waitFor(
        async () => (await get(server.baseUrl, "/v1/agents?origin=backfill&limit=100")).json.agents.length >= 5,
        30_000,
        "backfill of the five seeded sessions",
      )
      // As the host's adapter: titles reach agent-side callers only (privacy P1).
      const agents = (await agentSideGet(server.baseUrl, "/v1/agents?limit=100", h.platform)).json.agents as {
        agent_id: string; host_session_id: string; platform: string; origin: string; presence: string; created_at: number; host_created_at: number; title: string
      }[]
      const ids = seeded.map((s) => s.id)
      const rows = agents.filter((a) => ids.includes(a.host_session_id))

      expect(rows).toHaveLength(5)
      expect(rows.every((a) => a.platform === h.platform && a.origin === "backfill")).toBe(true)
      // Presence is derived from last_seen, which backfill takes from the platform's own last-update time: these
      // sessions were seeded seconds ago, so they read online, but they were never *seen* alive: no agent.online.
      expect(rows.every((a) => a.presence === "online")).toBe(true)
      for (const a of rows) {
        const events = (await get(server.baseUrl, `/v1/events?subject_id=${a.agent_id}`)).json.events as { type: string }[]
        expect(events.map((e) => e.type)).toEqual(["agent.registered"])
      }
      expect(rows.map((a) => a.title).sort()).toEqual(["history 1", "history 2", "history 3", "history 4", "history 5"])

      // Registered in the order the sessions were opened: ascending host_created_at implies ascending created_at.
      for (const earlier of rows) for (const later of rows) {
        if (earlier.host_created_at < later.host_created_at) expect(earlier.created_at).toBeLessThanOrEqual(later.created_at)
      }
    })
  })
}
