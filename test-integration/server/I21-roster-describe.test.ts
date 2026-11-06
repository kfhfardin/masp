import { afterAll, beforeAll, expect, it } from "vitest"
import { fixtureFetch as fetch } from "../helpers/server.js"
import { authHeaders, get, post, registerBody, registrationHeaders, startServer, type RunningServer } from "../helpers/server.js"

let server: RunningServer
let a: string, b: string, old: string

beforeAll(async () => {
  // Three-second window so "quiet" is a sleep away.
  server = await startServer({ env: { MASP_ACTIVE_WINDOW_MIN: "0.05" } })
  old = (await post(server.baseUrl, registerBody({ host_session_id: "ses_old", handle: "@opencode-old0", origin: "backfill", host_updated_at: 1_700_000_000_000, directory: "C:/src/other" }))).json.agent_id
  a = (await post(server.baseUrl, registerBody({ host_session_id: "ses_a", handle: "@opencode-aaa0", directory: "C:\\src\\App" }))).json.agent_id
  b = (await post(server.baseUrl, registerBody({ platform: "claude-code", host_session_id: "6f1e0c2a-0000-4000-8000-00000000000b", handle: "@claude-bbb0", directory: "C:/src/app" }))).json.agent_id
})
afterAll(() => server.stop())

const describe = (id: string, body: unknown) => fetch(`${server.baseUrl}/v1/agents/${id}/describe`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })

it("I21a: the roster is the active table: window, space, totals, etag and 304", async () => {
  const r1 = await fetch(`${server.baseUrl}/v1/roster`)
  expect(r1.status).toBe(200)
  const etag = r1.headers.get("etag")!
  expect(etag).toMatch(/^W\/"/)
  const v = await r1.json()
  expect(v.window_min).toBe(0.05)
  expect(v.total_agents).toBe(3)
  expect(v.active.map((e: { agent_id: string }) => e.agent_id).sort()).toEqual([a, b].sort())          // old is outside the window
  expect(v.active.find((e: { agent_id: string }) => e.agent_id === a).space).toEqual({ key: "c:/src/app", name: "App" })
  expect(JSON.stringify(v)).not.toContain("agent_key")

  expect((await fetch(`${server.baseUrl}/v1/roster`, { headers: { "if-none-match": etag } })).status).toBe(304)
  expect((await (await fetch(`${server.baseUrl}/v1/roster?space=c:/src/app`)).json()).active).toHaveLength(2)      // both normalise to the same space
  expect((await (await fetch(`${server.baseUrl}/v1/roster?space=c:/src/other`)).json()).active).toHaveLength(0)
  expect((await get(server.baseUrl, "/v1/agents?active_only=1")).json.agents.map((x: { agent_id: string }) => x.agent_id).sort()).toEqual([a, b].sort())

  await new Promise((r) => setTimeout(r, 3_500))
  const quiet = await (await fetch(`${server.baseUrl}/v1/roster`)).json()
  expect(quiet.active).toEqual([])
  expect(quiet.total_agents).toBe(3)
})

it("I21b: describe sets handle and summary with the active-handle rule; the event carries the agent as actor", async () => {
  // Make a active again so the uniqueness rule has a holder.
  await fetch(`${server.baseUrl}/v1/agents/${a}/activity`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })
  await fetch(`${server.baseUrl}/v1/agents/${b}/activity`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })

  const ok = await describe(a, { handle: "@ana-auth", summary: "moving the OAuth callback; tests next" })
  expect(ok.status).toBe(200)
  expect(await ok.json()).toMatchObject({ agent_id: a, handle: "@ana-auth", summary: "moving the OAuth callback; tests next" })
  expect((await get(server.baseUrl, `/v1/agents/${a}`)).json).toMatchObject({ handle: "@ana-auth", summary: "moving the OAuth callback; tests next" })

  const taken = await describe(b, { handle: "@ana-auth" })
  expect(taken.status).toBe(409)
  expect(await taken.json()).toEqual({ error: "HANDLE_TAKEN", by: a })
  expect((await describe(a, { handle: "not a handle" })).status).toBe(400)
  expect((await describe("agt_missing", { summary: "x" })).status).toBe(404)
  // The owner credential is not an Agent: it cannot describe, report activity for or read whoami as an existing Agent.
  const asOwner = (path: string, body?: unknown) => globalThis.fetch(server.baseUrl + path, { method: body === undefined ? "GET" : "POST", headers: authHeaders(server.baseUrl), ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  expect((await asOwner(`/v1/agents/${b}/describe`, { agent_id: b, summary: "forged by the owner" })).status).toBe(403)
  expect((await asOwner(`/v1/agents/${b}/activity`, { agent_id: b, compacted: true })).status).toBe(403)
  expect((await asOwner(`/v1/agents/${b}/whoami`)).status).toBe(403)
  expect((await get(server.baseUrl, `/v1/agents/${b}`)).json.summary).not.toBe("forged by the owner")

  const events = (await get(server.baseUrl, `/v1/events?type=agent.described`)).json.events
  expect(events).toHaveLength(1)
  expect(events[0].actor).toBe(a)
  expect(events[0].payload.handle).toEqual({ from: "@opencode-aaa0", to: "@ana-auth" })
  await describe(a, { summary: "moving the OAuth callback; tests next" })                                   // no-op
  expect((await get(server.baseUrl, `/v1/events?type=agent.described`)).json.events).toHaveLength(1)

  // LLD 09 §16: a work line sent by an older adapter is discarded; others see only titles (Agents only) and summaries.
  await fetch(`${server.baseUrl}/v1/agents/${b}/activity`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ working_on: "draft the test cases from §4" }) })
  const roster = await (await fetch(`${server.baseUrl}/v1/roster`)).json()
  const entry = roster.active.find((e: { agent_id: string }) => e.agent_id === b)
  expect(entry).toBeDefined()
  expect(entry).not.toHaveProperty("working_on")
  expect(JSON.stringify([roster, (await get(server.baseUrl, "/v1/agents?limit=100")).json])).not.toContain("draft the test cases")
  expect(old).toBeTruthy()
})

