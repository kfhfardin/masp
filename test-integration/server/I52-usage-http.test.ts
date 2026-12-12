import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import Database from "better-sqlite3"
import { afterAll, beforeAll, expect, it } from "vitest"
import type { AgentUsage, Platform, UsageMetrics, UsageRows, UsageSample, UsageWarningList } from "@masp/shared"
import { authHeaders, post, registerBody, registrationHeaders, startServer, type RunningServer } from "../helpers/server.js"

// LLD 11: every usage path against the real server and database. Usage is reported by an Agent's adapter and read only by
// the owner; nothing about it ever reaches an Agent.
const dataDir = mkdtempSync(join(tmpdir(), "masp-i52-"))
let server: RunningServer
let a: string, child: string, b: string
const now = Date.now()
const base = () => server.baseUrl

const sample = (minutesAgo: number, over: Partial<UsageSample> = {}): UsageSample =>
  ({ at: now - minutesAgo * 60_000, provider: "anthropic", model: "claude-opus-5-5", input: 10, cache_write: 100, cache_read: 1_000, output: 50, reasoning: 0, kind: "turn", ...over })
const report = (agent: string, platform: Platform, body: unknown, headers = authHeaders(base(), agent, platform)) =>
  fetch(`${base()}/v1/agents/${agent}/usage`, { method: "POST", headers, body: JSON.stringify(body) })
const owner = async <T>(path: string): Promise<T> => {
  const r = await fetch(base() + path, { headers: authHeaders(base()) })
  expect(r.status, path).toBe(200)
  return await r.json() as T
}

beforeAll(async () => {
  server = await startServer({ dataDir })
  a = (await post(base(), registerBody({ host_session_id: "ses_usage_a", handle: "@opencode-a001" }))).json.agent_id
  child = (await post(base(), registerBody({ host_session_id: "ses_usage_c", host_parent_session_id: "ses_usage_a", handle: "@opencode-c001" }))).json.agent_id
  b = (await post(base(), registerBody({ platform: "claude-code", host_session_id: "7f1e0c2a-0000-4000-8000-0000000000b2", handle: "@claude-b002" }))).json.agent_id
})
afterAll(async () => { await server.stop(); rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) })

it("I52a: a report counts once from the cursor MainSpace holds; repeats, overlaps, bad bodies and the wrong caller are refused", async () => {
  const first = { cursor: 0, next: 100, samples: [sample(20), sample(15, { model: "claude-haiku-5-5", output: 7 })] }
  expect(await (await report(a, "opencode", first)).json()).toEqual({ cursor: 100 })
  const again = await report(a, "opencode", first)
  expect(again.status).toBe(409)
  expect(await again.json()).toEqual({ error: "USAGE_CURSOR", expected: 100 })
  expect((await report(a, "opencode", { cursor: 50, next: 150, samples: [sample(10)] })).status).toBe(409)
  expect((await report(a, "opencode", { cursor: 100, next: 90, samples: [] })).status).toBe(400)
  expect((await report(a, "opencode", { cursor: 100, next: 120, samples: [{ ...sample(9), input: -1 }] })).status).toBe(400)
  expect((await report(a, "opencode", first, authHeaders(base()))).status).toBe(403)                 // the owner never reports for an Agent
  expect((await report(a, "opencode", first, authHeaders(base(), b, "claude-code"))).status).toBe(403)   // nor does another Agent
  expect((await report("agt_missing", "opencode", first)).status).toBe(403)

  const page = await owner<AgentUsage>(`/v1/agents/${a}/usage`)
  expect(page.totals).toMatchObject({ requests: 2, input: 20, cache_write: 200, cache_read: 2_000, output: 57 })
  expect(page.models.map(m => m.model).sort()).toEqual(["claude-haiku-5-5", "claude-opus-5-5"])
  expect((await fetch(`${base()}/v1/agents/${a}/usage`, { headers: authHeaders(base(), a, "opencode") })).status).toBe(403)
})

it("I52b: warnings for the owner as rows and ledger events, never a dispatch; an adapter marks only its own host's, once", async () => {
  // child: the prompt grows by 90k tokens over four requests.
  const growing = [0, 1, 2, 3].map(i => sample(8 - i, { cache_read: 10_000 + i * 30_000 }))
  expect((await report(child, "opencode", { cursor: 0, next: 4, samples: growing })).status).toBe(200)
  // b: the cache worked, then twice a request sent its whole prompt uncached.
  const missing = [sample(9, { cache_read: 50_000 }), sample(8, { cache_read: 50_000 }), sample(7, { cache_read: 0, input: 51_200 }), sample(6, { cache_read: 0, input: 52_000 })]
  expect((await report(b, "claude-code", { cursor: 0, next: 4_096, samples: missing })).status).toBe(200)

  const all = await owner<UsageWarningList>("/v1/usage/warnings")
  expect(all.warnings.map(w => [w.agent_id, w.rule]).sort()).toEqual([[b, "cache_miss"], [child, "context_growth"]].sort())
  const events = await owner<{ events: { type: string; subject_id: string }[] }>("/v1/events?limit=500")
  expect(events.events.filter(e => e.type === "usage.warning").map(e => e.subject_id).sort()).toEqual([b, child].sort())
  for (const id of [a, child, b]) expect((await owner<{ dispatches: unknown[] }>(`/v1/dispatches?agent_id=${id}`)).dispatches).toEqual([])

  const claude = registrationHeaders(base(), "claude-code"), opencode = registrationHeaders(base(), "opencode")
  const listed = await (await fetch(`${base()}/v1/usage/warnings?unnotified=1`, { headers: claude })).json() as UsageWarningList
  expect(listed.warnings.map(w => w.agent_id)).toEqual([b])
  const id = listed.warnings[0]!.warning_id
  const mark = (headers: Record<string, string>) => fetch(`${base()}/v1/usage/warnings/${id}/notified`, { method: "POST", headers })
  expect((await mark(opencode)).status).toBe(404)                                        // another host's adapter
  expect(await (await mark(claude)).json()).toEqual({ notified: true })
  expect(await (await mark(claude)).json()).toEqual({ notified: false })
  expect((await (await fetch(`${base()}/v1/usage/warnings?unnotified=1`, { headers: claude })).json() as UsageWarningList).warnings).toEqual([])
  expect((await fetch(`${base()}/v1/usage/warnings`, { headers: authHeaders(base(), b, "claude-code") })).status).toBe(403)
  expect((await fetch(`${base()}/v1/usage/warnings`)).status).toBe(401)
})

