import { Hono } from "hono"
import { AgentsInput } from "@masp/shared"
import type { DiscoveryService } from "../services/discovery.js"
import type { SubspaceService } from "../services/subspace.js"

// GET /v1/roster: the active table (LLD 05 §5.2). ETag so adapters poll cheaply.
export function rosterRoutes(discovery: DiscoveryService, subspaces: SubspaceService): Hono {
  const r = new Hono()
  r.get("/", (c) => {
    const q = c.req.query()
    const windowMin = q.window_min !== undefined ? Number(q.window_min) : undefined
    const view = discovery.active({
      windowMin: windowMin !== undefined && Number.isFinite(windowMin) && windowMin > 0 ? windowMin : undefined,
      space: q.space,
    })
    // Box 6 Part 2: a per-agent section (subspaces, invitations) when agent_id is given; it is part of the etag so
    // a change in the caller's rooms refreshes the block, while the shared table stays shared.
    const section = q.agent_id ? subspaces.contextFor(q.agent_id) : undefined
    const etag = section ? view.etag.replace(/"$/, "-" + fingerprint(section) + '"') : view.etag
    c.header("ETag", etag)
    c.header("Cache-Control", "no-cache")
    if (c.req.header("if-none-match") === etag) return c.body(null, 304)
    return c.json(section ? { ...view, etag, subspaces: section } : view)
  })
  return r
}

function fingerprint(section: unknown): string {
  let h = 0
  for (const ch of JSON.stringify(section)) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return h.toString(16)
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