it("I21c: a host session title reaches Agents and adapters only; the owner and anonymous callers see the summary (privacy P1)", async () => {
  const secret = "Ask about my medical results"
  const t = (await post(server.baseUrl, registerBody({ host_session_id: "ses_titled", handle: "@opencode-ttt0", title: secret }))).json.agent_id
  await fetch(`${server.baseUrl}/v1/agents/${t}/describe`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ summary: "reviewing a lab report format" }) })
  const as = async (path: string, headers: Record<string, string>) => (await globalThis.fetch(server.baseUrl + path, { headers })).json()
  const anonymous = {}, owner = authHeaders(server.baseUrl), adapter = registrationHeaders(server.baseUrl), agent = authHeaders(server.baseUrl, t)
  const paths = ["/v1/agents?limit=100", `/v1/agents/${t}`, "/v1/roster", "/v1/directory?limit=100", "/v1/directory?query=medical"]

  for (const viewer of [anonymous, owner]) {
    const bodies = await Promise.all(paths.map(p => as(p, viewer)))
    expect(JSON.stringify(bodies)).not.toContain(secret)
    expect(bodies[1]).toMatchObject({ agent_id: t, title: null, summary: "reviewing a lab report format" })
    expect(bodies[4].agents).toEqual([])                                           // a query cannot reveal a title
  }
  for (const viewer of [adapter, agent]) {
    expect((await as(`/v1/agents/${t}`, viewer)).title).toBe(secret)
    expect((await as("/v1/roster", viewer)).active.find((e: { agent_id: string }) => e.agent_id === t).title).toBe(secret)
    expect((await as("/v1/directory?query=medical", viewer)).agents.map((e: { agent_id: string }) => e.agent_id)).toEqual([t])
  }
  // Owner and agent views never share an etag, so one is never revalidated as the other.
  const ownerTag = (await globalThis.fetch(server.baseUrl + "/v1/roster", { headers: owner })).headers.get("etag")
  const adapterTag = (await globalThis.fetch(server.baseUrl + "/v1/roster", { headers: adapter })).headers.get("etag")
  expect(ownerTag).not.toBe(adapterTag)
  expect((await globalThis.fetch(server.baseUrl + "/v1/roster", { headers: { ...adapter, "if-none-match": ownerTag! } })).status).toBe(200)
  // The ledger never held it: no event payload carries a title.
  expect(JSON.stringify((await get(server.baseUrl, `/v1/events?subject_id=${t}`)).json.events)).not.toContain(secret)

  // The Agent sets its own header: its title replaces the host's for everyone, the owner included, and stays through
  // later host reports; clearing it hides the title from the owner again and gives Agents the host's back.
  const own = await fetch(`${server.baseUrl}/v1/agents/${t}/describe`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Lab report schema" }) })
  expect(await own.json()).toMatchObject({ agent_id: t, title: "Lab report schema", title_source: "agent" })
  await fetch(`${server.baseUrl}/v1/agents/${t}/activity`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Host renamed it" }) })
  for (const viewer of [anonymous, owner, adapter]) {
    expect(await as(`/v1/agents/${t}`, viewer)).toMatchObject({ title: "Lab report schema", title_source: "agent" })
    expect((await as("/v1/roster", viewer)).active.find((e: { agent_id: string }) => e.agent_id === t).title).toBe("Lab report schema")
  }
  expect((await as("/v1/directory?query=lab%20report", owner)).agents.map((e: { agent_id: string }) => e.agent_id)).toEqual([t])
  expect((await get(server.baseUrl, `/v1/events?type=agent.described&subject_id=${t}`)).json.events.at(-1).payload.title).toEqual({ from: null, to: "Lab report schema" })
  expect((await (await fetch(`${server.baseUrl}/v1/agents/${t}/describe`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "x".repeat(81) }) })).status)).toBe(400)
  await fetch(`${server.baseUrl}/v1/agents/${t}/describe`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "" }) })
  expect((await as(`/v1/agents/${t}`, owner)).title).toBeNull()
  expect((await as(`/v1/agents/${t}`, adapter)).title).toBe("Host renamed it")
})
