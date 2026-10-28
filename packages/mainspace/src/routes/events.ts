import { Hono } from "hono"
import type { RegistryService } from "../services/registry.js"

export function eventsRoutes(registry: RegistryService): Hono {
  const r = new Hono()

  r.get("/", (c) => {
    const q = c.req.query()
    const since = Math.max(0, Math.trunc(Number(q.since ?? 0)) || 0)
    const limit = Math.min(1000, Math.max(1, Math.trunc(Number(q.limit ?? 200)) || 200))
    return c.json(registry.events({ since, limit, type: q.type, subject_id: q.subject_id }))
  })

  return r
}
