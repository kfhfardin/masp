import type { Dispatch, Platform, PortJobClaim, PortJobOutcome, PortResult, PortWakeClaim, StepReport } from "@masp/shared"
import { authHeaders, registrationHeaders } from "./server.js"

// LLD 16: what the adapter worker and a Port session do over HTTP, for the tests that stand in for them.
// The server default for tests is MASP_PORTS=off (helpers/server.ts); a Port test starts its server with PORT_ENV.
export const PORT_ENV = { MASP_PORTS: "on" }

// The worker asks for jobs of its platform. Asking also tells MainSpace the worker is there.
export async function pollJobs(base: string, platform: Platform, wait = 0): Promise<PortJobClaim[]> {
  const r = await fetch(`${base}/v1/port/jobs?platform=${platform}&wait=${wait}`, { headers: registrationHeaders(base, platform) })
  if (!r.ok) throw new Error(`port jobs: HTTP ${r.status} ${await r.text()}`)
  return ((await r.json()) as { jobs: PortJobClaim[] }).jobs
}

export async function finishJob(base: string, platform: Platform, jobID: string, result: PortResult | null, more: Partial<PortJobOutcome> = {}): Promise<{ status: number; body: Record<string, unknown> }> {
  const r = await fetch(`${base}/v1/port/jobs/${jobID}/result`, { method: "POST", headers: registrationHeaders(base, platform), body: JSON.stringify({ result, input_tokens: 1200, output_tokens: 80, ...more }) })
  return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, unknown> }
}

export async function pollWakes(base: string, platform: Platform): Promise<PortWakeClaim[]> {
  const r = await fetch(`${base}/v1/port/wakes?platform=${platform}`, { headers: registrationHeaders(base, platform) })
  if (!r.ok) throw new Error(`port wakes: HTTP ${r.status} ${await r.text()}`)
  return ((await r.json()) as { wakes: PortWakeClaim[] }).wakes
}

export async function finishWake(base: string, platform: Platform, wakeID: string, ok = true): Promise<number> {
  return (await fetch(`${base}/v1/port/wakes/${wakeID}/result`, { method: "POST", headers: registrationHeaders(base, platform), body: JSON.stringify({ ok }) })).status
}

// A request made with a Port's own key: MainSpace takes it as the thread, marked `via: "port"`.
export async function asPort(base: string, key: string, path: string, body?: unknown, method = body === undefined ? "GET" : "POST"): Promise<{ status: number; body: Record<string, unknown> }> {
  const r = await fetch(base + path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${key}`, origin: base }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, unknown> }
}

// What a thread's host hooks report of its turn.
export async function reportSteps(base: string, agentID: string, platform: Platform, report: StepReport): Promise<number> {
  return (await fetch(`${base}/v1/port/steps`, { method: "POST", headers: authHeaders(base, agentID, platform), body: JSON.stringify({ agent_id: agentID, ...report }) })).status
}

// The thread's pending dispatches as its host adapter reads them.
export async function pendingOf(base: string, agentID: string, platform: Platform): Promise<Dispatch[]> {
  const r = await fetch(`${base}/v1/dispatches?state=pending&agent_id=${agentID}`, { headers: authHeaders(base, agentID, platform) })
  const body = (await r.json()) as { dispatches?: Dispatch[] } | Dispatch[]
  return Array.isArray(body) ? body : body.dispatches ?? []
}

export async function deliver(base: string, agentID: string, platform: Platform, dispatchID: string, via: string): Promise<number> {
  return (await fetch(`${base}/v1/dispatches/${dispatchID}/delivered`, { method: "POST", headers: authHeaders(base, agentID, platform), body: JSON.stringify({ agent_id: agentID, via }) })).status
}

export const sayAs = async (base: string, agentID: string, platform: Platform, room: string, text: string, to?: string[]): Promise<{ status: number; body: Record<string, unknown> }> => {
  const r = await fetch(`${base}/v1/subspaces/${room}/messages`, { method: "POST", headers: authHeaders(base, agentID, platform), body: JSON.stringify({ agent_id: agentID, text, ...(to ? { to } : {}) }) })
  return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, unknown> }
}

export const readAs = async (base: string, agentID: string, platform: Platform, room: string, query = ""): Promise<Record<string, unknown>> => {
  const r = await fetch(`${base}/v1/subspaces/${room}?agent_id=${agentID}${query}`, { headers: authHeaders(base, agentID, platform) })
  return (await r.json()) as Record<string, unknown>
}
