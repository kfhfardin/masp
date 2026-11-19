import { afterAll, beforeAll, expect, it } from "vitest"
import type { AgentIdle, AgentUsage, UsageConditions, UsageSample } from "@masp/shared"
import { authHeaders, post, registerBody, registrationHeaders, startServer, type RunningServer } from "../helpers/server.js"

// LLD 13 §8 and §9 on the real server with its defaults (5-minute cache, 30 s margin, so a pause counts from 270 s; a 600 s
// window): MASP's own requests are counted apart and stay out of the rules' input; pauses that ended inside and after the
// window are counted; the idle plan's inputs are read by the owner and that host's adapter; an idle action is recorded by
// the adapter alone, one ledger event each, with no content.
let server: RunningServer
const base = () => server.baseUrl
const now = Date.now()
const s = (secondsAgo: number, over: Partial<UsageSample> = {}): UsageSample =>
  ({ at: now - secondsAgo * 1000, provider: "openai", model: "m1", input: 10, cache_write: 200, cache_read: 150_000, output: 300, reasoning: 0, kind: "turn", ...over })
const TOKENS = 150_210 + 300   // one sample's context plus its output

beforeAll(async () => { server = await startServer() })
afterAll(async () => { await server.stop() })

const owner = async <T>(path: string): Promise<T> => { const r = await fetch(base() + path, { headers: authHeaders(base()) }); expect(r.status, path).toBe(200); return await r.json() as T }

it("I66: keep-alive and close-out samples counted apart, returns counted, the idle routes' readers and writer", async () => {
  const a = (await post(base(), registerBody({ host_session_id: "ses_i66_idle", handle: "@opencode-i66a" }))).json.agent_id as string
  const r = await fetch(`${base()}/v1/agents/${a}/usage`, { method: "POST", headers: authHeaders(base(), a, "opencode"), body: JSON.stringify({ cursor: 0, next: 1, samples: [
    s(2_000), s(1_600),                    // 400 s apart: a pause that ended inside the window
    s(900),                                // 700 s later: one that ended after it
    s(850), s(800, { kind: "keepalive" }), s(750, { kind: "closeout" }),
  ] }) })
  expect(r.status, await r.clone().text()).toBe(200)

  // The report counts MASP's requests under their own conditions, in tokens, and the pauses in requests.
  const byCondition = await owner<UsageConditions>("/v1/usage/conditions?period=1h&group=agent")
  const mine = Object.fromEntries(byCondition.rows.filter(x => x.key === a).map(x => [x.condition, [x.requests, x.tokens]]))
  expect(mine.keepalive).toEqual([1, TOKENS])
  expect(mine.closeout).toEqual([1, TOKENS])
  expect(mine.pause_return?.[0]).toBe(1)
  expect(mine.pause_late?.[0]).toBe(1)
  // The dashboard's MASP block (LLD 13 §8): MASP's tokens against everything consumed, and the pauses, over the period. This
  // server holds only this Agent's samples.
  expect(byCondition.masp).toEqual({ added: 2 * TOKENS, consumed: 6 * TOKENS, budget_pct: 1, returns: 1, late: 1 })
  // The Agent's own requests are what the page's recent list and the rules see.
  const page = await owner<AgentUsage>(`/v1/agents/${a}/usage?period=all`)
  expect(page.totals.requests).toBe(6)
  expect(page.recent.every(x => x.kind === "turn")).toBe(true)

  // The idle plan's inputs: the owner and the OpenCode adapter read them; the newest request was MASP's close-out.
  const idle = await owner<AgentIdle>(`/v1/agents/${a}/idle`)
  expect(idle).toMatchObject({ last_kind: "closeout", returns: 1, late: 1, added: 2 * TOKENS, subagent: false })
  expect(idle.consumed).toBe(6 * TOKENS)
  expect((await fetch(`${base()}/v1/agents/${a}/idle`, { headers: registrationHeaders(base(), "opencode") })).status).toBe(200)

  // Refused: an Agent's own credential on both routes, another host's adapter on both, the owner on the POST.
  const action = JSON.stringify({ action: "keepalive", outcome: "done" })
  const agentHeaders = authHeaders(base(), a, "opencode")
  expect((await fetch(`${base()}/v1/agents/${a}/idle`, { headers: agentHeaders })).status).toBe(403)
  expect((await fetch(`${base()}/v1/agents/${a}/idle`, { method: "POST", headers: agentHeaders, body: action })).status).toBe(403)
  expect((await fetch(`${base()}/v1/agents/${a}/idle`, { headers: registrationHeaders(base(), "codex") })).status).toBe(403)
  expect((await fetch(`${base()}/v1/agents/${a}/idle`, { method: "POST", headers: registrationHeaders(base(), "codex"), body: action })).status).toBe(403)
  expect((await fetch(`${base()}/v1/agents/${a}/idle`, { method: "POST", headers: authHeaders(base()), body: action })).status).toBe(403)

  // The adapter records each action: one ledger event each, outcome and reason only.
  for (const body of [{ action: "keepalive", outcome: "done" }, { action: "closeout", outcome: "failed", reason: "not_saved" }]) {
    const w = await fetch(`${base()}/v1/agents/${a}/idle`, { method: "POST", headers: registrationHeaders(base(), "opencode"), body: JSON.stringify(body) })
    expect(w.status).toBe(200)
  }
  expect((await fetch(`${base()}/v1/agents/${a}/idle`, { method: "POST", headers: registrationHeaders(base(), "opencode"), body: JSON.stringify({ action: "keepalive", outcome: "done", reason: "Free text with the user's words" }) })).status).toBe(400)
  const events = (await owner<{ events: { type: string; subject_id: string; payload: unknown }[] }>(`/v1/events?limit=1000&subject_id=${a}`)).events
  expect(events.filter(e => e.type === "agent.kept_warm").map(e => e.payload)).toEqual([{ outcome: "done" }])
  expect(events.filter(e => e.type === "agent.closed_out").map(e => e.payload)).toEqual([{ outcome: "failed", reason: "not_saved" }])
})
