import { afterAll, beforeAll, expect, it } from "vitest"
import { get, post, registerBody, startServer, type RunningServer } from "../helpers/server.js"

let server: RunningServer

beforeAll(async () => {
  server = await startServer()
})
afterAll(() => server.stop())

it("I5: a backfilled registration is recorded offline with last_seen from the host and no agent.online event", async () => {
  const body = registerBody({ host_session_id: "ses_old", origin: "backfill", host_updated_at: 1_700_000_005_000 })
  const created = await post(server.baseUrl, body)
  expect(created.status).toBe(201)

  const read = await get(server.baseUrl, `/v1/agents/${created.json.agent_id}`)
  expect(read.json).toMatchObject({ origin: "backfill", presence: "offline", last_seen: 1_700_000_005_000, first_online_at: null })

  const events = await get(server.baseUrl, `/v1/events?subject_id=${created.json.agent_id}`)
  expect(events.json.events.map((e: { type: string }) => e.type)).toEqual(["agent.registered"])
  expect(events.json.events[0].payload).toMatchObject({ origin: "backfill", alive_from: 1_700_000_000_000, last_seen: 1_700_000_005_000 })
})