it("I52c: metrics, grouped totals and the per-Agent page; reads are the owner's only", async () => {
  const m = await owner<UsageMetrics>("/v1/usage/metrics?period=1h&measure=total")
  expect(m.top.map(t => t.agent_id)).toEqual([child, b, a])            // about 221k, 203k and 2k tokens
  expect(m.top[0]!.totals.requests).toBe(4)
  expect(m.totals.requests).toBe(10)
  const rolled = await owner<UsageMetrics>("/v1/usage/metrics?period=1h&measure=output&rollup=1")
  expect(rolled.top.map(t => t.agent_id).sort()).toEqual([a, b].sort())                    // the subagent counted in its thread
  expect(rolled.top.find(t => t.agent_id === a)!.totals.requests).toBe(6)

  const byModel = await owner<UsageRows>(`/v1/usage?group=model&from=${now - 3_600_000}`)
  expect(byModel.rows.map(r => r.key).sort()).toEqual(["anthropic/claude-haiku-5-5", "anthropic/claude-opus-5-5"])
  const family = await owner<UsageRows>(`/v1/usage?group=agent&from=${now - 3_600_000}&root=${a}`)
  expect(family.rows.map(r => r.key).sort()).toEqual([a, child].sort())
  expect((await owner<AgentUsage>(`/v1/agents/${a}/usage?period=1h`)).subagents.map(s => [s.agent_id, s.totals.requests])).toEqual([[child, 4]])

  // A new report shows on the next request once the five-second answer cache has passed.
  expect((await report(a, "opencode", { cursor: 100, next: 200, samples: [sample(1, { output: 1_000_000 })] })).status).toBe(200)
  await new Promise(r => setTimeout(r, 5_200))
  expect((await owner<UsageMetrics>("/v1/usage/metrics?period=1h&measure=output")).top[0]!.agent_id).toBe(a)

  for (const path of ["/v1/usage/metrics", "/v1/usage", `/v1/agents/${a}/usage`]) {
    expect((await fetch(base() + path, { headers: authHeaders(base(), a, "opencode") })).status, path).toBe(403)
    expect((await fetch(base() + path)).status, path).toBe(403)                              // no credential: refused like every owner route
  }
  expect((await fetch(`${base()}/v1/usage/metrics?period=2h`, { headers: authHeaders(base()) })).status).toBe(400)
})

it("I52d: usage is kept across a restart, in schema v9", async () => {
  const before = await owner<AgentUsage>(`/v1/agents/${a}/usage?period=all`)
  await server.stop()
  const check = new Database(join(dataDir, "masp.db"), { readonly: true })
  try { expect(check.prepare("SELECT version FROM schema_version").get()).toEqual({ version: 12 }) } finally { check.close() }
  server = await startServer({ dataDir })
  const after = await owner<AgentUsage>(`/v1/agents/${a}/usage?period=all`)
  expect(after.totals).toEqual(before.totals)
  expect(after.models).toEqual(before.models)
  expect(await (await report(a, "opencode", { cursor: 200, next: 210, samples: [] })).json()).toEqual({ cursor: 210 })
})

it("I52e: GET /v1/usage/status tells doctor whether a host's active Agents are reporting, to the owner or that host's adapter only", async () => {
  const quiet = (await post(base(), registerBody({ host_session_id: "ses_usage_quiet", handle: "@opencode-q003" }))).json.agent_id
  expect(quiet).toMatch(/^agt_/)
  const status = (platform: string, headers: Record<string, string>) => fetch(`${base()}/v1/usage/status?platform=${platform}`, { headers })
  const open = await (await status("opencode", registrationHeaders(base(), "opencode"))).json()
  expect(open).toMatchObject({ platform: "opencode", window_ms: 86_400_000, active_agents: 3, reporting_agents: 2 })
  expect(open.last_usage_at).toBeGreaterThan(now - 3_600_000)
  expect(await (await status("codex", authHeaders(base()))).json()).toMatchObject({ platform: "codex", active_agents: 0, reporting_agents: 0, last_usage_at: null })
  expect((await status("claude-code", registrationHeaders(base(), "opencode"))).status).toBe(403)   // another host's adapter
  expect((await status("opencode", authHeaders(base(), a, "opencode"))).status).toBe(403)           // an Agent
  expect((await status("opencode", {})).status).toBe(401)
  expect((await status("nope", authHeaders(base()))).status).toBe(400)
})
