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
  expect(types(all)).toEqual(["agent.registered", "agent.online", "agent.registered", "agent.registered", "agent.online"])
  expect(all.json.next_seq).toBe(5)
  expect(all.json.events[1].actor).toBe(live)
  expect(all.json.events[3].payload.platform).toBe("claude-code")

  expect(types(await get(server.baseUrl, "/v1/events?since=2"))).toEqual(["agent.registered", "agent.registered", "agent.online"])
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
  expect(html).toContain('id="subspace-post"')
  expect(html).toContain('class="secret-notice"')
  expect(html).toContain('<h2>SubSpaces</h2>')
  expect(html).toContain("/v1/dispatches?limit=200")
  expect(html).toContain('id="send-text"')
  expect(html).toContain("/dispatches\", { method: \"POST\"")

  const agents = (await get(server.baseUrl, "/v1/agents?limit=200")).json.agents
  expect(agents.map((a: { handle: string }) => a.handle).sort()).toEqual(["@claude-000a", "@opencode-hist", "@opencode-live"])

  const principal = (await get(server.baseUrl, "/v1/principal")).json
  expect(principal.agents.total).toBe(3)
  expect(principal.agents.by_platform).toEqual({ opencode: { total: 2, online: 1 }, "claude-code": { total: 1, online: 1 } })
})
