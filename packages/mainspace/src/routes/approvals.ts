import { Hono, type Context } from "hono"
import { setCookie } from "hono/cookie"
import { AuthError, OWNER_SESSION_MS, type AuthService } from "../services/auth.js"
import { SubspaceError } from "../services/subspace.js"
import type { ApprovalService } from "../services/approval.js"
import type { ContentfulStatusCode } from "hono/utils/http-status"

export function approvalsRoutes(approvals: ApprovalService, auth: AuthService): Hono {
  const r = new Hono()
  r.onError((e, c) => {
    if (e instanceof AuthError || e instanceof SubspaceError) return c.json({ error: e.code }, e.status as ContentfulStatusCode)
    throw e
  })
  // Browsers share cookies across localhost ports, so the cookie travels only to the API path and, over HTTPS, only securely.
  const ownerCookie = (c: Context, token: string) => setCookie(c, "masp_owner", token, { httpOnly: true, sameSite: "Strict", path: "/v1", maxAge: OWNER_SESSION_MS / 1000, secure: auth.expectedOrigin(c.req.raw).startsWith("https:") })
  r.post("/auth/human", async c => {
    if (!auth.sameOrigin(c.req.raw)) throw new AuthError("SAME_ORIGIN_REQUIRED", 403)
    const body = await c.req.json() as { key?: unknown }
    if (typeof body.key !== "string") throw new AuthError()
    ownerCookie(c, auth.login(body.key))
    return c.json({ signed_in: true })
  })
  // `masp-adapter dashboard`: the owner (by owner.key) gets a one-time code, opens the dashboard with it in the URL
  // fragment, and the page trades it here for the owner cookie. A code works once, within a minute.
  r.post("/auth/link", c => { auth.human(c.req.raw); return c.json(auth.loginLink()) })
  r.post("/auth/link/redeem", async c => {
    if (!auth.sameOrigin(c.req.raw)) throw new AuthError("SAME_ORIGIN_REQUIRED", 403)
    const body = await c.req.json().catch(() => ({})) as { code?: unknown }
    if (typeof body.code !== "string" || body.code.length > 100) throw new AuthError()
    ownerCookie(c, auth.redeemLink(body.code))
    return c.json({ signed_in: true })
  })
  r.post("/auth/session", async c => {
    const input = await c.req.json() as { agent_id: string }
    return c.json({ agent_token: auth.issueAgent(c.req.raw, input.agent_id) })
  })
  // LLD 14 §4.6 (Q16): the typed confirmation. Issue a code for a pending approval the form could not take to the human, take
  // the code the human typed (relayed by the host's prompt hook), and list new codes for the platform's local notice.
  r.get("/approvals/codes", c => c.json({ codes: approvals.codesToShow(String(c.req.query("platform"))) }))
  r.post("/approvals/typed", async c => {
    const { actor, platform } = auth.adapterAgent(c.req.raw)
    const input = await c.req.json() as { code?: unknown; decision?: unknown }
    if (typeof input.code !== "string" || (input.decision !== "allow" && input.decision !== "deny")) return c.json({ error: "VALIDATION" }, 400)
    return c.json(approvals.redeemTyped(actor, input.code, input.decision, `typed.${platform}`))
  })
  r.post("/approvals/:id/code", c => {
    const { actor } = auth.adapterAgent(c.req.raw)
    return c.json(approvals.typedCode(actor, c.req.param("id")) ?? { status: "not_available" })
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
