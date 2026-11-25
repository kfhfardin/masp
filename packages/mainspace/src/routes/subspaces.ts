import { Hono } from "hono"
import type { ContentfulStatusCode } from "hono/utils/http-status"
import { LOCAL_PRINCIPAL_ID, Platform, SubspaceListQuery, SubspaceReadQuery, type SubspaceToolName } from "@masp/shared"
import { SubspaceError, type SubspaceService } from "../services/subspace.js"
import { AuthError, type AuthService } from "../services/auth.js"
import type { ApprovalService } from "../services/approval.js"

export function subspacesRoutes(rooms: SubspaceService, approvals: ApprovalService, auth: AuthService): Hono {
  const r = new Hono()
  r.onError((e, c) => {
    if (e instanceof SubspaceError) return c.json({ error: e.code, ...e.extra }, e.status as ContentfulStatusCode)
    if (e instanceof AuthError) return c.json({ error: e.code }, e.status as ContentfulStatusCode)
    if (e.name === "ZodError") return c.json({ error: "VALIDATION" }, 400)
    throw e
  })
  r.get("/", c => {
    const q = SubspaceListQuery.parse(c.req.query())
    const caller = auth.identify(c.req.raw)
    if (q.scope === "all") return c.json(rooms.listPage(caller?.kind === "agent" ? caller.agentID : undefined, "all", q.state, q.limit, q.cursor))
    if (caller?.kind === "human") return c.json(rooms.listPage(undefined, "all", q.state, q.limit, q.cursor))
    const agent = auth.agent(c.req.raw, q.agent_id)
    return c.json(rooms.listPage(agent.agentID, "mine", q.state, q.limit, q.cursor))
  })
  r.get("/:id", async c => {
    const q = SubspaceReadQuery.parse(c.req.query())
    const caller = auth.identify(c.req.raw)
    if (caller?.kind === "human") return c.json(rooms.read(c.req.param("id"), LOCAL_PRINCIPAL_ID, q.since_seq, q.limit))
    // LLD 12 §9.4: with wait_s the answer may come only when a message arrives; a closed connection ends the wait.
    const out = await approvals.command(auth.agent(c.req.raw, q.agent_id), "masp_subspace_read", { subspace_id: c.req.param("id"), since_seq: q.since_seq, limit: q.limit, details: q.details !== undefined, ...(q.wait_s !== undefined ? { wait_s: q.wait_s } : {}) }, c.req.raw.signal)
    return c.json(out as object, out && typeof out === "object" && "approval_id" in out ? 202 : 200)
  })
  // LLD 14 §13.4 (owner, 2026-11-23): the owner Agent's user typed `approved`, relayed by its host's prompt hook under the host's
  // adapter credential for that Agent (never a model-held call token). The prompt itself is not sent.
  r.post("/continue", c => c.json(rooms.continueHeld(auth.adapterAgent(c.req.raw).actor.agentID)))
  const commands: [string, SubspaceToolName][] = [
    ["/", "masp_subspace_open"], ["/:id/messages", "masp_subspace_say"], ["/:id/secrets", "masp_secret_put"],
    ["/:id/invitations", "masp_subspace_invite"], ["/:id/requests", "masp_subspace_request"],
    ["/:id/leave", "masp_subspace_leave"], ["/:id/remove", "masp_subspace_remove"], ["/:id/close", "masp_subspace_close"],
    ["/:id/secrets/:name/take", "masp_secret_take"],
  ]
  for (const [path, name] of commands) r.post(path, async c => {
    const input = await c.req.json() as Record<string, unknown>
    const caller = auth.identify(c.req.raw)
    // LLD 09 §15: the MainSpace owner neither reads nor posts room content; it reaches agents by owner dispatch.
    if (caller?.kind === "human") return c.json({ error: "CONTENT_PRIVATE" }, 403)
    const out = approvals.command(auth.agent(c.req.raw, typeof input.agent_id === "string" ? input.agent_id : undefined), name, { ...input, subspace_id: c.req.param("id"), ...(c.req.param("name") ? { name: c.req.param("name") } : {}) })
    return c.json(out as object, out && typeof out === "object" && "approval_id" in out ? 202 : 200)
  })
  for (const kind of ["invitations", "requests"] as const) r.post(`/:id/${kind}/answer`, async c => {
    const input = await c.req.json() as Record<string, unknown>
    const name = kind === "invitations" ? (input.answer === "accept" ? "masp_subspace_accept" : "masp_subspace_decline") : (input.answer === "approve" ? "masp_subspace_approve" : "masp_subspace_deny")
    if (!(kind === "invitations" ? ["accept", "decline"] : ["approve", "deny"]).includes(String(input.answer))) return c.json({ error: "VALIDATION" }, 400)
    const out = approvals.command(auth.agent(c.req.raw, String(input.agent_id)), name, { ...input, subspace_id: c.req.param("id") })
    return c.json(out as object, out && typeof out === "object" && "approval_id" in out ? 202 : 200)
  })
  r.put("/:id/fields/:name", async c => {
    const input = await c.req.json() as Record<string, unknown>
    const out = approvals.command(auth.agent(c.req.raw, String(input.agent_id)), "masp_field_set", { ...input, subspace_id: c.req.param("id"), name: c.req.param("name") })
    return c.json(out as object, out && typeof out === "object" && "approval_id" in out ? 202 : 200)
  })
  return r
}

// GET /v1/invitations?platform=: LLD 10 §10, the pending invitations of one platform's Agents for its adapter's local
// notification. server.ts admits only that platform's adapter credential.
export function invitationsRoutes(rooms: SubspaceService): Hono {
  const r = new Hono()
  r.get("/", c => {
    const platform = Platform.safeParse(c.req.query("platform"))
    if (!platform.success) return c.json({ error: "VALIDATION" }, 400)
    return c.json({ invitations: rooms.pendingInvitationsOn(platform.data) })
  })
  return r
}
