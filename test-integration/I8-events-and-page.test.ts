import { afterAll, beforeAll, expect, it } from "vitest"
import { get, post, registerBody, startServer, type RunningServer } from "./helpers/server.js"

let server: RunningServer
let live: string
let old: string

beforeAll(async () => {
  server = await startServer()
  live = (await post(server.baseUrl, registerBody({ host_session_id: "ses_live", handle: "@opencode-live" }))).json.agent_id
  old = (await post(server.baseUrl, registerBody({ host_session_id: "ses_hist", handle: "@opencode-hist", origin: "backfill" }))).json.agent_id
})
afterAll(() => server.stop())

const types = (r: { json: { events: { type: string }[] } }) => r.json.events.map((e) => e.type)

it("I8a: the ledger lists events in order and supports since, type, and subject_id", async () => {
  const all = await get(server.baseUrl, "/v1/events")
  expect(types(all)).toEqual(["agent.registered", "agent.online", "agent.registered"])
  expect(all.json.next_seq).toBe(3)
  expect(all.json.events[1].actor).toBe(live)

  expect(types(await get(server.baseUrl, "/v1/events?since=2"))).toEqual(["agent.registered"])
  expect(types(await get(server.baseUrl, "/v1/events?type=agent.online"))).toEqual(["agent.online"])
  expect(types(await get(server.baseUrl, `/v1/events?subject_id=${old}`))).toEqual(["agent.registered"])
})

it("I8b: the status page renders and the browser script can see both agents", async () => {
  const res = await fetch(`${server.baseUrl}/`)
  expect(res.status).toBe(200)
  expect(res.headers.get("content-type")).toMatch(/text\/html/)
  const html = await res.text()
  expect(html).toContain("<title>MainSpace</title>")
  expect(html).toContain("/v1/agents?limit=200")

  const agents = (await get(server.baseUrl, "/v1/agents?limit=200")).json.agents
  expect(agents.map((a: { handle: string }) => a.handle).sort()).toEqual(["@opencode-hist", "@opencode-live"])
})
