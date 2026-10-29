import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { harnesses, type Rig } from "../harness/index.js"
import { get, startServer, waitFor, type RunningServer } from "../helpers/server.js"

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

    const rowFor = async (id: string) =>
      (await get(server.baseUrl, "/v1/agents?limit=100")).json.agents.find((a: { host_session_id: string }) => a.host_session_id === id)

    it.skipIf(skip)("I12: a subagent spawned by a session is registered as its own Agent linked to the parent", async () => {
      const parent = await rig.openSession("parent")
      await waitFor(async () => Boolean(await rowFor(parent.id)), 5_000, "parent registration")

      const child = await rig.spawnSubagent(parent, "subagent")
      await waitFor(async () => Boolean(await rowFor(child.id)), 5_000, "child registration")

      const parentRow = await rowFor(parent.id)
      const childRow = await rowFor(child.id)
      expect(childRow).toMatchObject({
        platform: h.platform,
        kind: "subagent",
        parent_agent_id: parentRow.agent_id,
        host_parent_session_id: parent.id,
        origin: "live",
        presence: "online",
      })
      expect(childRow.agent_id).not.toBe(parentRow.agent_id)
      expect(parentRow.kind).toBe("thread")
    })
  })
}
