import { afterAll, beforeAll, expect, it } from "vitest"
import { findOpenCode, makeHome, removeHome, startOpenCode, type OpenCodeHome, type RunningOpenCode } from "./helpers/opencode.js"
import { get, startServer, waitFor, type RunningServer } from "./helpers/server.js"

const skip = !findOpenCode()
let server: RunningServer
let home: OpenCodeHome
let oc: RunningOpenCode

beforeAll(async () => {
  if (skip) return
  server = await startServer()
  home = makeHome()
  home.writePluginConfig(server.baseUrl)
  oc = await startOpenCode(home)
  await oc.activateLocation()
}, 120_000)

afterAll(async () => {
  if (skip) return
  await oc.stop()
  await server.stop()
  removeHome(home)
})

const rowFor = async (sessionID: string) =>
  (await get(server.baseUrl, "/v1/agents?limit=100")).json.agents.find((a: { host_session_id: string }) => a.host_session_id === sessionID)

it.skipIf(skip)("I9: a session created in a real OpenCode is registered live within 2 seconds", async () => {
  const started = Date.now()
  const s = await oc.createSession("I9 live session")
  await waitFor(async () => Boolean(await rowFor(s.id)), 2_000, "live registration")
  const elapsed = Date.now() - started

  const row = await rowFor(s.id)
  expect(row).toMatchObject({
    platform: "opencode",
    kind: "thread",
    parent_agent_id: null,
    origin: "live",
    presence: "online",
    title: "I9 live session",
    host_version: expect.stringMatching(/^\d+\.\d+\.\d+/),
  })
  expect(row.directory.replace(/\\/g, "/").toLowerCase()).toBe(home.project.replace(/\\/g, "/").toLowerCase())
  expect(elapsed).toBeLessThan(2_000)
})
