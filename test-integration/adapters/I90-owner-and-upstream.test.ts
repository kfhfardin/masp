import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { harnesses, type HostSession, type Rig } from "../harness/index.js"
import { get, startServer, waitFor, type RunningServer } from "../helpers/server.js"
import { asOwner } from "../helpers/connectors.js"
import { addHostConnector, hostFilesEnv } from "../helpers/host-connector.js"

// LLD 15 §8.1 (D15 to D17) on all three hosts: the owner's off stops the connector and holds against a new share from any
// host; with no restriction set every covered Agent calls it, and a restriction the user sets is refused as
// RESTRICTED_BY_USER; a tool the host itself denies is denied through MASP; a tool that appears upstream after the share
// is callable at the next call, with no accept step, and the change is on record.
const available = harnesses.filter((h) => h.available())
for (const [i, sharer] of available.entries()) {
  const user = available[(i + 1) % available.length]!
  describe.skipIf(user === sharer)(`[${sharer.platform} shares, ${user.platform} calls]`, () => {
    let server: RunningServer
    let own: Rig, other: Rig
    const name = `i90_${sharer.platform.replace("-", "_")}`
    let toolsFile = ""

    beforeAll(async () => {
      own = await sharer.open()
      other = await user.open()
      toolsFile = join(own.home, "i90-tools.txt")
      writeFileSync(toolsFile, "read\ndelete_all")
      const all = () => {
        addHostConnector(sharer.platform, own.home, { name, tools: [], args: [`--tools-file=${toolsFile}`], denied: ["delete_all"] })
        // The other host has the same connector under its own name, so it could try to share it again.
        addHostConnector(user.platform, own.home, { name: `${name}_again`, tools: [], args: [`--tools-file=${toolsFile}`] })
      }
      all()
      server = await startServer({ env: { ...hostFilesEnv(own.home), MASP_CONNECTOR_IDLE_S: "2" } })
      await own.install(server.baseUrl)
      await other.install(server.baseUrl)
      all()
    }, 240_000)
    afterAll(async () => { await server?.stop(); await own?.close(); await other?.close() })

    const agentOf = async (s: HostSession) => (await get(server.baseUrl, "/v1/agents?limit=100")).json.agents.find((a: { host_session_id: string }) => a.host_session_id === s.id) as { agent_id: string } | undefined
    const session = async (rig: Rig, title: string) => {
      const s = await rig.openSession(title, rig.projectA)
      await waitFor(async () => Boolean(await agentOf(s)), 15_000, `${title} registered`)
      return s
    }
    const call = (s: HostSession, tool: string) => other.callTool(s, "masp_tool_call", { connector: name, tool, arguments: {} })

    it("I90: the owner's off holds, restrictions exist only where set, the host's denials travel, upstream changes flow through", async () => {
      // MainSpace first saw these entries at its start; Codex keeps a thread's creation time in whole seconds, so the sessions
      // start a second later, or the same second could count as before the entries were seen (TOO_NEW), as in I80.
      await new Promise((r) => setTimeout(r, 1_100))
      const a = await session(own, "Sharer")
      const b = await session(other, "Caller")
      expect(await own.callTool(a, "masp_tool_share", { name })).toMatchObject({ result: "shared" })

      // No restriction set: the other host's session calls it. The tool its host denies is denied through MASP too.
      expect(String((await call(b, "read")).text)).toContain("read:")
      expect(await call(b, "delete_all")).toMatchObject({ error: "TOOL_NOT_ALLOWED" })

      // A restriction the user sets for the other host: refused there, and only there.
      const set = await asOwner(server.baseUrl, "/v1/connectors/restrictions", { connector: name, platform: user.platform }, "PUT")
      expect(set.status).toBe(200)
      expect(await call(b, "read")).toMatchObject({ error: "RESTRICTED_BY_USER" })
      expect(String((await own.callTool(a, "masp_tool_call", { connector: name, tool: "read", arguments: {} })).text)).toContain("read:")
      expect((await asOwner(server.baseUrl, "/v1/connectors/restrictions", { clear: set.body.id }, "PUT")).status).toBe(200)
      expect(String((await call(b, "read")).text)).toContain("read:")

      // A tool appears upstream: once the idle copy is gone, the next call has it, with no accept step; the change is recorded.
      writeFileSync(toolsFile, "read\ndelete_all\nsummarize")
      await new Promise((r) => setTimeout(r, 4_000))
      await waitFor(async () => !("error" in (await call(b, "summarize"))), 20_000, "the new tool callable")
      const changed = (await get(server.baseUrl, "/v1/events?type=connector.tools_changed")).json.events as { payload: { added: string[] } }[]
      expect(changed.at(-1)!.payload.added).toEqual(["summarize"])

      // The owner turns it off: the next call has nothing, and a new share of it from either host is refused.
      expect((await asOwner(server.baseUrl, `/v1/connectors/${name}/off`, {})).status).toBe(200)
      expect(await call(b, "read")).toMatchObject({ error: "CONNECTOR_NOT_AVAILABLE" })
      expect(await own.callTool(a, "masp_tool_share", { name })).toMatchObject({ error: "OWNER_DISABLED" })
      expect(await other.callTool(b, "masp_tool_share", { name: `${name}_again` })).toMatchObject({ error: "OWNER_DISABLED" })
      expect(await other.consentPrompts(b)).toEqual([])
    }, 240_000)
  })
}
