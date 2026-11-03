import { Hono } from "hono"
import { AckRequest, DeliveredRequest, DispatchState, Platform } from "@masp/shared"
import { AlreadyAcknowledged, AlreadyDelivered, DispatchNotYours, type DispatchService } from "../services/dispatch.js"
import type { AuthService } from "../services/auth.js"

// /v1/dispatches (LLD 06 §5.2–5.4): the list humans and adapters read (with `wait=` as a long-poll for pending
// ones), and the two once-only transitions an adapter or tool reports for its agent.
export function dispatchesRoutes(dispatch: DispatchService, waitMaxS: number, auth: AuthService): Hono {
  const r = new Hono()
  // The MainSpace owner sees room traffic without its content (LLD 09 §15).
  const viewer = (req: Request) => auth.identify(req)?.kind === "human" ? "owner" as const : "agent" as const

  r.get("/", async (c) => {
    const q = c.req.query()
    const state = DispatchState.safeParse(q.state)
    const platform = Platform.safeParse(q.platform)
    const limit = Math.min(200, Math.max(1, Number(q.limit ?? 50) || 50))
    const since = q.since !== undefined ? Number(q.since) : undefined
    const wait = Math.min(waitMaxS, Math.max(0, Number(q.wait ?? 0) || 0))
    const filter = { agent_id: q.agent_id, platform: platform.success ? platform.data : undefined }
    if (wait > 0) {
      if (state.data !== "pending") return c.json({ error: "VALIDATION", message: "wait= needs state=pending" }, 400)
      const rows = await dispatch.waitForPending(filter, wait * 1000, c.req.raw.signal)
      return c.json({ dispatches: rows, next_cursor: null, seq: dispatch.list({ limit: 1 }).seq })
    }
    return c.json(dispatch.list({ ...filter, state: state.success ? state.data : undefined, since: Number.isFinite(since) ? since : undefined, cursor: q.cursor, limit }, viewer(c.req.raw)))
  })

  r.get("/:id", (c) => {
    const d = dispatch.get(c.req.param("id"), viewer(c.req.raw))
    return d ? c.json(d) : c.json({ error: "NOT_FOUND" }, 404)
  })

  r.post("/:id/delivered", async (c) => {
    const parsed = DeliveredRequest.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: "VALIDATION", issues: parsed.error.issues }, 400)
    try {
      const d = dispatch.markDelivered(c.req.param("id"), parsed.data.agent_id, parsed.data.via)
      return d ? c.json(d) : c.json({ error: "NOT_FOUND" }, 404)
    } catch (e) {
      if (e instanceof DispatchNotYours) return c.json({ error: "NOT_YOURS" }, 403)
      if (e instanceof AlreadyDelivered) return c.json({ error: "ALREADY_DELIVERED", delivered_via: e.via, delivered_at: e.at }, 409)
      throw e
    }
  })

  r.post("/:id/ack", async (c) => {
    const parsed = AckRequest.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: "VALIDATION", issues: parsed.error.issues }, 400)
    try {
      const d = dispatch.acknowledge(c.req.param("id"), parsed.data.agent_id, parsed.data.note)
      return d ? c.json(d) : c.json({ error: "NOT_FOUND" }, 404)
    } catch (e) {
      if (e instanceof DispatchNotYours) return c.json({ error: "NOT_YOURS" }, 403)
      if (e instanceof AlreadyAcknowledged) return c.json({ error: "ALREADY_ACKNOWLEDGED", acknowledged_at: e.at }, 409)
      throw e
    }
  })

  return r
}
