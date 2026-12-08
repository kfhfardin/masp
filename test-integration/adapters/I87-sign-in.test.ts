import { readFileSync } from "node:fs"
import Database from "better-sqlite3"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { harnesses, type HostSession, type Rig } from "../harness/index.js"
import { get, startServer, waitFor, type RunningServer } from "../helpers/server.js"
import { addHostSignIn, addRemoteConnector, hostFilesEnv } from "../helpers/host-connector.js"
import { startOAuthServer, type FakeOAuthServer } from "../helpers/fake-oauth-server.js"

// LLD 15 §6.6 on all three hosts: authentication moves with the connector. A remote connector signed in on one host only
// is shared from that host, and an Agent on another host calls it with no sign-in of its own. The token is read from the
// sharing host's own store, only at the share, only for exactly the connector's URL; a sign-in that ran out is renewed by
// reading the hosts' stores again (MainSpace never refreshes one); no token appears in an answer, a list, the ledger or a log.
const available = harnesses.filter((h) => h.available())
for (const [i, sharer] of available.entries()) {
  const user = available[(i + 1) % available.length]!
  describe.skipIf(user === sharer)(`[${sharer.platform} is signed in, ${user.platform} calls]`, () => {
    let server: RunningServer
    let service: FakeOAuthServer
    let own: Rig, other: Rig
    let output = ""
    const p = sharer.platform.replace("-", "_")
    const name = `i87_${p}`, unshared = `i87_never_${p}`
    const tokens = { first: `tok-first-${p}-a1b2c3`, renewed: `tok-renewed-${p}-d4e5f6`, otherUrl: `tok-other-url-${p}-0909`, never: `tok-never-shared-${p}-7777` }

    beforeAll(async () => {
      service = await startOAuthServer()
      own = await sharer.open()
      other = await user.open()
      const entries = () => {
        addRemoteConnector(sharer.platform, own.home, name, service.url)
        addRemoteConnector(sharer.platform, own.home, unshared, service.url.replace("/mcp", "/mcp-never"))
      }
      entries()
      server = await startServer({ env: hostFilesEnv(own.home) })
      server.proc.stdout?.on("data", (d) => { output += String(d) })
      server.proc.stderr?.on("data", (d) => { output += String(d) })
      await own.install(server.baseUrl)
      await other.install(server.baseUrl)
      entries()
    }, 240_000)
    afterAll(async () => { await server?.stop(); await own?.close(); await other?.close(); await service?.close() })

    const agentOf = async (s: HostSession) => (await get(server.baseUrl, "/v1/agents?limit=100")).json.agents.find((a: { host_session_id: string }) => a.host_session_id === s.id) as { agent_id: string } | undefined
    const session = async (rig: Rig, title: string) => {
      const s = await rig.openSession(title, rig.projectA)
      await waitFor(async () => Boolean(await agentOf(s)), 15_000, `${title} registered`)
      return s
    }

    it("I87: a host's sign-in goes with the connector it shares, for its exact URL only, and is renewed from the host", async () => {
      const a = await session(own, "Signed in")
      const b = await session(other, "Not signed in")
      const hour = Date.now() + 3_600_000

      // Nobody signed in yet: refused with the reason, nothing listed, and nothing was read in the background.
      expect(await own.callTool(a, "masp_tool_share", { name })).toMatchObject({ error: "SIGN_IN_REQUIRED" })
      expect(((await get(server.baseUrl, "/v1/connectors")).json.connectors as unknown[]).length).toBe(0)

      // The host signs in. Its store also holds a sign-in for another URL of the same service and one for a server nobody shares.
      addHostSignIn(sharer.platform, own.home, `${name}_other`, service.url + "/other", tokens.otherUrl, hour)
      addHostSignIn(sharer.platform, own.home, unshared, service.url.replace("/mcp", "/mcp-never"), tokens.never, hour)
      addHostSignIn(sharer.platform, own.home, name, service.url, tokens.first, hour)
      service.accepted.add(tokens.first)
      expect(await own.callTool(a, "masp_tool_share", { name })).toMatchObject({ result: "shared", connector: name })

      // The other host's Agent calls it with no sign-in of its own.
      expect(String((await other.callTool(b, "masp_tool_call", { connector: name, tool: "whoami", arguments: {} })).text)).toContain("signed-in user")

      // The service ends that sign-in; the signed-in host renewed its own. The next call reads the host's store again and goes through.
      service.accepted.delete(tokens.first)
      service.accepted.add(tokens.renewed)
      addHostSignIn(sharer.platform, own.home, name, service.url, tokens.renewed, hour + 60_000)
      expect(String((await other.callTool(b, "masp_tool_call", { connector: name, tool: "whoami", arguments: {} })).text)).toContain("signed-in user")

      // Ended everywhere: refused with the reason, not a broken connector, and the listing is not rolled back.
      service.accepted.clear()
      expect(await other.callTool(b, "masp_tool_call", { connector: name, tool: "whoami", arguments: {} })).toMatchObject({ error: "SIGN_IN_REQUIRED" })
      expect(((await get(server.baseUrl, "/v1/connectors")).json.connectors as { name: string; revision: number }[]).find((c) => c.name === name)?.revision).toBe(1)

      // Only the token for exactly this URL was sent; the one for another URL of the same service never was. (The hosts
      // themselves may connect to their own entries, so the unshared server's token is checked in MainSpace's store below.)
      expect(service.seen).toEqual(expect.arrayContaining([tokens.first, tokens.renewed]))
      expect(service.seen).not.toContain(tokens.otherUrl)
      // One sign-in copied, for the one connector shared, for its exact URL; nothing for the server nobody shared.
      const db = new Database(join(server.dataDir, "masp.db"), { readonly: true })
      try { expect(db.prepare("SELECT issued_for_url FROM connector_token").all()).toEqual([{ issued_for_url: service.url }]) } finally { db.close() }

      // No token in an answer, a list, the ledger or MainSpace's log.
      const everything = JSON.stringify([
        (await get(server.baseUrl, "/v1/connectors")).json, (await get(server.baseUrl, "/v1/connectors/shares?since=1h")).json,
        (await get(server.baseUrl, "/v1/connectors/inventory")).json, (await get(server.baseUrl, "/v1/events?limit=500")).json,
      ]) + output + readFileSync(join(server.dataDir, "masp.db")).toString("latin1")
      for (const token of Object.values(tokens)) expect(everything).not.toContain(token)
      expect(everything).not.toContain("refresh-never-copied")
    }, 240_000)
  })
}
