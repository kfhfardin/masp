import { Hono } from "hono"
import { ActivityRequest, AgentKind, Origin, Platform, Presence, RegisterRequest } from "@masp/shared"
import { InvalidCursor } from "../db/repository.js"
import type { RegistryService } from "../services/registry.js"

export function agentsRoutes(registry: RegistryService): Hono {
  const r = new Hono()

  r.post("/", async (c) => {
    const parsed = RegisterRequest.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: "VALIDATION", issues: parsed.error.issues }, 400)
    const result = registry.register(parsed.data)
    return c.json(result.body, result.created ? 201 : 200)
  })

  r.get("/", (c) => {
    const q = c.req.query()
    const limit = clamp(Number(q.limit ?? 100), 1, 500)
    const kind = AgentKind.safeParse(q.kind)
    const origin = Origin.safeParse(q.origin)
    const presence = Presence.safeParse(q.presence)
    const platform = Platform.safeParse(q.platform)
    try {
      const { agents, next_cursor } = registry.list({
        limit,
        cursor: q.cursor,
        directory: q.directory,
        parent_agent_id: q.parent_agent_id,
        platform: platform.success ? platform.data : undefined,
        kind: kind.success ? kind.data : undefined,
        origin: origin.success ? origin.data : undefined,
        presence: presence.success ? presence.data : undefined,
      })
      return c.json({ agents, next_cursor })
    } catch (e) {
      if (e instanceof InvalidCursor) return c.json({ error: "VALIDATION", issues: [{ path: ["cursor"] }] }, 400)
      throw e
    }
  })

  r.get("/:id", (c) => {
    const agent = registry.get(c.req.param("id"))
    return agent ? c.json(agent) : c.json({ error: "NOT_FOUND" }, 404)
  })

  // The plugin reports that the session behind this Agent just did something (and, if it changed, its title).
  r.post("/:id/activity", async (c) => {
    const parsed = ActivityRequest.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: "VALIDATION", issues: parsed.error.issues }, 400)
    const agent = registry.touch(c.req.param("id"), parsed.data.at ?? Date.now(), parsed.data.title)
    return agent ? c.json(agent) : c.json({ error: "NOT_FOUND" }, 404)
  })

  return r
}

function clamp(n: number, lo: number, hi: number): number {
  if (!Number.isFinite(n)) return lo
  return Math.min(hi, Math.max(lo, Math.trunc(n)))
}
