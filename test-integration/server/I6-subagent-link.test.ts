import { afterAll, beforeAll, expect, it } from "vitest"
import { get, post, registerBody, startServer, type RunningServer } from "../helpers/server.js"

let server: RunningServer

beforeAll(async () => {
  server = await startServer()
})
afterAll(() => server.stop())

it("I6a: a subagent registered after its parent is linked immediately", async () => {
  const parent = await post(server.baseUrl, registerBody({ host_session_id: "ses_p1" }))
  const child = await post(server.baseUrl, registerBody({ host_session_id: "ses_c1", host_parent_session_id: "ses_p1" }))
  expect(child.status).toBe(201)
  expect(child.json).toMatchObject({ kind: "subagent", parent_agent_id: parent.json.agent_id })
  expect(child.json.agent_key).not.toBe(parent.json.agent_key)
})

it("I6b: a subagent registered before its parent is linked when the parent arrives, with agent.parent_linked", async () => {
  const child = await post(server.baseUrl, registerBody({ host_session_id: "ses_c2", host_parent_session_id: "ses_p2" }))
  expect(child.json).toMatchObject({ kind: "subagent", parent_agent_id: null })

  const parent = await post(server.baseUrl, registerBody({ host_session_id: "ses_p2" }))
  const read = await get(server.baseUrl, `/v1/agents/${child.json.agent_id}`)
  expect(read.json.parent_agent_id).toBe(parent.json.agent_id)

  const events = await get(server.baseUrl, `/v1/events?type=agent.parent_linked&subject_id=${child.json.agent_id}`)
  expect(events.json.events).toHaveLength(1)
  expect(events.json.events[0].payload).toEqual({ parent_agent_id: parent.json.agent_id })
})
