import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { harnesses, type HostSession, type Rig } from "../harness/index.js"
import { get, startServer, waitFor, type RunningServer } from "../helpers/server.js"
import { addHostConnector, hostFilesEnv, type FakeConnector } from "../helpers/host-connector.js"

// LLD 15 §6.10 and §6.12 on all three hosts: one connector is one listing, any Agent may update it in place once the new
// setup comes up and breaks no call in use, and the catalog does not fill with dead copies. Exact versions, downgrades,
// unpinned copies and roll-back need a published package or a crashing release, so they are proved by the shareKind and
// validateUpdate unit tests and by I78.
const SECOND_PROGRAM = join(process.cwd(), "test-integration", "helpers", "fake-connector-b.mjs")
const available = harnesses.filter((h) => h.available())
for (const [i, sharer] of available.entries()) {
  const user = available[(i + 1) % available.length]!
  describe.skipIf(user === sharer)(`[${sharer.platform} shares, ${user.platform} also has it]`, () => {
    let server: RunningServer
    let own: Rig, other: Rig
    const p = sharer.platform.replace("-", "_")
    const name = `i80_${p}`
    let toolsFile = ""
    const base = (key: string): FakeConnector => ({ name, tools: [], args: [`--tools-file=${toolsFile}`], env: { KEY: key } })

    beforeAll(async () => {
      own = await sharer.open()
      other = await user.open()
      toolsFile = join(own.home, "i80-tools.txt")
      writeFileSync(toolsFile, "search\nfail\nget_item")
      const all = () => {
        addHostConnector(sharer.platform, own.home, base("key-1"))
        // The same connector in the other host, under its own name: one machine, one catalog.
        addHostConnector(user.platform, own.home, { ...base("key-1"), name: `I80-Alias-${p}` })
        addHostConnector(sharer.platform, own.home, { ...base("key-other-account"), name: `${name}_acct` })
        addHostConnector(sharer.platform, own.home, { ...base("key-1"), name: `${name}_tgt`, args: [`--tools-file=${toolsFile}`, "--target=eu"] })
        addHostConnector(sharer.platform, own.home, { name: `${name}_solo`, tools: ["ping"], script: SECOND_PROGRAM })
      }
      all()
      server = await startServer({ env: hostFilesEnv(own.home) })
      await own.install(server.baseUrl)
      await other.install(server.baseUrl)
      all()
    }, 240_000)
    afterAll(async () => { await server?.stop(); await own?.close(); await other?.close() })

    const agentOf = async (s: HostSession) => (await get(server.baseUrl, "/v1/agents?limit=100")).json.agents.find((a: { host_session_id: string }) => a.host_session_id === s.id) as { agent_id: string; handle: string } | undefined
    const session = async (rig: Rig, title: string) => {
      const s = await rig.openSession(title, rig.projectA)
      await waitFor(async () => Boolean(await agentOf(s)), 15_000, `${title} registered`)
      return s
    }
    // After a host's file changes: one session makes MainSpace read it, and a session after that may share it.
    // Codex keeps a thread's creation time in whole seconds, so the second session starts a second later.
    const fresh = async (title: string) => { await session(own, title + " (first)"); await new Promise((r) => setTimeout(r, 1_100)); return session(own, title) }
    const listings = async () => ((await get(server.baseUrl, "/v1/connectors")).json.connectors as { name: string; state: string; revision: number; scope: string | null }[])

    it("I80: one connector, one listing; updates in place after they come up; second listings for another account or target; nothing dead left", async () => {
      // MainSpace first saw these entries at its start; Codex keeps a thread's creation time in whole seconds, so the sessions
      // start a second later, or the same second could count as before the entries were seen (TOO_NEW).
      await new Promise((r) => setTimeout(r, 1_100))
      const a = await session(own, "Sharer")
      const b = await session(other, "Other host")
      expect(await own.callTool(a, "masp_tool_share", { name })).toMatchObject({ result: "shared", connector: name })
      // The same connector from the other host, under another name, creates nothing.
      expect(await other.callTool(b, "masp_tool_share", { name: `I80-Alias-${p}` })).toMatchObject({ error: "ALREADY_SHARED", connector: name })
      // Another account (from another entry) and another target are second listings beside the first, never replacements,
      // each named after its own entry.
      expect(await own.callTool(a, "masp_tool_share", { name: `${name}_acct` })).toMatchObject({ result: "shared", connector: `${name}_acct` })
      expect(await own.callTool(a, "masp_tool_share", { name: `${name}_tgt` })).toMatchObject({ result: "shared", connector: `${name}_tgt` })
      const first = (await listings()).find((l) => l.name === name)!

      // The other host's Agent uses `search`; a tool's own errors do not count as failed connections.
      expect(String((await other.callTool(b, "masp_tool_call", { connector: name, tool: "search", arguments: {} })).text)).toContain("search:")
      for (let n = 0; n < 4; n++) await other.callTool(b, "masp_tool_call", { connector: name, tool: "fail", arguments: {} })
      expect((await listings()).find((l) => l.name === name)!.revision).toBe(first.revision)

      // A key rotated in the same host entry is an update, but not one that removes a tool in use.
      writeFileSync(toolsFile, "fail\nget_item")
      addHostConnector(sharer.platform, own.home, base("key-2"))
      const c = await fresh("Rotator")
      expect(await own.callTool(c, "masp_tool_share", { name })).toMatchObject({ error: "UPDATE_WOULD_BREAK", failed: ["tool search: removed while in use"] })
      expect((await listings()).find((l) => l.name === name)!.revision).toBe(first.revision)
      writeFileSync(toolsFile, "search\nfail\nget_item\nnew_tool")
      expect(await own.callTool(c, "masp_tool_share", { name })).toMatchObject({ result: "updated", connector: name })
      expect((await listings()).find((l) => l.name === name)!.revision).toBeGreaterThan(first.revision)
      // The open session on the other host has the new tool at its next call, with no step of its own.
      expect(String((await other.callTool(b, "masp_tool_call", { connector: name, tool: "new_tool", arguments: {} })).text)).toContain("new_tool:")

      // Taking back a listing another Agent uses is refused; one nobody else used is withdrawn, and its name stays bound.
      expect(await own.callTool(a, "masp_tool_share", { name, scope: "none" })).toMatchObject({ error: "IN_USE" })
      expect(await own.callTool(a, "masp_tool_share", { name: `${name}_solo` })).toMatchObject({ result: "shared", connector: `${name}_solo` })
      expect(await own.callTool(a, "masp_tool_share", { name: `${name}_solo`, scope: "none" })).toMatchObject({ result: "withdrawn" })
      addHostConnector(sharer.platform, own.home, { name: `${name}_solo`, tools: ["ping"], args: ["--another-program-now"] })
      const d = await fresh("Reuser")
      const reused = await own.callTool(d, "masp_tool_share", { name: `${name}_solo` })
      expect(reused.connector).not.toBe(`${name}_solo`)
      expect((await listings()).filter((l) => l.name === `${name}_solo`).map((l) => l.state)).toEqual(["withdrawn"])
    }, 240_000)
  })
}
