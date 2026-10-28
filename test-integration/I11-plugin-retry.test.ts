import { afterAll, beforeAll, expect, it } from "vitest"
import { findOpenCode, makeHome, removeHome, startOpenCode, type OpenCodeHome, type RunningOpenCode } from "./helpers/opencode.js"
import { freePort, get, startServer, waitFor, type RunningServer } from "./helpers/server.js"

const skip = !findOpenCode()
let port: number
let home: OpenCodeHome
let oc: RunningOpenCode
let server: RunningServer | undefined

beforeAll(async () => {
  if (skip) return
  port = await freePort()
  home = makeHome()
  home.writePluginConfig(`http://127.0.0.1:${port}`) // nothing is listening there yet
  oc = await startOpenCode(home)
  await oc.activateLocation()
}, 120_000)

afterAll(async () => {
  if (skip) return
  await oc.stop()
  await server?.stop()
  removeHome(home)
})

it.skipIf(skip)("I11: a session created while MainSpace is down is registered once MainSpace comes up", async () => {
  const s = await oc.createSession("created while down")
  await new Promise((r) => setTimeout(r, 2_500)) // let the first attempt fail and the first backoff elapse

  server = await startServer({ port })
  await waitFor(
    async () => (await get(server!.baseUrl, "/v1/agents")).json.agents.some((a: { host_session_id: string }) => a.host_session_id === s.id),
    30_000,
    "registration after the server came up",
  )
  const row = (await get(server.baseUrl, "/v1/agents")).json.agents.find((a: { host_session_id: string }) => a.host_session_id === s.id)
  expect(row).toMatchObject({ origin: "live", presence: "online", title: "created while down" })
}, 60_000)
