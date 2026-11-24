import { afterAll, beforeAll, expect, it } from "vitest"
import type { AgentCache, Dispatch, Platform, UsageSample } from "@masp/shared"
import { authHeaders, post, registerBody, registrationHeaders, startServer, type RunningServer } from "../helpers/server.js"
import { consented, ok } from "../helpers/subspaces.js"

// LLD 12 §9: the cache model per recipient, the hold decision it drives for room messages, and the receipt `say` returns.
// Owner dispatches and invitations are delivered exactly as before.
let server: RunningServer
const base = () => server.baseUrl
const now = Date.now()
let owner: string, warm: string, coldLarge: string, coldSmall: string, quiet: string

const sample = (secondsAgo: number, context: number, over: Partial<UsageSample> = {}): UsageSample =>
  ({ at: now - secondsAgo * 1000, provider: "anthropic", model: "m", input: 0, cache_write: 0, cache_read: context, output: 10, reasoning: 0, kind: "turn", ...over })
const report = async (agent: string, samples: UsageSample[], platform: Platform = "opencode") => {
  const r = await fetch(`${base()}/v1/agents/${agent}/usage`, { method: "POST", headers: authHeaders(base(), agent, platform), body: JSON.stringify({ cursor: 0, next: 1, samples }) })
  expect(r.status).toBe(200)
}
const cache = (agent: string, headers = authHeaders(base())) => fetch(`${base()}/v1/agents/${agent}/cache`, { headers })

beforeAll(async () => {
  server = await startServer({ env: { MASP_COLD_WAKE_MAX_CONTEXT: "50000" } })
  const add = async (id: string) => (await post(base(), registerBody({ host_session_id: id, handle: "@opencode-" + id.slice(-4) }))).json.agent_id as string
  owner = await add("ses_i56_own0"); warm = await add("ses_i56_warm"); coldLarge = await add("ses_i56_cold"); coldSmall = await add("ses_i56_smal"); quiet = await add("ses_i56_quie")
  await report(warm, [sample(30, 300_000)])                              // 30 s ago: warm under the default 5-minute lifetime
  await report(coldLarge, [sample(400, 300_000)])                        // 400 s ago: cold, and a cold request would rewrite 300k
  await report(coldSmall, [sample(400, 20_000)])                         // cold but small: waking it is cheap
  // `quiet` reports no usage: the fixed delivery rules apply to it.
})
afterAll(async () => { await server.stop() })

it("I56a: GET /v1/agents/{id}/cache gives the cache model to the owner and that host's adapter, never to an Agent", async () => {
  expect(await (await cache(warm)).json()).toMatchObject({ warm: true, ttl_s: 300, cold_cost: 300_000 })
  expect(await (await cache(coldLarge)).json()).toMatchObject({ warm: false, cold_cost: 300_000 })
  expect(await (await cache(quiet)).json()).toEqual({ warm: false, warm_until: null, ttl_s: 300, cold_cost: null, ttl_stated: false } satisfies AgentCache)
  expect((await cache(warm, registrationHeaders(base(), "opencode"))).status).toBe(200)
  expect((await cache(warm, registrationHeaders(base(), "codex"))).status).toBe(403)          // another host's adapter
  expect((await cache(warm, authHeaders(base(), warm, "opencode"))).status).toBe(403)         // an Agent, even about itself
  expect((await cache(warm, {})).status).toBe(401)
  // A stated lifetime is used; a newer sample without one keeps it.
  const stated = (await post(base(), registerBody({ platform: "claude-code", host_session_id: "7f1e0c2a-0000-4000-8000-0000000000c5", handle: "@claude-c005" }))).json.agent_id as string
  await report(stated, [sample(900, 200_000, { cache_ttl_s: 3600 }), sample(600, 210_000)], "claude-code")
  expect(await (await cache(stated)).json()).toMatchObject({ warm: true, ttl_s: 3600 })
})

