import { Hono } from "hono"
import { ActivityRequest, AgentKind, CreateDispatchRequest, DescribeRequest, DispatchState, Origin, Platform, Presence, RegisterRequest } from "@masp/shared"
import { InvalidCursor } from "../db/repository.js"
import { HandleTaken, type DiscoveryService } from "../services/discovery.js"
import type { DispatchService } from "../services/dispatch.js"
import type { SubspaceService } from "../services/subspace.js"
import type { AuthService } from "../services/auth.js"
import type { RegistryService } from "../services/registry.js"
import { forViewer, viewerOf } from "../services/viewer.js"

// LLD 12: what else an activity report tells MainSpace (the usage service's compaction count, the waiting bound's reset).
export interface ActivityHooks { compacted?: ((agentID: string) => void) | undefined; prompt?: ((agentID: string) => void) | undefined; ended?: ((agentID: string, at: number) => void) | undefined }

export function agentsRoutes(registry: RegistryService, discovery: DiscoveryService, dispatch: DispatchService, subspaces: SubspaceService, auth: AuthService, hooks: ActivityHooks = {}): Hono {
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
    const presence = Presence.safeParse(q.active_only === "1" || q.active_only === "true" ? "online" : q.presence)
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
      const viewer = viewerOf(auth.identify(c.req.raw))
      return c.json({ agents: agents.map((a) => forViewer(a, viewer)), next_cursor })
    } catch (e) {
      if (e instanceof InvalidCursor) return c.json({ error: "VALIDATION", issues: [{ path: ["cursor"] }] }, 400)
      throw e
    }
  })

  r.get("/:id", (c) => {
    const agent = registry.get(c.req.param("id"))
    return agent ? c.json(forViewer(agent, viewerOf(auth.identify(c.req.raw)))) : c.json({ error: "NOT_FOUND" }, 404)
  })

  // The adapter reports that the session behind this Agent just did something (and, if changed, its title), or
  // that the host compacted its context (LLD 09: the next context carries its recovery digest).
  r.post("/:id/activity", async (c) => {
    const parsed = ActivityRequest.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: "VALIDATION", issues: parsed.error.issues }, 400)
    const agent = registry.touch(c.req.param("id"), parsed.data.at ?? Date.now(), parsed.data.title)
    if (agent && parsed.data.compacted) { subspaces.recordCompaction(agent.agent_id, agent.platform); hooks.compacted?.(agent.agent_id) }
    // LLD 12 §9.4: a new prompt from the user ends the unattended stretch of waiting in turn.
    if (agent && parsed.data.prompt) hooks.prompt?.(agent.agent_id)
    // LLD 14 §13.8: the host ended the session; its held-message notice is shown once until it is active again.
    if (agent && parsed.data.ended) hooks.ended?.(agent.agent_id, parsed.data.at ?? Date.now())
    return agent ? c.json(agent) : c.json({ error: "NOT_FOUND" }, 404)
  })

  // The receipt that a recovery digest reached the Agent's model. Reading the roster offers the digest; only this marks it
  // delivered, so a response that never arrived is offered again.
  r.post("/:id/recovery", async (c) => {
    const body = await c.req.json().catch(() => ({})) as { compaction?: unknown }
    if (typeof body.compaction !== "number" || !Number.isInteger(body.compaction)) return c.json({ error: "VALIDATION" }, 400)
    if (!registry.get(c.req.param("id"))) return c.json({ error: "NOT_FOUND" }, 404)
    return c.json({ delivered: subspaces.recoveryDelivered(c.req.param("id"), body.compaction) })
  })

  // Box 2: masp_whoami over plain HTTP, for adapters that serve the tools in process.
  r.get("/:id/whoami", (c) => {
    const me = discovery.whoami(c.req.param("id"))
    return me ? c.json(me) : c.json({ error: "NOT_FOUND" }, 404)
  })

  // Box 6 Part 1: the Principal sends work to this agent; and the agent's own dispatch list.
  r.post("/:id/dispatches", async (c) => {
    const parsed = CreateDispatchRequest.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: "VALIDATION", issues: parsed.error.issues }, 400)
    const out = dispatch.create(c.req.param("id"), parsed.data)
    return out ? c.json(out.dispatch, out.created ? 201 : 200) : c.json({ error: "NOT_FOUND" }, 404)
  })

  r.get("/:id/dispatches", (c) => {
    if (!registry.get(c.req.param("id"))) return c.json({ error: "NOT_FOUND" }, 404)
    const state = DispatchState.safeParse(c.req.query("state"))
    const limit = Math.min(200, Math.max(1, Number(c.req.query("limit") ?? 50) || 50))
    return c.json(dispatch.list({ agent_id: c.req.param("id"), state: state.success ? state.data : undefined, limit }, auth.identify(c.req.raw)?.kind === "human" ? "owner" : "agent"))
  })

  // Box 2: the agent's own handle and summary.
  r.post("/:id/describe", async (c) => {
    const parsed = DescribeRequest.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: "VALIDATION", issues: parsed.error.issues }, 400)
    try {
      const entry = discovery.describe(c.req.param("id"), parsed.data)
      return entry ? c.json(entry) : c.json({ error: "NOT_FOUND" }, 404)
    } catch (e) {
      if (e instanceof HandleTaken) return c.json({ error: "HANDLE_TAKEN", by: e.by }, 409)
      throw e
    }
  })

  return r
}

function clamp(n: number, lo: number, hi: number): number {
  if (!Number.isFinite(n)) return lo
  return Math.min(hi, Math.max(lo, Math.trunc(n)))
}
