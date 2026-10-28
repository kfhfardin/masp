import { afterAll, beforeAll, expect, it } from "vitest"
import { findOpenCode, makeHome, removeHome, startOpenCode, type OpenCodeHome, type RunningOpenCode } from "./helpers/opencode.js"
import { get, startServer, waitFor, type RunningServer } from "./helpers/server.js"

const skip = !findOpenCode()
let server: RunningServer
let home: OpenCodeHome
let oc: RunningOpenCode
let ids: { p1: string; c1: string; p2: string }

beforeAll(async () => {
  if (skip) return
  server = await startServer()
  home = makeHome()

  // Phase 1: no plugin. A parent and its subagent in project A, one session in project B.
  const plain = await startOpenCode(home)
  const p1 = await plain.createSession("A parent", undefined, home.project)
  await new Promise((r) => setTimeout(r, 20))
  const c1 = await plain.createSession("A child", p1.id, home.project)
  await new Promise((r) => setTimeout(r, 20))
  const p2 = await plain.createSession("B session", undefined, home.project2)
  ids = { p1: p1.id, c1: c1.id, p2: p2.id }
  await plain.stop()

  // Phase 2: install the plugin, start again, activate project A only.
  home.writePluginConfig(server.baseUrl)
  oc = await startOpenCode(home)
  await oc.activateLocation(home.project)
}, 120_000)

afterAll(async () => {
  if (skip) return
  await oc.stop()
  await server.stop()
  removeHome(home)
})

it.skipIf(skip)("I13: backfill from one activated location covers every project and links the child to its parent", async () => {
  await waitFor(
    async () => (await get(server.baseUrl, "/v1/agents?origin=backfill&limit=100")).json.agents.length >= 3,
    30_000,
    "backfill of the three seeded sessions",
  )
  const agents = (await get(server.baseUrl, "/v1/agents?limit=100")).json.agents as {
    agent_id: string; host_session_id: string; kind: string; parent_agent_id: string | null; directory: string; origin: string; created_at: number
  }[]
  const by = (id: string) => agents.find((a) => a.host_session_id === id)!
  const norm = (p: string) => p.replace(/\\/g, "/").toLowerCase()

  expect(by(ids.p1)).toMatchObject({ kind: "thread", origin: "backfill" })
  expect(by(ids.c1)).toMatchObject({ kind: "subagent", origin: "backfill", parent_agent_id: by(ids.p1).agent_id })
  expect(by(ids.p2)).toMatchObject({ kind: "thread", origin: "backfill" })
  expect(norm(by(ids.p1).directory)).toBe(norm(home.project))
  expect(norm(by(ids.p2).directory)).toBe(norm(home.project2))
  expect(by(ids.p1).created_at).toBeLessThanOrEqual(by(ids.c1).created_at)

  // No agent.parent_linked was needed: the parent registered first, so the child was linked on insert.
  const linked = await get(server.baseUrl, "/v1/events?type=agent.parent_linked")
  expect(linked.json.events).toHaveLength(0)
})