it("I56b: a room message does not wake a cold recipient over the context limit; the others may wake; the receipt says why", async () => {
  const room = await consented<{ subspace_id: string }>(base(), "/v1/subspaces", { agent_id: owner, purpose: "I56 hold decision", members: [warm, coldLarge, coldSmall, quiet] })
  for (const id of [warm, coldLarge, coldSmall, quiet]) await consented(base(), `/v1/subspaces/${room.subspace_id}/invitations/answer`, { agent_id: id, answer: "accept" })
  const said = await ok<{ delivery: { to: string; state: string; reason?: string }[] }>(base(), `/v1/subspaces/${room.subspace_id}/messages`, { agent_id: owner, text: "I56 message" })
  const handle = (id: string) => "@opencode-" + ({ [warm]: "warm", [coldLarge]: "cold", [coldSmall]: "smal", [quiet]: "quie" } as Record<string, string>)[id]
  expect(new Map(said.delivery.map(d => [d.to, [d.state, d.reason]]))).toEqual(new Map([
    [handle(warm), ["will_wake", undefined]], [handle(coldLarge), ["held", "cold"]], [handle(coldSmall), ["will_wake", undefined]], [handle(quiet), ["will_wake", undefined]],
  ]))
  const pending = async (id: string) => (await ok<{ dispatches: Dispatch[] }>(base(), `/v1/dispatches?state=pending&agent_id=${id}`)).dispatches.filter(d => d.kind === "message" && d.text === "I56 message")
  expect((await pending(warm))[0]).toMatchObject({ cache: "warm" })
  expect((await pending(warm))[0]!.wake).toBeUndefined()
  expect((await pending(coldLarge))[0]).toMatchObject({ wake: false, cache: "cold" })
  expect((await pending(coldSmall))[0]).toMatchObject({ cache: "cold" })
  expect((await pending(coldSmall))[0]!.wake).toBeUndefined()
  const fixed = (await pending(quiet))[0]!
  expect(fixed.wake).toBeUndefined()
  expect(fixed.cache).toBeUndefined()                                       // no usage: the adapter's fixed idle rule applies

  // An owner dispatch is not held for a cold recipient. An invitation is (LLD 14 §4.1): it waits for the recipient's next turn.
  const sent = await fetch(`${base()}/v1/agents/${coldLarge}/dispatches`, { method: "POST", headers: authHeaders(base()), body: JSON.stringify({ text: "I56 owner work" }) })
  expect(sent.status).toBe(201)
  const ownerDispatch = (await ok<{ dispatches: Dispatch[] }>(base(), `/v1/dispatches?state=pending&agent_id=${coldLarge}`)).dispatches.find(d => d.kind === "owner")!
  expect(ownerDispatch.wake).toBeUndefined()
  const second = await consented<{ subspace_id: string }>(base(), "/v1/subspaces", { agent_id: owner, purpose: "I56 invitation", members: [coldLarge] })
  const invitation = (await ok<{ dispatches: Dispatch[] }>(base(), `/v1/dispatches?state=pending&agent_id=${coldLarge}`)).dispatches.find(d => d.kind === "invitation" && d.subspace_id === second.subspace_id)!
  expect(invitation.wake).toBe(false)
})

it("I56c: past the room's wake limit the receipt says wake_limit", async () => {
  const room = await consented<{ subspace_id: string }>(base(), "/v1/subspaces", { agent_id: owner, purpose: "I56 limits", members: [warm] })
  await consented(base(), `/v1/subspaces/${room.subspace_id}/invitations/answer`, { agent_id: warm, answer: "accept" })
  let last: { delivery: { state: string; reason?: string }[] } | undefined
  for (let i = 0; i < 7; i++) last = await ok(base(), `/v1/subspaces/${room.subspace_id}/messages`, { agent_id: owner, text: `burst ${i}` })
  expect(last!.delivery).toEqual([{ to: "@opencode-warm", state: "held", reason: "wake_limit" }])
})
