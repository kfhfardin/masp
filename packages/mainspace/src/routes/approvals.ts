import { Hono } from "hono"
import { setCookie } from "hono/cookie"
import { AuthError, type AuthService } from "../services/auth.js"
import { SubspaceError } from "../services/subspace.js"
import type { ApprovalService } from "../services/approval.js"
import type { ContentfulStatusCode } from "hono/utils/http-status"

export function approvalsRoutes(approvals: ApprovalService, auth: AuthService): Hono {
  const r = new Hono()
  r.onError((e, c) => {
    if (e instanceof AuthError || e instanceof SubspaceError) return c.json({ error: e.code }, e.status as ContentfulStatusCode)
    throw e
  })
  r.post("/auth/human", async c => {
    if (!auth.sameOrigin(c.req.raw)) throw new AuthError("SAME_ORIGIN_REQUIRED", 403)
    const body = await c.req.json() as { key?: unknown }
    if (typeof body.key !== "string") throw new AuthError()
    // Browsers share cookies across localhost ports, so the cookie travels only to the API path and, over HTTPS, only securely.
    setCookie(c, "masp_owner", auth.login(body.key), { httpOnly: true, sameSite: "Strict", path: "/v1", maxAge: 28800, secure: auth.expectedOrigin(c.req.raw).startsWith("https:") })
    return c.json({ signed_in: true })
  })
  r.post("/auth/session", async c => {
    const input = await c.req.json() as { agent_id: string }
    return c.json({ agent_token: auth.issueAgent(c.req.raw, input.agent_id) })
  })
  r.get("/approvals/:id/preview", c => c.json(approvals.preview(auth.adapterDecision(c.req.raw), c.req.param("id"))))
  r.get("/approvals/:id", c => c.json(approvals.status(auth.agent(c.req.raw), c.req.param("id") === "pending" ? undefined : c.req.param("id")) ?? { status: "no_pending_approval" }))
  r.post("/approvals/:id/decision", async c => {
    const actor = auth.adapterDecision(c.req.raw)
    const input = await c.req.json() as { decision: unknown; collect?: unknown }
    if (input.decision !== "approve_once" && input.decision !== "deny") return c.json({ error: "VALIDATION" }, 400)
    const result = approvals.decide(actor, c.req.param("id"), input.decision, "opencode.permission")
    return c.json(input.collect === true ? approvals.status(actor, result.approval_id) : result)
  })
  return r
}
