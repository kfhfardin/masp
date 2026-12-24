import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { harnesses, type HostSession, type Rig } from "../harness/index.js"
import { get, startServer, waitFor, type RunningServer } from "../helpers/server.js"
import { asOwner } from "../helpers/connectors.js"
import { join } from "node:path"
import { addHostConnector, hostFilesEnv } from "../helpers/host-connector.js"

const OTHER_PROGRAM = join(process.cwd(), "test-integration", "helpers", "fake-connector-b.mjs")

// LLD 15 §5: each Agent gets exactly the set its path through the tree holds (space, host, all), decided at the moment
// of each call. A share at `space` and at `host`, a widening by an Agent the listing did not cover, and the owner's `off`
// at a narrower set, with the answer changing between two calls of the same open session.
const available = harnesses.filter((h) => h.available())
for (const [i, sharer] of available.entries()) {
  const user = available[(i + 1) % available.length]!
  describe.skipIf(user === sharer)(`[${sharer.platform} shares, ${user.platform} reads]`, () => {
    let server: RunningServer
    let own: Rig, other: Rig
    const p = sharer.platform.replace("-", "_")
    const inSpace = `i76_space_${p}`, onHost = `i76_host_${p}`

    // Two different programs: one connector each (the same program twice would be one listing).
    const addBoth = () => {
      addHostConnector(sharer.platform, own.home, { name: inSpace, tools: ["ping"] })
      addHostConnector(sharer.platform, own.home, { name: onHost, tools: ["ping"], script: OTHER_PROGRAM })
    }

    beforeAll(async () => {
      own = await sharer.open()
      other = await user.open()
      addBoth()
      server = await startServer({ env: hostFilesEnv(own.home) })
      await own.install(server.baseUrl, { activate: [own.projectB] })
      await other.install(server.baseUrl)
      addBoth()
    }, 240_000)

    afterAll(async () => {
      await server?.stop()
      await own?.close()
      await other?.close()
    })

    const registered = async (s: HostSession) => waitFor(async () => (await get(server.baseUrl, "/v1/agents?limit=100")).json.agents.some((a: { host_session_id: string }) => a.host_session_id === s.id), 15_000, "registered")
    const call = (rig: Rig, s: HostSession, connector: string) => rig.callTool(s, "masp_tool_call", { connector, tool: "ping" })
    const has = async (rig: Rig, s: HostSession, connector: string) => !("error" in (await call(rig, s, connector)))

    it("I76: space, host and all decide who has a connector, at the moment of each call", async () => {
      const reader = await other.openSession("Reader", other.projectA)
      const sharing = await own.openSession("Sharer", own.projectA)
      const neighbour = await own.openSession("Same space", own.projectA)
      const elsewhere = await own.openSession("Other space", own.projectB)
      for (const s of [reader, sharing, neighbour, elsewhere]) await registered(s)

      // Shared for this space only: the Agents of the space have it; another space and another host do not.
      expect(await own.callTool(sharing, "masp_tool_share", { name: inSpace, scope: "space" })).toMatchObject({ result: "shared", scope: expect.stringMatching(/^space\//) })
      expect(await has(own, neighbour, inSpace)).toBe(true)
      expect(await has(own, elsewhere, inSpace)).toBe(false)
      expect(await call(other, reader, inSpace)).toMatchObject({ error: "CONNECTOR_NOT_AVAILABLE" })

      // An Agent the listing does not cover widens it by its catalog name; its next call has it.
      expect(await other.callTool(reader, "masp_tool_share", { name: inSpace })).toMatchObject({ connector: inSpace, result: "widened", scope: "all" })
      expect(await has(other, reader, inSpace)).toBe(true)
      expect(await has(own, elsewhere, inSpace)).toBe(true)

      // The owner hides it for the reader's host: the same open session's next call no longer has it; the sharer's does.
      const at = encodeURIComponent(`host/${user.platform}`)
      expect((await asOwner(server.baseUrl, `/v1/connectors/${inSpace}/override/${at}`, { off: true }, "PUT")).status).toBe(200)
      expect(await call(other, reader, inSpace)).toMatchObject({ error: "CONNECTOR_NOT_AVAILABLE" })
      expect(await has(own, sharing, inSpace)).toBe(true)
      expect((await asOwner(server.baseUrl, `/v1/connectors/${inSpace}/override/${at}`, { off: false }, "PUT")).status).toBe(200)
      expect(await has(other, reader, inSpace)).toBe(true)

      // Shared for this host: every Agent on it, in any space, and none on another host.
      expect(await own.callTool(sharing, "masp_tool_share", { name: onHost, scope: "host" })).toMatchObject({ result: "shared", scope: `host/${sharer.platform}` })
      expect(await has(own, elsewhere, onHost)).toBe(true)
      expect(await call(other, reader, onHost)).toMatchObject({ error: "CONNECTOR_NOT_AVAILABLE" })
      const found = await other.callTool(reader, "masp_tool_find", {}) as { children: { path: string }[] }
      expect(found.children.map((c) => c.path)).toEqual([inSpace, "rules", "skills", "secrets"])
    }, 180_000)
  })
}
