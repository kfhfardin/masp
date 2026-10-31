import { Hono } from "hono"
import type { ContentfulStatusCode } from "hono/utils/http-status"
import { LOCAL_PRINCIPAL_ID, RevealFileRequest, SubspaceListQuery, SubspaceReadQuery, type SubspaceToolName } from "@masp/shared"
import { SubspaceError, type SubspaceService } from "../services/subspace.js"
import { FileLocationError, revealFileLocation } from "../services/shared-files.js"
import { AuthError, type AuthService } from "../services/auth.js"
import type { ApprovalService } from "../services/approval.js"

export function subspacesRoutes(rooms: SubspaceService, approvals: ApprovalService, auth: AuthService): Hono {
  const r = new Hono()
  r.onError((e, c) => {
    if (e instanceof SubspaceError) return c.json({ error: e.code, ...e.extra }, e.status as ContentfulStatusCode)
    if (e instanceof AuthError || e instanceof FileLocationError) return c.json({ error: e.code }, e.status as ContentfulStatusCode)
    if (e.name === "ZodError") return c.json({ error: "VALIDATION" }, 400)
    throw e
  })
  r.get("/", c => {
    const q = SubspaceListQuery.parse(c.req.query())
    const caller = auth.identify(c.req.raw)
    if (q.scope === "all") return c.json(rooms.listPage(caller?.kind === "agent" ? caller.agentID : undefined, "all", q.state, q.limit, q.cursor))
    if (caller?.kind === "human") return c.json(rooms.listPage(LOCAL_PRINCIPAL_ID, "mine", q.state, q.limit, q.cursor))
    const agent = auth.agent(c.req.raw, q.agent_id)
    return c.json(rooms.listPage(agent.agentID, "mine", q.state, q.limit, q.cursor))
  })
  r.get("/:id", c => {
    const q = SubspaceReadQuery.parse(c.req.query())
    const caller = auth.identify(c.req.raw)
    if (caller?.kind === "human") return c.json(rooms.read(c.req.param("id"), LOCAL_PRINCIPAL_ID, q.since_seq, q.limit))
    const out = approvals.command(auth.agent(c.req.raw, q.agent_id), "masp_subspace_read", { subspace_id: c.req.param("id"), since_seq: q.since_seq, limit: q.limit })
    return c.json(out as object, out && typeof out === "object" && "approval_id" in out ? 202 : 200)
  })
  const commands: [string, SubspaceToolName][] = [
    ["/", "masp_subspace_open"], ["/:id/messages", "masp_subspace_say"], ["/:id/secrets", "masp_secret_put"],
    ["/:id/invitations", "masp_subspace_invite"], ["/:id/requests", "masp_subspace_request"],
    ["/:id/leave", "masp_subspace_leave"], ["/:id/remove", "masp_subspace_remove"], ["/:id/close", "masp_subspace_close"],
    ["/:id/secrets/:name/take", "masp_secret_take"],
  ]
  for (const [path, name] of commands) r.post(path, async c => {
    const input = await c.req.json() as Record<string, unknown>
    const caller = auth.identify(c.req.raw)
    if (caller?.kind === "human" && name === "masp_subspace_say") {
      auth.human(c.req.raw)
      if (typeof input.text !== "string" || input.text.length > 16000) return c.json({ error: "VALIDATION" }, 400)
      return c.json(rooms.say(c.req.param("id")!, { agent_id: LOCAL_PRINCIPAL_ID, text: input.text }), 201)
    }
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
  r.post("/:id/files/reveal", async c => {
    auth.human(c.req.raw)
    const req = RevealFileRequest.parse(await c.req.json())
    if (!rooms.sharedFiles(c.req.param("id"), LOCAL_PRINCIPAL_ID).some(f => f.message_id === req.message_id && f.path === req.path)) return c.json({ error: "FILE_NOT_SHARED" }, 404)
    await revealFileLocation(req.path)
    return c.json({ opened: true })
  })
  return r
}
