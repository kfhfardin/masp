import { afterAll, beforeAll, expect, it } from "vitest"
import { authHeaders, fixtureFetch, sessionToken } from "../helpers/server.js"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { get, post, registerBody, startServer, type RunningServer } from "../helpers/server.js"

let server: RunningServer
let client: Client
let a: string, b: string, old: string

type Entry = { agent_id: string; handle: string; presence: string; self?: boolean; summary: string | null }

beforeAll(async () => {
  server = await startServer({ env: { MASP_ACTIVE_WINDOW_MIN: "0.05" } })
  old = (await post(server.baseUrl, registerBody({ host_session_id: "ses_old", handle: "@opencode-old0", origin: "backfill", host_updated_at: 1_700_000_000_000 }))).json.agent_id
  a = (await post(server.baseUrl, registerBody({ host_session_id: "ses_a", handle: "@opencode-aaa0", title: "Fix login redirect" }))).json.agent_id
  b = (await post(server.baseUrl, registerBody({ platform: "claude-code", host_session_id: "6f1e0c2a-0000-4000-8000-00000000000b", handle: "@claude-bbb0" }))).json.agent_id
  client = new Client({ name: "masp-it", version: "0" })
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.baseUrl}/mcp`)))
})
afterAll(async () => {
  await client?.close()
  await server.stop()
})

// The active window is three seconds, so a slow runner can outlast it between the setup and a test: say each agent is active now.
const touchActive = (...ids: string[]) => Promise.all(ids.map((id) => fixtureFetch(`${server.baseUrl}/v1/agents/${id}/activity`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ agent_id: id }) })))

const call = async (name: string, args: Record<string, unknown>) => {
  const r = await client.callTool({ name, arguments: { ...args, ...(typeof args.agent_id === "string" ? { agent_token: await sessionToken(server.baseUrl, args.agent_id) } : {}) } })
  if (!r.structuredContent && Array.isArray(r.content)) r.structuredContent = JSON.parse((r.content[0] as { text: string }).text)
  return r as { isError?: boolean; structuredContent?: Record<string, unknown>; content: { type: string; text: string }[] }
}

it("I20a: the MCP server lists the three discovery tools and answers whoami and agents (all, and active only)", async () => {
  await touchActive(a, b)
  const tools = await client.listTools()
  expect(tools.tools).toHaveLength(22)
  expect(tools.tools.map((t) => t.name)).toEqual(expect.arrayContaining(["masp_ack", "masp_agents", "masp_describe", "masp_inbox", "masp_whoami"]))

  const me = await call("masp_whoami", { agent_id: a })
  expect(me.isError).toBeFalsy()
  expect(me.structuredContent).toMatchObject({ agent_id: a, handle: "@opencode-aaa0", title: "Fix login redirect", self: true, origin: "live", presence: "online" })
  expect((await call("masp_whoami", { agent_id: "agt_missing" })).isError).toBe(true)

  const all = await call("masp_agents", { agent_id: a })
  const out = all.structuredContent as { agents: Entry[]; total: number; total_active: number }
  expect(out.agents.map((e) => e.agent_id).sort()).toEqual([a, b, old].sort())          // every agent
  expect(out.agents.find((e) => e.agent_id === old)!.presence).toBe("offline")
  expect(out.agents.find((e) => e.agent_id === a)!.self).toBe(true)
  expect(out.total).toBe(3)
  expect(out.total_active).toBe(2)
  // Privacy P1: a bound Agent's listing carries titles; the anonymous listing does not, and its search cannot find one.
  expect((out.agents as (Entry & { title: string | null })[]).find((e) => e.agent_id === a)!.title).toBe("Fix login redirect")
  const active = (await call("masp_agents", { active_only: true })).structuredContent as { agents: (Entry & { title: string | null })[] }
  expect(active.agents.map((e) => e.agent_id).sort()).toEqual([a, b].sort())
  expect(active.agents.every((e) => e.title === null)).toBe(true)
  expect(((await call("masp_agents", { query: "login redirect" })).structuredContent as { agents: Entry[] }).agents).toEqual([])
  expect(((await call("masp_agents", { agent_id: a, query: "login redirect" })).structuredContent as { agents: Entry[] }).agents.map((e) => e.agent_id)).toEqual([a])
  expect(JSON.stringify(all)).not.toContain("agent_key")
  // A claimed identity must be the authenticated caller; the anonymous listing above stays open.
  expect((await client.callTool({ name: "masp_agents", arguments: { agent_id: a } })).isError).toBe(true)
  expect((await client.callTool({ name: "masp_agents", arguments: { agent_id: a, agent_token: "forged" } })).isError).toBe(true)
  expect((await client.callTool({ name: "masp_agents", arguments: { agent_id: b, agent_token: await sessionToken(server.baseUrl, a) } })).isError).toBe(true)
})

it("I20c: untrusted clients cannot exhaust /mcp sessions against a host relay", async () => {
  const lone = await startServer()
  const init = (authorization?: string) => fetch(`${lone.baseUrl}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(authorization ? { authorization } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "load", version: "1" } } }),
  }).then(async r => { await r.body?.cancel(); return r.status })
  try {
    let refused = false
    for (let i = 0; i < 120 && !refused; i++) refused = (await init()) === 503
    expect(refused).toBe(true)
    expect(await init()).toBe(503)
    const relay = authHeaders(lone.baseUrl, "relay", "claude-code").authorization
    expect(await init(relay)).toBe(200)
    expect(await init(relay)).toBe(200)
  } finally { await lone.stop() }
})

it("I20b: masp_describe sets handle and summary, refuses a handle held by another active agent, and is in the ledger", async () => {
  await touchActive(a, b)
  const ok = await call("masp_describe", { agent_id: b, handle: "@reviewer", summary: "reviewing the adjudicator spec" })
  expect(ok.isError).toBeFalsy()
  expect(ok.structuredContent).toMatchObject({ agent_id: b, handle: "@reviewer", summary: "reviewing the adjudicator spec" })

  const taken = await call("masp_describe", { agent_id: a, handle: "@reviewer" })
  expect(taken.isError).toBe(true)
  expect(JSON.parse(taken.content[0]!.text)).toEqual({ error: "HANDLE_TAKEN", by: b })

  const seen = (await call("masp_agents", { active_only: true })).structuredContent as { agents: Entry[] }
  expect(seen.agents.find((e) => e.agent_id === b)).toMatchObject({ handle: "@reviewer", summary: "reviewing the adjudicator spec" })

  const events = (await get(server.baseUrl, "/v1/events?type=agent.described")).json.events
  expect(events).toHaveLength(1)
  expect(events[0].actor).toBe(b)
})
