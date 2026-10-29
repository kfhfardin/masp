import { afterAll, beforeAll, expect, it } from "vitest"
import { findOpenCode, makeHome, removeHome, startOpenCode, type OpenCodeHome, type RunningOpenCode } from "./helpers/opencode.js"
import { get, startServer, waitFor, type RunningServer } from "./helpers/server.js"

const skip = !findOpenCode()
let server: RunningServer
let home: OpenCodeHome
let oc: RunningOpenCode

interface Agent { agent_id: string; host_session_id: string; title: string | null; presence: string; last_seen: number }

beforeAll(async () => {
  if (skip) return
  // Three-second active window, so "went quiet" is observable inside one test.
  server = await startServer({ env: { MASP_ACTIVE_WINDOW_MIN: "0.05" } })
  home = makeHome()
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

it.skipIf(skip)("I18: a quiet session reads offline; activity reported by the plugin brings it back online with its title", async () => {
  const session = await oc.createSession("")
  const find = async () => ((await get(server.baseUrl, "/v1/agents?origin=live")).json.agents as Agent[]).find((a) => a.host_session_id === session.id)
  await waitFor(async () => (await find()) !== undefined, 30_000, "live registration")
  const agent = (await find())!
  expect(agent.presence).toBe("online")
  const byId = async () => (await get(server.baseUrl, `/v1/agents/${agent.agent_id}`)).json as Agent
  const online = async () => (await get(server.baseUrl, `/v1/events?type=agent.online&subject_id=${agent.agent_id}`)).json.events as { actor: string; payload: { via?: string } }[]

  await waitFor(async () => (await byId()).presence === "offline", 10_000, "the session to go quiet")
  expect(await online()).toHaveLength(1)   // the live registration only

  await waitFor(async () => { await oc.renameSession(session.id, "Named after its first exchange"); return true }, 10_000, "the rename to be accepted")
  await waitFor(async () => (await byId()).presence === "online", 10_000, "the activity report to arrive")
  const back = await byId()
  expect(back.title).toBe("Named after its first exchange")
  expect(back.last_seen).toBeGreaterThan(agent.last_seen)

  const events = await online()
  expect(events).toHaveLength(2)
  expect(events[1]!.actor).toBe(agent.agent_id)
  expect(events[1]!.payload.via).toBe("activity")

  const { agents } = (await get(server.baseUrl, "/v1/agents?limit=1")).json as { agents: Agent[] }
  expect(agents[0]!.agent_id).toBe(agent.agent_id)   // last used first
})
