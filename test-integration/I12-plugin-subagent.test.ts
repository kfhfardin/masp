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

it.skipIf(skip)("I12: a subagent session spawned by a parent is registered as its own Agent linked to the parent", async () => {
  const parent = await oc.createSession("parent")
  await waitFor(async () => Boolean(await rowFor(parent.id)), 5_000, "parent registration")

  const child = await oc.createSession("subagent", parent.id)
  await waitFor(async () => Boolean(await rowFor(child.id)), 5_000, "child registration")

  const parentRow = await rowFor(parent.id)
  const childRow = await rowFor(child.id)
  expect(childRow).toMatchObject({
    kind: "subagent",
    parent_agent_id: parentRow.agent_id,
    host_parent_session_id: parent.id,
    origin: "live",
    presence: "online",
  })
  expect(childRow.agent_id).not.toBe(parentRow.agent_id)
  expect(parentRow.kind).toBe("thread")
})
