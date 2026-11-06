import { afterAll, beforeAll, expect, it } from "vitest"
import { get, post, registerBody, startServer, type RunningServer } from "../helpers/server.js"

let server: RunningServer
let live: string
let old: string

beforeAll(async () => {
  server = await startServer()
  live = (await post(server.baseUrl, registerBody({ host_session_id: "ses_live", handle: "@opencode-live" }))).json.agent_id
  old = (await post(server.baseUrl, registerBody({ host_session_id: "ses_hist", handle: "@opencode-hist", origin: "backfill" }))).json.agent_id
  await post(server.baseUrl, registerBody({ platform: "claude-code", host_session_id: "6f1e0c2a-0000-4000-8000-00000000000a", handle: "@claude-000a" }))
})
afterAll(() => server.stop())

const types = (r: { json: { events: { type: string }[] } }) => r.json.events.map((e) => e.type)

it("I8a: the ledger lists events in order and supports since, type, and subject_id", async () => {
  const all = await get(server.baseUrl, "/v1/events")
  // A live registration also provisions the Agent's self-space in the same transaction (LLD 09); history does not.
  expect(types(all)).toEqual(["agent.registered", "agent.online", "subspace.opened", "agent.registered", "agent.registered", "agent.online", "subspace.opened"])
  expect(all.json.next_seq).toBe(7)
  expect(all.json.events[1].actor).toBe(live)
  expect(all.json.events[2]).toMatchObject({ actor: live, payload: { kind: "self" } })
  expect(all.json.events[4].payload.platform).toBe("claude-code")

  expect(types(await get(server.baseUrl, "/v1/events?since=3"))).toEqual(["agent.registered", "agent.registered", "agent.online", "subspace.opened"])
  expect(types(await get(server.baseUrl, "/v1/events?type=agent.online"))).toEqual(["agent.online", "agent.online"])
  expect(types(await get(server.baseUrl, `/v1/events?subject_id=${old}`))).toEqual(["agent.registered"])
})

it("I8b: the status page renders with the platform facet and the browser script can see every agent", async () => {
  const res = await fetch(`${server.baseUrl}/`)
  expect(res.status).toBe(200)
  expect(res.headers.get("content-type")).toMatch(/text\/html/)
  const html = await res.text()
  expect(html).toContain("<title>MainSpace</title>")
  expect(html).toContain("/v1/agents?limit=200")
  expect(html).toContain('id="platform"')
  expect(html).toContain('"claude-code": "Claude Code"')
  // Box 2 and Box 6 Part 1 views: the active table, the Dispatches view, the Send box in the detail panel.
  expect(html).toContain('id="active"')
  expect(html).toContain('id="view-dispatches"')
  expect(html).toContain('id="view-subspaces"')
  // LLD 09 §15: rooms are metadata only for the owner; no composer, thread or shared-file reveal.
  expect(html).toContain('id="subspace-members"')
  expect(html).toContain("Room content is private to its member agents")
  expect(html).not.toContain('id="subspace-post"')
  expect(html).not.toContain("/files/reveal")
  expect(html).toContain('<h2>SubSpaces</h2>')
  expect(html).toContain("/v1/dispatches?limit=200")
  expect(html).toContain('id="send-text"')
  expect(html).toContain("/dispatches\", { method: \"POST\"")

  // Privacy P1 and the Agent's own header: the page shows the title and summary an Agent set itself (masp_describe); the
  // owner's API it reads never carries a host session title, so none can reach the page.
  expect(html).not.toContain("<th>Title</th>")
  expect(html).not.toContain("<th>Says</th>")
  expect(html).toContain("<th>Working on</th>")
  expect(html).toContain("not set by the agent")
  expect(html).toContain('placeholder="Search handle, title, summary, directory, id"')

  const agents = (await get(server.baseUrl, "/v1/agents?limit=200")).json.agents
  expect(agents.map((a: { handle: string }) => a.handle).sort()).toEqual(["@claude-000a", "@opencode-hist", "@opencode-live"])
  expect(agents.every((a: { title: string | null }) => a.title === null)).toBe(true)          // registerBody sends a host title

  const principal = (await get(server.baseUrl, "/v1/principal")).json
  expect(principal.agents.total).toBe(3)
  expect(principal.agents.by_platform).toEqual({ opencode: { total: 2, online: 1 }, "claude-code": { total: 1, online: 1 } })
})
