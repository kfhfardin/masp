import { afterAll, beforeAll, expect, it } from "vitest"
import { userInfo } from "node:os"
import { get, post, registerBody, startServer, type RunningServer } from "../helpers/server.js"

let server: RunningServer

beforeAll(async () => {
  server = await startServer()
  await post(server.baseUrl, registerBody({ host_session_id: "ses_p" }))
  await post(server.baseUrl, registerBody({ host_session_id: "ses_c", host_parent_session_id: "ses_p" }))
  await post(server.baseUrl, registerBody({ host_session_id: "ses_h", origin: "backfill" }))
})
afterAll(() => server.stop())

it("I15: the principal endpoint names the owner and counts their agents", async () => {
  const r = await get(server.baseUrl, "/v1/principal")
  expect(r.status).toBe(200)
  expect(r.json).toMatchObject({
    principal_id: "prn_local",
    display_name: userInfo().username,
    kind: "human",
    agents: { total: 3, online: 2, threads: 2, subagents: 1, history: 1 },
  })
  expect(r.json.created_at).toBeGreaterThan(0)
})
