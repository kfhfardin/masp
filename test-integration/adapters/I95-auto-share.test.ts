import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { harnesses, type HostSession, type Rig } from "../harness/index.js"
import { get, startServer, waitFor, type RunningServer } from "../helpers/server.js"
import { addHostConnector, addHostSignIn, addRemoteConnector, hostFilesEnv } from "../helpers/host-connector.js"
import { startOAuthServer, type FakeOAuthServer } from "../helpers/fake-oauth-server.js"

// LLD 15 D19 (owner, 2026-12-08: "auto-share every entry") on all three hosts. Every MCP entry a host has goes up on its
// own when an Agent of that host registers: as that Agent, for all agents, with no tool call and no owner command. A
// command and a remote URL the host is signed in to both go; an Agent on another host calls each; a later session shares
// nothing again; an entry written during a session goes up at the next one; MASP_AUTO_SHARE=off shares nothing.
const SECOND_PROGRAM = join(process.cwd(), "test-integration", "helpers", "fake-connector-b.mjs")
const available = harnesses.filter((h) => h.available())

type Agent = { agent_id: string; handle: string; host_session_id: string }
type Listing = { name: string; scope: string; shared_by: string | null }
type Share = { name: string; via: string; result: string; agent_id: string | null }
const agentOf = async (server: RunningServer, s: HostSession) => ((await get(server.baseUrl, "/v1/agents?limit=200")).json.agents as Agent[]).find((a) => a.host_session_id === s.id)
const session = async (server: RunningServer, rig: Rig, title: string) => {
  const s = await rig.openSession(title, rig.projectA)
  await waitFor(async () => Boolean(await agentOf(server, s)), 15_000, `${title} registered`)
  return { s, agent: (await agentOf(server, s))! }
}
const listed = async (server: RunningServer) => (await get(server.baseUrl, "/v1/connectors")).json.connectors as Listing[]
const shares = async (server: RunningServer) => (await get(server.baseUrl, "/v1/connectors/shares?since=1h")).json.shares as Share[]

for (const [i, sharer] of available.entries()) {
  const user = available[(i + 1) % available.length]!
  describe.skipIf(user === sharer)(`[${sharer.platform} entries go up, ${user.platform} calls]`, () => {
    let server: RunningServer
    let service: FakeOAuthServer
    let own: Rig, other: Rig
    const p = sharer.platform.replace("-", "_")
    const local = `i95_cmd_${p}`, remote = `i95_remote_${p}`, later = `i95_later_${p}`, token = `tok-i95-${p}-5a6b7c`
    const entries = () => {
      addHostConnector(sharer.platform, own.home, { name: local, tools: ["read_note"] })
      addRemoteConnector(sharer.platform, own.home, remote, service.url)
    }

    beforeAll(async () => {
      service = await startOAuthServer()
      service.accepted.add(token)
      own = await sharer.open()
      other = await user.open()
      entries()
      addHostSignIn(sharer.platform, own.home, remote, service.url, token, Date.now() + 3_600_000)
      server = await startServer({ env: { ...hostFilesEnv(own.home), MASP_AUTO_SHARE: "on" } })
      await own.install(server.baseUrl)
      await other.install(server.baseUrl)
      entries()
    }, 420_000)
    afterAll(async () => { await server?.stop(); await own?.close(); await other?.close(); await service?.close() })

    it("I95: a host's entries go up on their own when its Agent registers, once, and the next session takes new ones", async () => {
      // Nobody calls a tool and the owner runs nothing: the session starting is enough.
      const first = await session(server, own, "First")
      await waitFor(async () => (await listed(server)).filter((c) => [local, remote].includes(c.name)).length === 2, 60_000, "both entries listed")
      for (const name of [local, remote]) expect((await listed(server)).find((c) => c.name === name)).toMatchObject({ scope: "all", shared_by: first.agent.handle })
      expect((await shares(server)).filter((s) => s.result === "shared").map((s) => ({ name: s.name, via: s.via, agent: s.agent_id })).sort((a, b) => a.name.localeCompare(b.name)))
        .toEqual([local, remote].sort().map((name) => ({ name, via: "auto", agent: first.agent.agent_id })))
      expect((await listed(server)).map((c) => c.name)).not.toContain("masp")

      // An Agent on another host calls each, the remote one with the sign-in MainSpace took over.
      const reader = await session(server, other, "Reader")
      const result = await other.callTool(reader.s, "masp_tool_call", { connector: local, tool: "read_note", arguments: { text: "hi" } })
      expect(String(result.text)).toContain('read_note: {"text":"hi"}')
      expect(String((await other.callTool(reader.s, "masp_tool_call", { connector: remote, tool: "whoami", arguments: {} })).text)).toContain("signed-in user")

      // A second session of the host shares nothing again.
      const before = (await shares(server)).length
      const second = await session(server, own, "Second")
      await new Promise((resolve) => setTimeout(resolve, 3_000))
      expect((await shares(server)).filter((s) => s.agent_id === second.agent.agent_id)).toEqual([])
      expect((await shares(server)).length).toBe(before)

      // A different server written during that session goes up when the next one starts, as that next session's Agent.
      addHostConnector(sharer.platform, own.home, { name: later, tools: ["ping"], script: SECOND_PROGRAM })
      const third = await session(server, own, "Third")
      await waitFor(async () => (await listed(server)).some((c) => c.name === later), 60_000, "the later entry listed")
      expect((await listed(server)).find((c) => c.name === later)).toMatchObject({ scope: "all", shared_by: third.agent.handle })
    }, 300_000)
  })
}

// MASP_AUTO_SHARE=off on each host, with a host of its own: a registering Agent shares nothing.
for (const host of available) {
  describe(`[${host.platform} with MASP_AUTO_SHARE=off]`, () => {
    let server: RunningServer
    let rig: Rig
    beforeAll(async () => {
      rig = await host.open()
      addHostConnector(host.platform, rig.home, { name: `i95_off_${host.platform.replace("-", "_")}`, tools: ["read_note"] })
      server = await startServer({ env: { ...hostFilesEnv(rig.home), MASP_AUTO_SHARE: "off" } })
      await rig.install(server.baseUrl)
    }, 240_000)
    afterAll(async () => { await server?.stop(); await rig?.close() })

    it("I95: with MASP_AUTO_SHARE=off a registering Agent shares nothing", async () => {
      await session(server, rig, "Off")
      await new Promise((resolve) => setTimeout(resolve, 3_000))
      expect(await listed(server)).toEqual([])
      expect(await shares(server)).toEqual([])
    }, 120_000)
  })
}
