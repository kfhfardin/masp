import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { HANDLE_PREFIX } from "@masp/shared"
import { harnesses, normDir, type Rig } from "../harness/index.js"
import { agentSideGet, startServer, waitFor, type RunningServer } from "../helpers/server.js"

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

    // Read as the host's adapter: the title it reported reaches agent-side callers only (privacy P1).
    const rowFor = async (id: string) =>
      (await agentSideGet(server.baseUrl, "/v1/agents?limit=100", h.platform)).json.agents.find((a: { host_session_id: string }) => a.host_session_id === id)

    it.skipIf(skip)("I9: a session opened on the platform is registered live within 2 seconds", async () => {
      const started = Date.now()
      const s = await rig.openSession("I9 live session")
      await waitFor(async () => Boolean(await rowFor(s.id)), 2_000, "live registration")
      const row = await rowFor(s.id)
      expect(row).toMatchObject({
        platform: h.platform,
        kind: "thread",
        parent_agent_id: null,
        origin: "live",
        presence: "online",
        title: "I9 live session",
        host_version: expect.stringMatching(/^\d+\.\d+\.\d+/),
      })
      expect(row.handle).toMatch(new RegExp(`^@${HANDLE_PREFIX[h.platform]}-[0-9a-f]{4}$`))
      expect(normDir(row.directory)).toBe(normDir(rig.projectA))
      // The hook may deliver context after registration; measure the server's
      // committed registration time, not the completion of that later work.
      expect(row.created_at).toBeGreaterThanOrEqual(started)
      expect(row.created_at - started, `session/hook completed in ${Date.now() - started}ms`).toBeLessThan(2_000)
    })
  })
}
