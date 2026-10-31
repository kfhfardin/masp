import { Hono } from "hono"
import type { ContentfulStatusCode } from "hono/utils/http-status"
import {
  CloseRequest,
  FieldSetRequest,
  InvitationAnswer,
  InviteRequest,
  JoinRequest,
  LeaveRequest,
  LOCAL_PRINCIPAL_ID,
  OpenSubspaceRequest,
  RemoveRequest,
  RequestAnswer,
  SayRequest,
  SecretPutRequest,
  SubspaceListQuery,
  SubspaceReadQuery,
  RevealFileRequest,
} from "@masp/shared"
import { SubspaceError, type SubspaceService } from "../services/subspace.js"
import { FileLocationError, revealFileLocation } from "../services/shared-files.js"

// /v1/subspaces (LLD 07 §5.1). Every handler: parse, one service call, map SubspaceError to its status.
export function subspacesRoutes(subspaces: SubspaceService): Hono {
  const r = new Hono()

  r.onError((e, c) => {
    if (e instanceof SubspaceError) return c.json({ error: e.code, ...e.extra }, e.status as ContentfulStatusCode)
    if (e instanceof FileLocationError) return c.json({ error: e.code }, e.status as ContentfulStatusCode)
    throw e
  })

  const body = async <T>(c: { req: { json(): Promise<unknown> } }, schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: unknown } } }): Promise<T> => {
    const parsed = schema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) throw new SubspaceError("VALIDATION", 400, { issues: parsed.error.issues })
    return parsed.data
  }

  r.post("/", async (c) => {
    const req = await body(c, OpenSubspaceRequest)
    const out = subspaces.open(req)
    return c.json(out.subspace, out.created ? 201 : 200)
  })

  r.get("/", (c) => {
    const parsed = SubspaceListQuery.safeParse(c.req.query())
    if (!parsed.success) return c.json({ error: "VALIDATION", issues: parsed.error.issues }, 400)
    const q = parsed.data
    if (q.scope === "mine" && !q.agent_id) return c.json({ error: "VALIDATION", message: "scope=mine needs agent_id" }, 400)
    return c.json(subspaces.listPage(q.agent_id, q.scope, q.state, q.limit, q.cursor))
  })

  r.get("/:id", (c) => {
    const parsed = SubspaceReadQuery.safeParse(c.req.query())
    if (!parsed.success) return c.json({ error: "VALIDATION", issues: parsed.error.issues }, 400)
    const q = parsed.data
    const caller = q.agent_id ?? LOCAL_PRINCIPAL_ID
    return c.json(subspaces.read(c.req.param("id"), caller, q.since_seq, q.limit))
  })

  r.post("/:id/messages", async (c) => {
    const req = await body(c, SayRequest)
    return c.json(subspaces.say(c.req.param("id"), req), 201)
  })

  r.post("/:id/files/reveal", async (c) => {
    // This is a local dashboard action; cross-origin pages cannot drive the file manager.
    if (c.req.header("origin") !== new URL(c.req.url).origin) return c.json({ error: "SAME_ORIGIN_REQUIRED" }, 403)
    const req = await body(c, RevealFileRequest)
    const files = subspaces.sharedFiles(c.req.param("id"), LOCAL_PRINCIPAL_ID)
    if (!files.some(f => f.message_id === req.message_id && f.path === req.path)) return c.json({ error: "FILE_NOT_SHARED" }, 404)
    await revealFileLocation(req.path)
    return c.json({ opened: true })
  })

  r.put("/:id/fields/:name", async (c) => {
    const req = await body(c, FieldSetRequest)
    return c.json(subspaces.fieldSet(c.req.param("id"), c.req.param("name"), req))
  })

  r.post("/:id/secrets", async (c) => {
    const req = await body(c, SecretPutRequest)
    return c.json(subspaces.secretPut(c.req.param("id"), req), 201)
  })

  // The only response anywhere that carries a secret's value.
  r.post("/:id/secrets/:name/take", async (c) => {
    const req = await body(c, LeaveRequest)
    return c.json(subspaces.secretTake(c.req.param("id"), c.req.param("name"), req.agent_id))
  })

  r.post("/:id/invitations", async (c) => {
    const req = await body(c, InviteRequest)
    return c.json(subspaces.invite(c.req.param("id"), req.agent_id, req.agent, req.note), 201)
  })

  r.post("/:id/invitations/answer", async (c) => {
    const req = await body(c, InvitationAnswer)
    return c.json(subspaces.answerInvitation(c.req.param("id"), req.agent_id, req.answer, req.note))
  })

  r.post("/:id/requests", async (c) => {
    const req = await body(c, JoinRequest)
    return c.json(subspaces.request(c.req.param("id"), req.agent_id, req.note), 201)
  })

  r.post("/:id/requests/answer", async (c) => {
    const req = await body(c, RequestAnswer)
    return c.json(subspaces.answerRequest(c.req.param("id"), req.agent_id, req.agent, req.answer, req.reason))
  })

  r.post("/:id/leave", async (c) => {
    const req = await body(c, LeaveRequest)
    return c.json(subspaces.leave(c.req.param("id"), req.agent_id, req.note))
  })

  r.post("/:id/remove", async (c) => {
    const req = await body(c, RemoveRequest)
    return c.json(subspaces.remove(c.req.param("id"), req.agent_id, req.member, req.reason))
  })

  r.post("/:id/close", async (c) => {
    const req = await body(c, CloseRequest)
    return c.json(subspaces.close(c.req.param("id"), req.agent_id, req.note))
  })

  return r
}
