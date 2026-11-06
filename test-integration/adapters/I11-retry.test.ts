import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { join } from "node:path"
import { harnesses, type Rig } from "../harness/index.js"
import { agentSideGet, freePort, get, startServer, waitFor, type RunningServer } from "../helpers/server.js"

for (const h of harnesses) {
  describe(`[${h.platform}]`, () => {
    const skip = !h.available()
    let port: number
    let rig: Rig
    let server: RunningServer | undefined

    beforeAll(async () => {
      if (skip) return
      port = await freePort()
      rig = await h.open()
      server = await startServer({ port, dataDir: join(rig.home, ".masp") })
      await rig.install(server.baseUrl)
      // Establish credentials first, then exercise an actual outage with durable adapter state.
      await server.stop()
      server = undefined
    }, 120_000)

    afterAll(async () => {
      if (skip) return
      await server?.stop()
      await rig.close()
    })

    it.skipIf(skip)("I11: a session opened while MainSpace is down is registered once MainSpace comes up", async () => {
      const s = await rig.openSession("created while down")
      await new Promise((r) => setTimeout(r, 2_500)) // the first attempt fails; the request is now pending on the adapter's side

      server = await startServer({ port, dataDir: join(rig.home, ".masp") })
      // A long-lived adapter retries on its own timer; a per-event adapter retries at its next event. One more
      // event is harmless for the first and necessary for the second, so the body is the same for both.
      await rig.act(s)
      await waitFor(
        async () => (await get(server!.baseUrl, "/v1/agents")).json.agents.some((a: { host_session_id: string }) => a.host_session_id === s.id),
        30_000,
        "registration after the server came up",
      )
      const row = (await agentSideGet(server.baseUrl, "/v1/agents", h.platform)).json.agents.find((a: { host_session_id: string }) => a.host_session_id === s.id)
      expect(row).toMatchObject({ platform: h.platform, origin: "live", presence: "online", title: "created while down" })
    }, 60_000)
  })
}
