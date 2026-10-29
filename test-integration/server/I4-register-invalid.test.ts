import { afterAll, beforeAll, expect, it } from "vitest"
import { post, registerBody, startServer, type RunningServer } from "../helpers/server.js"

let server: RunningServer

beforeAll(async () => {
  server = await startServer()
})
afterAll(() => server.stop())

it("I4: an invalid body is rejected with 400 VALIDATION and names the bad field", async () => {
  const { handle: _omit, ...missingHandle } = registerBody()
  const res = await post(server.baseUrl, missingHandle)
  expect(res.status).toBe(400)
  expect(res.json.error).toBe("VALIDATION")
  expect(res.json.issues.some((i: { path: string[] }) => i.path.join(".") === "handle")).toBe(true)
})
