import { Hono } from "hono"
import { AgentsInput } from "@masp/shared"
import type { AuthService } from "../services/auth.js"
import type { DiscoveryService } from "../services/discovery.js"
import type { SubspaceService } from "../services/subspace.js"
import { viewerOf } from "../services/viewer.js"

// GET /v1/roster: the active table (LLD 05 §5.2). ETag so adapters poll cheaply. Titles go to agent-side callers only.
export function rosterRoutes(discovery: DiscoveryService, subspaces: SubspaceService, auth: AuthService, workingRules?: (agentID: string) => boolean, commonTools?: (agentID: string) => { names: string[]; more: number; categories: number } | undefined, ports = false, midturnMark?: (agentID: string) => string | undefined, registry?: (agentID: string) => object | undefined): Hono {
  const r = new Hono()
  r.get("/", (c) => {
    const q = c.req.query()
    const windowMin = q.window_min !== undefined ? Number(q.window_min) : undefined
    const view = discovery.active({
      windowMin: windowMin !== undefined && Number.isFinite(windowMin) && windowMin > 0 ? windowMin : undefined,
      space: q.space,
    }, viewerOf(auth.identify(c.req.raw)))
    // Box 6 Part 2: a per-agent section (subspaces, invitations) when agent_id is given; it is part of the etag so
    // a change in the caller's rooms refreshes the block, while the shared table stays shared.
    // LLD 12 §7.1: whether this Agent's block carries the working rules. Fixed per Agent, so the block never changes for it.
    // LLD 15 §6.5: the common tools, for a session given the three tools.
    const common = q.agent_id && commonTools ? commonTools(q.agent_id) : undefined
    const section = q.agent_id ? { ...subspaces.contextFor(q.agent_id), ...(workingRules ? { working_rules: workingRules(q.agent_id) } : {}), ...(common ? { common_tools: common } : {}), ...(ports ? { ports: true } : {}), ...(midturnMark?.(q.agent_id) ? { midturn_mark: midturnMark(q.agent_id) } : {}), ...(registry?.(q.agent_id) ? { registry: registry(q.agent_id) } : {}) } : undefined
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
// the tools in process (the OpenCode plugin). Titles go to agent-side callers only.
export function directoryRoutes(discovery: DiscoveryService, auth: AuthService): Hono {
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
    return c.json(discovery.directory(parsed.data, viewerOf(auth.identify(c.req.raw))))
  })
  return r
}
