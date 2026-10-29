import { afterAll, beforeAll, expect, it } from "vitest"
import { get, post, registerBody, startServer, type RunningServer } from "../helpers/server.js"

let server: RunningServer

beforeAll(async () => {
  server = await startServer()
})
afterAll(() => server.stop())

it("I2: a live registration returns 201 with the key once and the agent reads back online", async () => {
  const body = registerBody({ host_session_id: "ses_live1" })
  const created = await post(server.baseUrl, body)
  expect(created.status).toBe(201)
  expect(created.json).toMatchObject({ kind: "thread", parent_agent_id: null, created: true })
  expect(created.json.agent_id).toMatch(/^agt_/)
  expect(created.json.agent_key).toMatch(/^mk_/)

  const read = await get(server.baseUrl, `/v1/agents/${created.json.agent_id}`)
  expect(read.status).toBe(200)
  expect(read.json).toMatchObject({
    agent_id: created.json.agent_id,
    host_session_id: "ses_live1",
    origin: "live",
    presence: "online",
    kind: "thread",
    model: { providerID: "anthropic", id: "claude" },
  })
  expect(read.json.first_online_at).toBeGreaterThan(0)
  expect(JSON.stringify(read.json)).not.toContain("agent_key")
})
