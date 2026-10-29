import { afterAll, beforeAll, expect, it } from "vitest"
import { findOpenCode, makeHome, removeHome, startOpenCode, type OpenCodeHome, type RunningOpenCode } from "../helpers/opencode.js"
import { get, startCountingProxy, startServer, waitFor, type RunningServer } from "../helpers/server.js"

const skip = !findOpenCode()
let server: RunningServer
let proxy: Awaited<ReturnType<typeof startCountingProxy>>
let home: OpenCodeHome
let oc: RunningOpenCode

beforeAll(async () => {
  if (skip) return
  server = await startServer()
  proxy = await startCountingProxy(server.baseUrl)
  home = makeHome()
  home.writePluginConfig(proxy.url)
  oc = await startOpenCode(home)
  await oc.activateLocation(home.project)
  await oc.activateLocation(home.project2) // two plugin instances, both receiving every event
}, 120_000)

afterAll(async () => {
  if (skip) return
  await oc.stop()
  await proxy.stop()
  await server.stop()
  removeHome(home)
})

const rowFor = async (sessionID: string) =>
  (await get(server.baseUrl, "/v1/agents?limit=100")).json.agents.find((a: { host_session_id: string }) => a.host_session_id === sessionID)

it.skipIf(skip)("I14a: with two activated locations, one new session produces exactly one registration call", async () => {
  const before = proxy.posts()
  const s = await oc.createSession("in project A", undefined, home.project)
  await waitFor(async () => Boolean(await rowFor(s.id)), 5_000, "registration")
  await new Promise((r) => setTimeout(r, 1_500)) // give a second instance time to duplicate, if it were going to
  expect(proxy.posts() - before).toBe(1)
})

it.skipIf(skip)("I14b: after the plugin is removed from config, a new session produces no registration call", async () => {
  home.writeEmptyConfig()
  await oc.waitForPluginGone(home.project)
  await oc.waitForPluginGone(home.project2)

  const before = proxy.posts()
  await oc.createSession("after unload", undefined, home.project)
  await new Promise((r) => setTimeout(r, 3_000))
  expect(proxy.posts() - before).toBe(0)
}, 90_000)
