import { afterAll, beforeAll, expect, it } from "vitest"
import { fixtureFetch as fetch } from "../helpers/server.js"
import { get, post, registerBody, startServer, type RunningServer } from "../helpers/server.js"

let server: RunningServer
let a: string, b: string

beforeAll(async () => {
  server = await startServer()
  a = (await post(server.baseUrl, registerBody({ host_session_id: "ses_a", handle: "@opencode-aaa0" }))).json.agent_id
  b = (await post(server.baseUrl, registerBody({ platform: "claude-code", host_session_id: "6f1e0c2a-0000-4000-8000-00000000000b", handle: "@claude-bbb0" }))).json.agent_id
})
afterAll(() => server.stop())

const json = (path: string, body: unknown, method = "POST") => fetch(`${server.baseUrl}${path}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) })

it("I24a: the Principal creates dispatches (201, 200 on a repeated idempotency_key, 400, 404); lists filter and long-poll", async () => {
  const created = await json(`/v1/agents/${a}/dispatches`, { text: "move the OAuth callback", idempotency_key: "k1" })
  expect(created.status).toBe(201)
  const d1 = await created.json()
  expect(d1).toMatchObject({ agent_id: a, agent_handle: "@opencode-aaa0", sender: "prn_local", state: "pending", mode: "queue", text: "move the OAuth callback" })
  expect(d1.dispatch_id).toMatch(/^dsp_/)
  const again = await json(`/v1/agents/${a}/dispatches`, { text: "other", idempotency_key: "k1" })
  expect(again.status).toBe(200)
  expect((await again.json()).dispatch_id).toBe(d1.dispatch_id)
  expect((await json(`/v1/agents/${a}/dispatches`, { text: "x".repeat(4001) })).status).toBe(400)
  expect((await json(`/v1/agents/${a}/dispatches`, {})).status).toBe(400)
  expect((await json(`/v1/agents/agt_missing/dispatches`, { text: "hello" })).status).toBe(404)

  const all = (await get(server.baseUrl, "/v1/dispatches")).json
  expect(all.dispatches.map((d: { dispatch_id: string }) => d.dispatch_id)).toEqual([d1.dispatch_id])
  expect((await get(server.baseUrl, "/v1/dispatches?platform=claude-code")).json.dispatches).toEqual([])
  expect((await get(server.baseUrl, `/v1/agents/${a}/dispatches?state=pending`)).json.dispatches).toHaveLength(1)
  expect((await get(server.baseUrl, `/v1/agents/agt_missing/dispatches`)).status).toBe(404)
  expect((await fetch(`${server.baseUrl}/v1/dispatches?wait=2`)).status).toBe(400)                       // wait needs state=pending

  // Long-poll: nothing pending for b → parked; a create for b returns it; otherwise the deadline yields [].
  const t0 = Date.now()
  const empty = await (await fetch(`${server.baseUrl}/v1/dispatches?state=pending&agent_id=${b}&wait=1`)).json()
  expect(empty.dispatches).toEqual([])
  expect(Date.now() - t0).toBeGreaterThanOrEqual(900)
  const parked = fetch(`${server.baseUrl}/v1/dispatches?state=pending&platform=claude-code&wait=10`).then((r) => r.json())
  await new Promise((r) => setTimeout(r, 200))
  const t1 = Date.now()
  const d2 = await (await json(`/v1/agents/${b}/dispatches`, { text: "review the spec", mode: "steer" })).json()
  const got = await parked
  expect(Date.now() - t1).toBeLessThan(2_000)
  expect(got.dispatches.map((d: { dispatch_id: string }) => d.dispatch_id)).toEqual([d2.dispatch_id])
  expect(got.dispatches[0].mode).toBe("steer")
})

it("I24b: delivered happens once (then 409 with the first channel, 403 for another agent); ack closes the loop; events carry the right actors", async () => {
  const d = await (await json(`/v1/agents/${a}/dispatches`, { text: "run the suite" })).json()
  const ok = await json(`/v1/dispatches/${d.dispatch_id}/delivered`, { agent_id: a, via: "opencode.synthetic" })
  expect(ok.status).toBe(200)
  expect(await ok.json()).toMatchObject({ state: "delivered", delivered_via: "opencode.synthetic" })
  const twice = await json(`/v1/dispatches/${d.dispatch_id}/delivered`, { agent_id: a, via: "tool.inbox" })
  expect(twice.status).toBe(409)
  expect(await twice.json()).toMatchObject({ error: "ALREADY_DELIVERED", delivered_via: "opencode.synthetic" })
  expect((await json(`/v1/dispatches/${d.dispatch_id}/delivered`, { agent_id: b, via: "tool.inbox" })).status).toBe(403)
  expect((await json(`/v1/dispatches/dsp_missing/delivered`, { agent_id: a, via: "tool.inbox" })).status).toBe(404)
  expect((await json(`/v1/dispatches/${d.dispatch_id}/delivered`, { agent_id: a, via: "carrier-pigeon" })).status).toBe(400)

  expect((await json(`/v1/dispatches/${d.dispatch_id}/ack`, { agent_id: b, note: "not mine" })).status).toBe(403)
  const acked = await json(`/v1/dispatches/${d.dispatch_id}/ack`, { agent_id: a, note: "all green" })
  expect(acked.status).toBe(200)
  expect(await acked.json()).toMatchObject({ state: "acknowledged", ack_note: "all green" })
  expect((await json(`/v1/dispatches/${d.dispatch_id}/ack`, { agent_id: a })).status).toBe(409)
  expect((await get(server.baseUrl, `/v1/dispatches/${d.dispatch_id}`)).json.state).toBe("acknowledged")

  // Ack of a still-pending dispatch delivers it first, via tool.ack.
  const p = await (await json(`/v1/agents/${a}/dispatches`, { text: "quick one" })).json()
  const pa = await (await json(`/v1/dispatches/${p.dispatch_id}/ack`, { agent_id: a })).json()
  expect(pa).toMatchObject({ state: "acknowledged", delivered_via: "tool.ack", ack_note: null })

  const created = (await get(server.baseUrl, "/v1/events?type=dispatch.created")).json.events
  expect(created.every((e: { actor: string }) => e.actor === "prn_local")).toBe(true)
  expect(JSON.stringify(created)).not.toContain("run the suite")
  const delivered = (await get(server.baseUrl, `/v1/events?type=dispatch.delivered&subject_id=${d.dispatch_id}`)).json.events
  expect(delivered).toHaveLength(1)
  expect(delivered[0]).toMatchObject({ actor: a, payload: { via: "opencode.synthetic" } })
  const ack = (await get(server.baseUrl, `/v1/events?type=dispatch.acknowledged&subject_id=${d.dispatch_id}`)).json.events
  expect(ack).toHaveLength(1)
  expect(ack[0]).toMatchObject({ actor: a, payload: { note: "all green" } })
})
