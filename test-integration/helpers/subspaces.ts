import { expect } from "vitest"
import { registerBody, fixtureFetch, authHeaders } from "./server.js"
import type { Platform } from "@masp/shared"

export async function request<T = Record<string, unknown>>(base: string, path: string, body?: unknown, method = body === undefined ? "GET" : "POST"): Promise<{ status: number; body: T }> {
  const r = await fixtureFetch(base + path, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { status: r.status, body: await r.json() as T }
}

// Domain fixtures explicitly consent to a prepared action. Since LLD 14 §4.9 no route prepares one, so this passes the result
// through; I33 exercises the pending boundary of approvals left from before that.
export async function consentedRequest<T = Record<string, unknown>>(base: string, path: string, body?: unknown, method?: string): Promise<{ status: number; body: T }> {
  const response = await request<Record<string, unknown>>(base, path, body, method)
  if (!response.body.approval_id) return response as { status: number; body: T }
  const input = (body ?? {}) as Record<string, unknown>
  const actor = String(input.agent_id ?? new URL(base + path).searchParams.get("agent_id"))
  const id = String(response.body.approval_id)
  const headers = authHeaders(base, actor)
  if (response.body.status === "approval_required") {
    const decided = await fetch(`${base}/v1/approvals/${id}/decision`, { method: "POST", headers, body: JSON.stringify({ decision: "approve_once" }) })
    const result = await decided.json() as Record<string, unknown>
    if (!decided.ok || result.status !== "executed") return { status: decided.ok ? 409 : decided.status, body: result as T }
  }
  const done = await fetch(`${base}/v1/approvals/${id}`, { headers })
  const result = await done.json() as { result?: Record<string, unknown> }
  if (!done.ok) return { status: done.status, body: result as T }
  if (response.body.action === "masp_subspace_accept" && (method ?? (body ? "POST" : "GET")) === "GET") return request<T>(base, path)
  return { status: 200, body: result.result as T }
}

export async function consented<T = Record<string, unknown>>(base: string, path: string, body?: unknown, method?: string): Promise<T> {
  const r = await consentedRequest<T>(base, path, body, method)
  expect(r.status, JSON.stringify(r.body)).toBeGreaterThanOrEqual(200)
  expect(r.status, JSON.stringify(r.body)).toBeLessThan(300)
  return r.body
}

export async function joinMembers(base: string, room: string, members: string[]): Promise<void> {
  for (const agent_id of members) await consented(base, `/v1/subspaces/${room}/invitations/answer`, { agent_id, answer: "accept" })
}

export async function ok<T = Record<string, unknown>>(base: string, path: string, body?: unknown, method?: string): Promise<T> {
  const r = await request<T>(base, path, body, method)
  expect(r.status, JSON.stringify(r.body)).toBeGreaterThanOrEqual(200)
  expect(r.status, JSON.stringify(r.body)).toBeLessThan(300)
  return r.body
}

export async function agents(base: string, names: string[], platform: Platform = "opencode"): Promise<string[]> {
  const ids: string[] = []
  for (const name of names) ids.push((await ok<{ agent_id: string }>(base, "/v1/agents", registerBody({ platform, host_session_id: name, handle: "@" + name }))).agent_id)
  return ids
}
