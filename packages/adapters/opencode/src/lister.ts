import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { SessionListInput, SessionListOutput } from "./types.js"

export type SessionLister = (input?: SessionListInput) => Promise<SessionListOutput>

interface ServiceRegistration {
  url: string
  password: string
  version?: string
}

// OpenCode's background service registers itself here (documented in its troubleshooting guide).
export function serviceRegistrationPath(env: NodeJS.ProcessEnv = process.env): string {
  const state = env.XDG_STATE_HOME ?? join(env.HOME ?? env.USERPROFILE ?? homedir(), ".local", "state")
  return join(state, "opencode", "service.json")
}

export function readServiceRegistration(path = serviceRegistrationPath()): ServiceRegistration | undefined {
  try {
    if (!existsSync(path)) return undefined
    const j = JSON.parse(readFileSync(path, "utf8")) as Partial<ServiceRegistration>
    return typeof j.url === "string" && typeof j.password === "string" ? { url: j.url, password: j.password, ...(j.version ? { version: j.version } : {}) } : undefined
  } catch {
    return undefined
  }
}

// Lists sessions through the service's own HTTP API: GET /api/session, Basic auth "opencode:<password>".
// Used when the plugin runtime predates ctx.session.list (OpenCode < 2.2.0). Same output shape.
export function httpSessionLister(reg: ServiceRegistration, fetchImpl: typeof fetch = fetch): SessionLister {
  const headers = { authorization: "Basic " + Buffer.from(`opencode:${reg.password}`).toString("base64") }
  return async (input = {}) => {
    const q = new URLSearchParams()
    q.set("limit", String(input.limit ?? 100))
    if (input.cursor) q.set("cursor", input.cursor)
    if (input.archived !== undefined) q.set("archived", String(input.archived))
    const res = await fetchImpl(`${reg.url.replace(/\/+$/, "")}/api/session?${q}`, { headers, signal: AbortSignal.timeout(10_000) })
    if (!res.ok) throw new Error(`GET /api/session failed: HTTP ${res.status}`)
    return (await res.json()) as SessionListOutput
  }
}
