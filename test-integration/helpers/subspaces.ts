import { expect } from "vitest"
import { registerBody } from "./server.js"

export async function request<T = Record<string, unknown>>(base: string, path: string, body?: unknown, method = body === undefined ? "GET" : "POST"): Promise<{ status: number; body: T }> {
  const r = await fetch(base + path, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { status: r.status, body: await r.json() as T }
}

export async function ok<T = Record<string, unknown>>(base: string, path: string, body?: unknown, method?: string): Promise<T> {
  const r = await request<T>(base, path, body, method)
  expect(r.status, JSON.stringify(r.body)).toBeGreaterThanOrEqual(200)
  expect(r.status, JSON.stringify(r.body)).toBeLessThan(300)
  return r.body
}

export async function agents(base: string, names: string[]): Promise<string[]> {
  const ids: string[] = []
  for (const name of names) ids.push((await ok<{ agent_id: string }>(base, "/v1/agents", registerBody({ host_session_id: name, handle: "@" + name }))).agent_id)
  return ids
}
