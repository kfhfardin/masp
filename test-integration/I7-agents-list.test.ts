import { afterAll, beforeAll, expect, it } from "vitest"
import { get, post, registerBody, startServer, type RunningServer } from "./helpers/server.js"

let server: RunningServer
let ids: { a: string; b: string; c: string }

beforeAll(async () => {
  server = await startServer()
  const a = await post(server.baseUrl, registerBody({ host_session_id: "ses_a", host_created_at: 100, directory: "C:/x" }))
  const b = await post(server.baseUrl, registerBody({ host_session_id: "ses_b", host_created_at: 300, directory: "C:/x", origin: "backfill" }))
  const c = await post(server.baseUrl, registerBody({ host_session_id: "ses_c", host_created_at: 200, directory: "C:/y", host_parent_session_id: "ses_a" }))
  ids = { a: a.json.agent_id, b: b.json.agent_id, c: c.json.agent_id }
})
afterAll(() => server.stop())

const idsOf = (r: { json: { agents: { agent_id: string }[] } }) => r.json.agents.map((x) => x.agent_id)

it("I7a: default listing is newest-opened first and never exposes the key hash", async () => {
  const r = await get(server.baseUrl, "/v1/agents")
  expect(r.status).toBe(200)
  expect(idsOf(r)).toEqual([ids.b, ids.c, ids.a])
  expect(JSON.stringify(r.json)).not.toContain("agent_key")
})

it("I7b: each filter narrows the listing", async () => {
  expect(idsOf(await get(server.baseUrl, "/v1/agents?kind=subagent"))).toEqual([ids.c])
  expect(idsOf(await get(server.baseUrl, "/v1/agents?origin=backfill"))).toEqual([ids.b])
  expect(idsOf(await get(server.baseUrl, "/v1/agents?presence=offline"))).toEqual([ids.b])
  expect(idsOf(await get(server.baseUrl, "/v1/agents?directory=C:/x"))).toEqual([ids.b, ids.a])
  expect(idsOf(await get(server.baseUrl, `/v1/agents?parent_agent_id=${ids.a}`))).toEqual([ids.c])
})

it("I7c: the cursor continues where the previous page ended", async () => {
  const p1 = await get(server.baseUrl, "/v1/agents?limit=2")
  expect(idsOf(p1)).toEqual([ids.b, ids.c])
  expect(p1.json.next_cursor).toBeTruthy()
  const p2 = await get(server.baseUrl, `/v1/agents?limit=2&cursor=${encodeURIComponent(p1.json.next_cursor)}`)
  expect(idsOf(p2)).toEqual([ids.a])
  expect(p2.json.next_cursor).toBeNull()
})

it("I7d: an unknown agent id is 404", async () => {
  const r = await get(server.baseUrl, "/v1/agents/agt_missing")
  expect(r.status).toBe(404)
  expect(r.json).toEqual({ error: "NOT_FOUND" })
})
