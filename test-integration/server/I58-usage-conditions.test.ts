import { afterAll, beforeAll, expect, it } from "vitest"
import type { AgentUsage, Platform, UsageConditions, UsageSample, UsageWarningList } from "@masp/shared"
import { authHeaders, post, registerBody, registrationHeaders, startServer, type RunningServer } from "../helpers/server.js"

// LLD 12 §6 and §12: the new rules on posted samples, what each condition counted, and the report's read path. Exact sums of
// the posted tokens; the owner reads, an Agent never does.
let server: RunningServer
const base = () => server.baseUrl
const now = Date.now()
const s = (secondsAgo: number, over: Partial<UsageSample> = {}): UsageSample =>
  ({ at: now - secondsAgo * 1000, provider: "openai", model: "m1", input: 10, cache_write: 200, cache_read: 150_000, output: 300, reasoning: 0, kind: "turn", ...over })
const cursors = new Map<string, number>()
const report = async (agent: string, samples: UsageSample[], platform: Platform = "opencode") => {
  const cursor = cursors.get(agent) ?? 0
  const r = await fetch(`${base()}/v1/agents/${agent}/usage`, { method: "POST", headers: authHeaders(base(), agent, platform), body: JSON.stringify({ cursor, next: cursor + 1, samples }) })
  expect(r.status, await r.clone().text()).toBe(200)
  cursors.set(agent, cursor + 1)
}
const owner = async <T>(path: string): Promise<T> => { const r = await fetch(base() + path, { headers: authHeaders(base()) }); expect(r.status, path).toBe(200); return await r.json() as T }
const add = async (id: string, over = {}) => (await post(base(), registerBody({ host_session_id: id, handle: "@opencode-" + id.slice(-4), ...over }))).json.agent_id as string
const rulesOf = async (agent: string) => (await owner<UsageWarningList>("/v1/usage/warnings")).warnings.filter(w => w.agent_id === agent).map(w => w.rule).sort()

beforeAll(async () => { server = await startServer() })
afterAll(async () => { await server.stop() })

it("I58a: small_steps and large_context from twenty quick requests on a large context; each condition's exact sum", async () => {
  const a = await add("ses_i58_step")
  await report(a, Array.from({ length: 20 }, (_, i) => s(200 - i * 5)))
  expect(await rulesOf(a)).toEqual(["large_context", "small_steps"])
  const page = await owner<AgentUsage>(`/v1/agents/${a}/usage?period=1h`)
  expect(page.conditions?.find(c => c.condition === "small_steps")).toEqual({ condition: "small_steps", requests: 1, tokens: 150_000 })
  // The default window is 200,000, so the floor is 100,000: each request counted its context above it.
  expect(page.conditions?.find(c => c.condition === "large_context")).toEqual({ condition: "large_context", requests: 20, tokens: 20 * (150_210 - 100_000) })
  const byAgent = await owner<UsageConditions>("/v1/usage/conditions?period=1h&group=agent")
  expect(byAgent.rows.filter(r => r.key === a).map(r => [r.condition, r.tokens]).sort()).toEqual([["large_context", 1_004_200], ["small_steps", 150_000]])
})

it("I58b: cold_resume, model_switch and cache_miss are told apart, and model_switch raises no desktop notice", async () => {
  const cold = await add("ses_i58_cold"), switched = await add("ses_i58_swit"), missing = await add("ses_i58_miss")
  await report(cold, [s(900, { cache_read: 200_000 }), s(100, { cache_read: 0, cache_write: 200_000 })])
  await report(switched, [s(300, { cache_read: 200_000 }), s(280, { model: "m2", cache_read: 0, cache_write: 200_000 })])
  await report(missing, [s(300, { cache_read: 50_000 }), s(280, { cache_read: 50_000 }), s(260, { cache_read: 0, input: 51_000 }), s(240, { cache_read: 0, input: 52_000 })])
  expect(await rulesOf(cold)).toContain("cold_resume")
  expect(await rulesOf(cold)).not.toContain("cache_miss")
  expect(await rulesOf(switched)).toContain("model_switch")
  expect(await rulesOf(switched)).not.toContain("cache_miss")
  expect(await rulesOf(switched)).not.toContain("cold_resume")
  expect(await rulesOf(missing)).toContain("cache_miss")
  expect(await rulesOf(missing)).not.toContain("cold_resume")
  const byCondition = await owner<UsageConditions>("/v1/usage/conditions?period=1h&group=condition")
  expect(byCondition.rows.find(r => r.condition === "model_switch")).toMatchObject({ requests: 1, tokens: 200_010 })
  expect(byCondition.rows.find(r => r.condition === "cold_resume")).toMatchObject({ requests: 1, tokens: 200_010 })
  // The notice worker is not given the record-only rules.
  const unnotified = await (await fetch(`${base()}/v1/usage/warnings?unnotified=1`, { headers: registrationHeaders(base(), "opencode") })).json() as UsageWarningList
  expect(unnotified.warnings.length).toBeGreaterThan(0)
  expect(unnotified.warnings.filter(w => w.rule === "model_switch" || w.rule === "cold_resume")).toEqual([])
})

