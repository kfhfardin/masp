import { Hono } from "hono"
import type { DiscoveryService } from "../services/discovery.js"

// GET /v1/roster: the active table (LLD 05 §5.2). ETag so adapters poll cheaply.
export function rosterRoutes(discovery: DiscoveryService): Hono {
  const r = new Hono()
  r.get("/", (c) => {
    const q = c.req.query()
    const windowMin = q.window_min !== undefined ? Number(q.window_min) : undefined
    const view = discovery.active({
      windowMin: windowMin !== undefined && Number.isFinite(windowMin) && windowMin > 0 ? windowMin : undefined,
      space: q.space,
    })
    c.header("ETag", view.etag)
    c.header("Cache-Control", "no-cache")
    if (c.req.header("if-none-match") === view.etag) return c.body(null, 304)
    return c.json(view)
  })
  return r
}
