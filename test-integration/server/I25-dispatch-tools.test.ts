import { afterAll, beforeAll, expect, it } from "vitest"
import { fixtureFetch as fetch, sessionToken } from "../helpers/server.js"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { get, post, registerBody, startServer, type RunningServer } from "../helpers/server.js"

let server: RunningServer
let client: Client
let a: string, b: string

beforeAll(async () => {
  server = await startServer()
  a = (await post(server.baseUrl, registerBody({ host_session_id: "ses_a", handle: "@opencode-aaa0" }))).json.agent_id
  b = (await post(server.baseUrl, registerBody({ host_session_id: "ses_b", handle: "@opencode-bbb0" }))).json.agent_id
  client = new Client({ name: "masp-it", version: "0" })
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.baseUrl}/mcp`)))
})
afterAll(async () => {
  await client?.close()
  await server.stop()
})

const call = async (name: string, args: Record<string, unknown>) =>
  (await client.callTool({ name, arguments: { ...args, ...(typeof args.agent_id === "string" ? { agent_token: await sessionToken(server.baseUrl, args.agent_id) } : {}) } })) as { isError?: boolean; structuredContent?: Record<string, unknown>; content: { text: string }[] }
const send = async (agent: string, text: string) => (await (await fetch(`${server.baseUrl}/v1/agents/${agent}/dispatches`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) })).json()).dispatch_id as string

it("I25: masp_inbox shows the caller's dispatches and delivers them; masp_ack closes one with a note; another agent's ack is refused", async () => {
  expect((await client.listTools()).tools.map((t) => t.name)).toEqual(expect.arrayContaining(["masp_ack", "masp_agents", "masp_describe", "masp_inbox", "masp_whoami"]))
  const d1 = await send(a, "move the OAuth callback")
  const d2 = await send(a, "then run the suite")
  const other = await send(b, "for b only")

  const inbox = await call("masp_inbox", { agent_id: a })
  expect(inbox.isError).toBeFalsy()
  const out = inbox.structuredContent as { dispatches: { dispatch_id: string; state: string; delivered_via: string; text: string }[]; pending: number }
  expect(out.dispatches.map((d) => d.dispatch_id)).toEqual([d2, d1])                                     // newest first, a's only
  expect(out.dispatches.every((d) => d.state === "delivered" && d.delivered_via === "tool.inbox")).toBe(true)
  expect(out.pending).toBe(0)
  expect((await get(server.baseUrl, `/v1/dispatches/${other}`)).json.state).toBe("pending")                 // b's untouched
  expect(((await call("masp_inbox", { agent_id: a })).structuredContent as { dispatches: unknown[] }).dispatches).toEqual([])   // nothing pending now
  expect(((await call("masp_inbox", { agent_id: a, state: "all" })).structuredContent as { dispatches: unknown[] }).dispatches).toHaveLength(2)
  expect((await call("masp_inbox", {})).isError).toBe(true)                                                 // agent_id required over MCP

  const refused = await call("masp_ack", { agent_id: b, dispatch_id: d1, note: "not mine" })
  expect(refused.isError).toBe(true)
  expect(JSON.parse(refused.content[0]!.text)).toEqual({ error: "NOT_YOURS" })

  const acked = await call("masp_ack", { agent_id: a, dispatch_id: d1, note: "callback moved; tests green" })
  expect(acked.isError).toBeFalsy()
  expect(acked.structuredContent).toMatchObject({ dispatch_id: d1, state: "acknowledged", ack_note: "callback moved; tests green" })
  expect((await call("masp_ack", { agent_id: a, dispatch_id: d1 })).isError).toBe(true)                     // twice

  const events = (await get(server.baseUrl, `/v1/events?subject_id=${d1}`)).json.events.map((e: { type: string; actor: string }) => [e.type, e.actor])
  expect(events).toEqual([["dispatch.created", "prn_local"], ["dispatch.delivered", a], ["dispatch.acknowledged", a]])
})
