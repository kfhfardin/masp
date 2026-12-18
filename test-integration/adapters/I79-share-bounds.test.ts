import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { harnesses, type HostSession, type Rig } from "../harness/index.js"
import { authHeaders, get, registrationHeaders, startServer, waitFor, type RunningServer } from "../helpers/server.js"
import { addHostConnector, addProjectConnector, hostFilesEnv } from "../helpers/host-connector.js"

// LLD 15 §6.8 and §8.1: a share goes through at once, with no user step, and each bound that replaces a human holds on
// every host: an unknown name, a request that tries to carry its own definition, an entry the host has not accepted, a
// repository's entry asked for more than its space, an entry written during the session, a variable the host's
// environment lacks, a connector that does not come up, and the hourly limit. Every request is recorded with its Agent.
for (const h of harnesses) {
  describe.skipIf(!h.available())(`[${h.platform}]`, () => {
    let server: RunningServer
    let rig: Rig
    const p = h.platform.replace("-", "_")
    const fixtures = () => {
      addHostConnector(h.platform, rig.home, { name: `i79_ok_${p}`, tools: ["ping"] })
      addHostConnector(h.platform, rig.home, { name: `i79_var_${p}`, tools: ["ping"], envVar: { name: "TOKEN", from: "I79_NOT_SET_ANYWHERE" } })
      addHostConnector(h.platform, rig.home, { name: `i79_down_${p}`, tools: ["ping"], args: ["--fail"] })
    }

    beforeAll(async () => {
      rig = await h.open()
      fixtures()
      if (h.platform !== "codex") {
        addProjectConnector(h.platform, rig.projectA, { name: `i79_repo_${p}`, tools: ["ping"], args: ["--repo"] }, true)
        if (h.platform === "claude-code") addProjectConnector(h.platform, rig.projectA, { name: `i79_pending_${p}`, tools: ["ping"], args: ["--pending"] }, false)
      }
      server = await startServer({ env: hostFilesEnv(rig.home) })
      await rig.install(server.baseUrl)
      fixtures()
    }, 240_000)
    afterAll(async () => { await server?.stop(); await rig?.close() })

    const agentOf = async (s: HostSession) => (await get(server.baseUrl, "/v1/agents?limit=100")).json.agents.find((a: { host_session_id: string }) => a.host_session_id === s.id) as { agent_id: string; handle: string } | undefined
    const opened = async (title: string) => {
      const s = await rig.openSession(title, rig.projectA)
      await waitFor(async () => Boolean(await agentOf(s)), 15_000, `${title} registered`)
      return s
    }

    it("I79: a share goes through at once, and every bound that replaces a human holds", async () => {
      // MainSpace first saw these entries at its start; Codex keeps a thread's creation time in whole seconds, so the sessions
      // start a second later, or the same second could count as before the entries were seen (TOO_NEW), as in I80.
      await new Promise((r) => setTimeout(r, 1_100))
      // The first session in the project makes MainSpace read the project's files; a later session may share from them.
      const first = await opened("First")
      // MainSpace scans a project when one of its sessions registers, or every five minutes, or at a share. On Linux CI the
      // registration scan did not always see the repository's entry in time (2026-12-15, and 2026-12-18 even after waiting
      // for it), so the first session asks to share it: that request records the sighting and is refused as too new, since
      // it was first seen after that session started. The sharer starts a second later.
      if (h.platform !== "codex") expect(await rig.callTool(first, "masp_tool_share", { name: `i79_repo_${p}` })).toMatchObject({ error: "TOO_NEW" })
      await new Promise((r) => setTimeout(r, 1_100))
      const s = await opened("Sharer")
      const share = (input: Record<string, unknown>) => rig.callTool(s, "masp_tool_share", input)

      expect(await share({ name: `i79_ok_${p}` })).toMatchObject({ result: "shared", connector: `i79_ok_${p}` })
      expect(await share({ name: "i79_nothing_here" })).toMatchObject({ error: "NOT_REGISTERED" })
      // A request cannot carry what to run: the extra field is refused or ignored, and nothing is made from it.
      const carried = await share({ name: "i79_injected", command: process.execPath, args: ["-e", "1"] })
      expect(carried.error).toEqual(expect.stringMatching(/^(VALIDATION|NOT_REGISTERED)$/))
      expect(await share({ name: `i79_var_${p}` })).toMatchObject({ error: "VALUE_UNRESOLVED" })
      expect(await share({ name: `i79_down_${p}` })).toMatchObject({ error: "CONNECTOR_UNAVAILABLE" })

      // Written during this session: refused until a session that started after it.
      addHostConnector(h.platform, rig.home, { name: `i79_new_${p}`, tools: ["ping"], args: ["--new"] })
      expect(await share({ name: `i79_new_${p}` })).toMatchObject({ error: "TOO_NEW" })

      if (h.platform !== "codex") {
        // A repository's own entry: its space only, then and afterwards.
        expect(await share({ name: `i79_repo_${p}`, scope: "all" })).toMatchObject({ error: "SCOPE_NOT_ALLOWED" })
        expect(await share({ name: `i79_repo_${p}` })).toMatchObject({ result: "shared", scope: expect.stringMatching(/^space\//) })
        expect(await share({ name: `i79_repo_${p}`, scope: "host" })).toMatchObject({ error: "SCOPE_NOT_ALLOWED" })
      }
      if (h.platform === "claude-code") expect(await share({ name: `i79_pending_${p}` })).toMatchObject({ error: "NOT_ACCEPTED_BY_HOST" })

      // The hourly limit: ten requests per Agent, refused ones included.
      let limited = false
      for (let i = 0; i < 12 && !limited; i++) limited = (await share({ name: "i79_nothing_here" })).error === "SHARE_LIMIT"
      expect(limited).toBe(true)

      // Every request is on record with its Agent; nothing was ever asked of a person.
      const me = (await agentOf(s))!.handle
      const firstHandle = (await agentOf(first))!.handle
      const all = (await get(server.baseUrl, "/v1/connectors/shares?since=1h")).json.shares as { handle: string | null; result: string }[]
      expect(all.filter((r) => r.handle === firstHandle).map((r) => r.result)).toEqual(h.platform !== "codex" ? ["TOO_NEW"] : [])
      const shares = all.filter((r) => r.handle !== firstHandle)
      expect(shares.every((r) => r.handle === me)).toBe(true)
      expect(new Set(shares.map((r) => r.result))).toEqual(new Set(["shared", "NOT_REGISTERED", "VALUE_UNRESOLVED", "CONNECTOR_UNAVAILABLE", "TOO_NEW", "SHARE_LIMIT",
        ...(carried.error === "NOT_REGISTERED" ? [] : []),
        ...(h.platform !== "codex" ? ["SCOPE_NOT_ALLOWED"] : []), ...(h.platform === "claude-code" ? ["NOT_ACCEPTED_BY_HOST"] : [])]))
      expect(await rig.consentPrompts(s)).toEqual([])

      // The user is told: this host's adapter lists what its Agents shared, for the local notice (never the refused ones).
      const notices = await (await fetch(server.baseUrl + "/v1/connectors/notices?platform=" + h.platform, { headers: registrationHeaders(server.baseUrl, h.platform) })).json() as { shares: { handle: string; result: string; name: string }[] }
      expect(notices.shares.map((n) => `${n.handle}:${n.result}:${n.name}`)).toContain(`${me}:shared:i79_ok_${p}`)
      expect(notices.shares.every((n) => ["shared", "updated", "widened", "narrowed", "withdrawn"].includes(n.result))).toBe(true)
      expect((await fetch(server.baseUrl + "/v1/connectors/notices?platform=" + h.platform, { headers: authHeaders(server.baseUrl) })).status).toBe(403)
    }, 240_000)
  })
}
