import { afterAll, beforeAll, expect, it } from "vitest"
import { post, registerBody, startServer, type RunningServer } from "../helpers/server.js"

let server: RunningServer

beforeAll(async () => {
  server = await startServer()
})
afterAll(() => server.stop())

it("I3: registering the same session twice returns 200 without a key the second time", async () => {
  const body = registerBody({ host_session_id: "ses_replay" })
  const first = await post(server.baseUrl, body)
  const second = await post(server.baseUrl, body)
  expect(first.status).toBe(201)
  expect(second.status).toBe(200)
  expect(second.json).toEqual({ agent_id: first.json.agent_id, kind: "thread", parent_agent_id: null, created: false })
  expect("agent_key" in second.json).toBe(false)
})
