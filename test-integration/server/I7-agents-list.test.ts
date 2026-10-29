import { afterAll, beforeAll, expect, it } from "vitest"
import { get, post, registerBody, startServer, type RunningServer } from "../helpers/server.js"

let server: RunningServer
let ids: { a: string; b: string; c: string; d: string }

beforeAll(async () => {
  server = await startServer()
  const a = await post(server.baseUrl, registerBody({ host_session_id: "ses_a", host_created_at: 100, directory: "C:/x" }))
  const b = await post(server.baseUrl, registerBody({ host_session_id: "ses_b", host_created_at: 300, directory: "C:/x", origin: "backfill" }))
  const c = await post(server.baseUrl, registerBody({ host_session_id: "ses_c", host_created_at: 200, directory: "C:/y", host_parent_session_id: "ses_a" }))
  const d = await post(server.baseUrl, registerBody({ platform: "claude-code", host_session_id: "6f1e0c2a-0000-4000-8000-000000000001", handle: "@claude-0001", host_created_at: 50, host_updated_at: 50, directory: "C:/z", origin: "backfill" }))
  ids = { a: a.json.agent_id, b: b.json.agent_id, c: c.json.agent_id, d: d.json.agent_id }
})
afterAll(() => server.stop())

const idsOf = (r: { json: { agents: { agent_id: string }[] } }) => r.json.agents.map((x) => x.agent_id)

// Live registrations are seen now (c after a); the backfilled b and d were last seen at their stale host_updated_at
// (b's from registerBody's default, d's at 50). One platform's rows interleave with the other's by last use.
it("I7a: default listing is last-used first across platforms and never exposes the key hash", async () => {
  const r = await get(server.baseUrl, "/v1/agents")
  expect(r.status).toBe(200)
  expect(idsOf(r)).toEqual([ids.c, ids.a, ids.b, ids.d])
  expect(JSON.stringify(r.json)).not.toContain("agent_key")
})

it("I7b: each filter narrows the listing", async () => {
  expect(idsOf(await get(server.baseUrl, "/v1/agents?kind=subagent"))).toEqual([ids.c])
  expect(idsOf(await get(server.baseUrl, "/v1/agents?origin=backfill"))).toEqual([ids.b, ids.d])
  expect(idsOf(await get(server.baseUrl, "/v1/agents?presence=offline"))).toEqual([ids.b, ids.d])
  expect(idsOf(await get(server.baseUrl, "/v1/agents?directory=C:/x"))).toEqual([ids.a, ids.b])
  expect(idsOf(await get(server.baseUrl, `/v1/agents?parent_agent_id=${ids.a}`))).toEqual([ids.c])
  expect(idsOf(await get(server.baseUrl, "/v1/agents?platform=claude-code"))).toEqual([ids.d])
  expect(idsOf(await get(server.baseUrl, "/v1/agents?platform=opencode"))).toEqual([ids.c, ids.a, ids.b])
  expect(idsOf(await get(server.baseUrl, "/v1/agents?platform=cursor"))).toEqual([ids.c, ids.a, ids.b, ids.d])   // unknown value: ignored
})

it("I7c: the cursor continues where the previous page ended", async () => {
  const p1 = await get(server.baseUrl, "/v1/agents?limit=2")
  expect(idsOf(p1)).toEqual([ids.c, ids.a])
  expect(p1.json.next_cursor).toBeTruthy()
  const p2 = await get(server.baseUrl, `/v1/agents?limit=2&cursor=${encodeURIComponent(p1.json.next_cursor)}`)
  expect(idsOf(p2)).toEqual([ids.b, ids.d])
  expect(p2.json.next_cursor).toBeNull()
})

it("I7d: an unknown agent id is 404", async () => {
  const r = await get(server.baseUrl, "/v1/agents/agt_missing")
  expect(r.status).toBe(404)
  expect(r.json).toEqual({ error: "NOT_FOUND" })
})
