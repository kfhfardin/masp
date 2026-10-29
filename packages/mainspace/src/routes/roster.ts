import { Hono } from "hono"
import { AgentsInput } from "@masp/shared"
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

// GET /v1/directory: masp_agents over plain HTTP, same input and output shapes as the tool, for adapters that serve
// the tools in process (the OpenCode plugin).
export function directoryRoutes(discovery: DiscoveryService): Hono {
  const r = new Hono()
  r.get("/", (c) => {
    const q = c.req.query()
    const parsed = AgentsInput.safeParse({
      ...(q.agent_id ? { agent_id: q.agent_id } : {}),
      active_only: q.active_only === "1" || q.active_only === "true",
      ...(q.platform ? { platform: q.platform } : {}),
      ...(q.space ? { space: q.space } : {}),
      ...(q.kind ? { kind: q.kind } : {}),
      ...(q.query ? { query: q.query } : {}),
      ...(q.cursor ? { cursor: q.cursor } : {}),
      ...(q.limit ? { limit: Number(q.limit) } : {}),
    })
    if (!parsed.success) return c.json({ error: "VALIDATION", issues: parsed.error.issues }, 400)
    return c.json(discovery.directory(parsed.data))
  })
  return r
}
