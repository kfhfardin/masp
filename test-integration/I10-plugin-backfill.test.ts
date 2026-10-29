import { afterAll, beforeAll, expect, it } from "vitest"
import { findOpenCode, makeHome, removeHome, startOpenCode, type OpenCodeHome, type RunningOpenCode } from "./helpers/opencode.js"
import { get, startServer, waitFor, type RunningServer } from "./helpers/server.js"

const skip = !findOpenCode()
let server: RunningServer
let home: OpenCodeHome
let oc: RunningOpenCode
let seeded: string[] = []

beforeAll(async () => {
  if (skip) return
  server = await startServer()
  home = makeHome()

  // Phase 1: no plugin configured. Seed five sessions, then stop OpenCode.
  const plain = await startOpenCode(home)
  for (let i = 1; i <= 5; i++) {
    seeded.push((await plain.createSession(`history ${i}`)).id)
    await new Promise((r) => setTimeout(r, 20))
  }
  await plain.stop()

  // Phase 2: install the plugin and start again.
  home.writePluginConfig(server.baseUrl)
  oc = await startOpenCode(home)
  await oc.activateLocation()
}, 90_000)

afterAll(async () => {
  if (skip) return
  await oc.stop()
  await server.stop()
  removeHome(home)
})

it.skipIf(skip)("I10: sessions that existed before the plugin was installed are backfilled, oldest first", async () => {
  await waitFor(
    async () => (await get(server.baseUrl, "/v1/agents?origin=backfill&limit=100")).json.agents.length >= 5,
    30_000,
    "backfill of the five seeded sessions",
  )
  const agents = (await get(server.baseUrl, "/v1/agents?limit=100")).json.agents as {
    agent_id: string; host_session_id: string; origin: string; presence: string; created_at: number; host_created_at: number; title: string
  }[]
  const rows = agents.filter((a) => seeded.includes(a.host_session_id))

  expect(rows).toHaveLength(5)
  expect(rows.every((a) => a.origin === "backfill")).toBe(true)
  // Presence is derived from last_seen, which backfill takes from OpenCode's time.updated: these sessions were
  // seeded seconds ago, so they read online, but they were never *seen* alive: no agent.online in the ledger.
  expect(rows.every((a) => a.presence === "online")).toBe(true)
  for (const a of rows) {
    const events = (await get(server.baseUrl, `/v1/events?subject_id=${a.agent_id}`)).json.events as { type: string }[]
    expect(events.map((e) => e.type)).toEqual(["agent.registered"])
  }
  expect(rows.map((a) => a.title).sort()).toEqual(["history 1", "history 2", "history 3", "history 4", "history 5"])

  // Registered in the order the sessions were opened: ascending host_created_at implies ascending created_at.
  const byOpened = [...rows].sort((a, b) => a.host_created_at - b.host_created_at)
  const registeredAt = byOpened.map((a) => a.created_at)
  expect(registeredAt).toEqual([...registeredAt].sort((a, b) => a - b))
})