it("I58c: partial_cache names the model; output_heavy judges the Agent against its own earlier output", async () => {
  const leaky = await add("ses_i58_leak")
  await report(leaky, Array.from({ length: 10 }, (_, i) => s(100 - i * 5, { model: "leaky-model", input: 9_000, cache_read: 30_000 })))
  const partial = (await owner<UsageWarningList>("/v1/usage/warnings")).warnings.find(w => w.agent_id === leaky && w.rule === "partial_cache")
  expect(partial?.detail.model).toBe("leaky-model")

  const writer = await add("ses_i58_writ")
  // Two earlier 10-minute windows of ordinary output, then a run of requests writing far more beyond their reasoning.
  await report(writer, [s(1500, { output: 500, cache_read: 1_000 }), s(1400, { output: 500, cache_read: 1_000 }), s(900, { output: 500, cache_read: 1_000 }), s(850, { output: 500, cache_read: 1_000 })])
  await report(writer, Array.from({ length: 20 }, (_, i) => s(195 - i * 5, { output: 8_000, reasoning: 500, cache_read: 1_000 })))
  expect(await rulesOf(writer)).toContain("output_heavy")
  const thinker = await add("ses_i58_thnk")
  await report(thinker, [s(1500, { output: 500, cache_read: 1_000 }), s(1400, { output: 500, cache_read: 1_000 }), s(900, { output: 500, cache_read: 1_000 }), s(850, { output: 500, cache_read: 1_000 })])
  await report(thinker, Array.from({ length: 20 }, (_, i) => s(195 - i * 5, { output: 8_000, reasoning: 7_800, cache_read: 1_000 })))
  expect(await rulesOf(thinker)).not.toContain("output_heavy")                // reasoning alone never trips it
})

it("I58d: fan_out on the parent of four subagents reading over the floor together; the per-model rows and the rollout groups", async () => {
  const parent = await add("ses_i58_par0")
  const kids: string[] = []
  for (let i = 0; i < 4; i++) kids.push(await add(`ses_i58_kid${i}`, { host_parent_session_id: "ses_i58_par0" }))
  await report(parent, [s(60, { cache_read: 1_000 })])
  for (const kid of kids) await report(kid, [s(50, { cache_read: 3_000_000 })])
  expect(await rulesOf(parent)).toContain("fan_out")
  const conditions = await owner<UsageConditions>("/v1/usage/conditions?period=1h&group=model")
  const m1 = conditions.models.find(m => m.model === "m1" && m.platform === "opencode")!
  expect(m1.requests).toBeGreaterThan(0)
  expect(m1.reasoning_share).not.toBeNull()
  // The default rollout gives the working rules and notices to half the threads, and the report compares the two halves.
  expect(conditions.groups?.length).toBeGreaterThan(0)
  expect(conditions.groups!.every(g => g.platform === "opencode" && (g.group === 0 || g.group === 1))).toBe(true)
  expect(conditions.groups!.reduce((t, g) => t + g.agents, 0)).toBeGreaterThanOrEqual(8)   // threads only; subagents are in their thread
})

it("I58e: the report is the owner's alone", async () => {
  const a = await add("ses_i58_auth")
  for (const path of ["/v1/usage/conditions", "/v1/usage/conditions?group=agent"]) {
    expect((await fetch(base() + path, { headers: authHeaders(base(), a, "opencode") })).status, path).toBe(403)
    expect((await fetch(base() + path)).status, path).toBe(403)
  }
  expect((await fetch(`${base()}/v1/usage/conditions?group=nope`, { headers: authHeaders(base()) })).status).toBe(400)
})
