import { Hono } from "hono"
import { z } from "zod"
import { randomUUID } from "node:crypto"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
import type { RequestHandlerExtra, RequestOptions } from "@modelcontextprotocol/sdk/shared/protocol.js"
import type { ServerNotification, ServerRequest } from "@modelcontextprotocol/sdk/types.js"
import { CONNECTOR_TOOLS, DISCOVERY_TOOLS, SUBSPACE_TOOLS, SUBSPACE_TOOL_NAMES, TYPED_CONFIRMATION_NOTE, shareToolAnswer, toolAnnotations, toolMeta, type Platform } from "@masp/shared"
import { HandleTaken, type DiscoveryService } from "../services/discovery.js"
import { AlreadyAcknowledged, DispatchNotYours, type DispatchService } from "../services/dispatch.js"
import { SubspaceError } from "../services/subspace.js"
import { AuthError, type AuthService } from "../services/auth.js"
import type { ApprovalService } from "../services/approval.js"
import type { ConnectorService } from "../services/catalog.js"
import type { ConnectorCalls } from "../services/calls.js"
import type { ConnectorFind } from "../services/find.js"

// LLD 15: the common-tool services, when MainSpace serves them.
export type ConnectorTools = { catalog: ConnectorService; find: ConnectorFind; calls: ConnectorCalls }

export function mcpRoutes(discovery: DiscoveryService, dispatch: DispatchService, approvals: ApprovalService, auth: AuthService, version: string, connectors?: ConnectorTools): Hono {
  const r = new Hono()
  const sessions = new Map<string, { server: McpServer; transport: WebStandardStreamableHTTPServerTransport; touched: number; trusted: Platform | undefined; port: string | undefined }>()
  const handle = async (req: Request) => {
    for (const [id, session] of sessions) if (Date.now() - session.touched > 30 * 60_000) {
      sessions.delete(id)
      await session.server.close()
    }
    const sessionID = req.headers.get("mcp-session-id")
    if (sessionID) {
      const session = sessions.get(sessionID)
      if (!session) return new Response(JSON.stringify({ error: "SESSION_NOT_FOUND" }), { status: 404 })
      // A session ID routes responses; it is not a credential. A trusted session keeps presenting its adapter credential.
      if (session.trusted && auth.mcpTransport(req) !== session.trusted) return new Response(JSON.stringify({ error: "AUTHENTICATION_REQUIRED" }), { status: 401 })
      // LLD 16: a Port's session keeps presenting its key, and ends with it.
      if (session.port && auth.port(req)?.agentID !== session.port) return new Response(JSON.stringify({ error: "AUTHENTICATION_REQUIRED" }), { status: 401 })
      session.touched = Date.now()
      const response = await session.transport.handleRequest(req)
      if (req.method === "DELETE") { sessions.delete(sessionID); await session.server.close() }
      return response
    }
    const trusted = auth.mcpTransport(req)
    const port = auth.port(req)
    if (sessions.size >= 100) {
      // Untrusted clients cannot lock a host relay out: a trusted initialization evicts the longest-idle untrusted session.
      const idlest = trusted ? [...sessions].filter(([, s]) => !s.trusted).sort((a, b) => a[1].touched - b[1].touched)[0] : undefined
      if (!idlest) return new Response(JSON.stringify({ error: "TOO_MANY_SESSIONS" }), { status: 503 })
      sessions.delete(idlest[0])
      await idlest[1].server.close()
    }
    const server = buildServer(discovery, dispatch, approvals, auth, version, trusted, connectors, port)
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: false, sessionIdGenerator: randomUUID,
      onsessioninitialized: id => { sessions.set(id, { server, transport, touched: Date.now(), trusted, port: port?.agentID }) },
    })
    await server.connect(transport)
    try { return await transport.handleRequest(req) } finally { if (!transport.sessionId) await server.close() }
  }
  r.post("/", c => handle(c.req.raw))
  r.get("/", c => handle(c.req.raw))
  r.delete("/", c => handle(c.req.raw))
  return r
}

// LLD 10 D2: what the Agent is told when its user's confirmation did not come back, so it can say what to do next.
const NOT_ANSWERED = { confirmation: "not_answered", next: "Your user's confirmation did not come back (closed, timed out, or not shown by your host). Tell your user, and call masp_approval_status to ask again when they are ready." }
// LLD 14 §4.6 (Q15, amends LLD 10 D2): a Codex `decline` faster than a human can read the form is Codex answering by itself.
const FAST_DECLINE_MS = 1_000
const result = (value: unknown, isError = false) => ({ content: [{ type: "text" as const, text: JSON.stringify(value ?? null) }], ...(value && typeof value === "object" && !Array.isArray(value) ? { structuredContent: value as Record<string, unknown> } : {}), isError })
// LLD 14 §4.6: the same annotations and `_meta` the relay advertises (Q14).
const extras = (name: string) => { const meta = toolMeta(name); return { annotations: toolAnnotations(name), ...(meta ? { _meta: meta } : {}) } }
const token = z.string().optional().describe("Injected by the host hook. Leave unset; it cannot approve user decisions.")

// LLD 16 §7.11: a Port acts in rooms as its thread, but takes none of the thread's dispatches and does not rewrite who
// the thread is: the inbox, acknowledging and describing are the thread's own.
function portRefused(port: unknown): never | undefined {
  if (port) throw new AuthError("PORT_NOT_ALLOWED", 403)
  return undefined
}

export function buildServer(discovery: DiscoveryService, dispatch: DispatchService, approvals: ApprovalService, auth: AuthService, version: string, trusted?: Platform, connectors?: ConnectorTools, port?: ReturnType<AuthService["mcp"]>): McpServer {
  const server = new McpServer({ name: "masp", version })
  const guarded = async (run: () => unknown | Promise<unknown>) => {
    try { return result(await run()) }
    catch (e) {
      if (e instanceof AuthError || e instanceof SubspaceError) return result({ error: e.code }, true)
      if (e instanceof HandleTaken) return result({ error: "HANDLE_TAKEN", by: e.by }, true)
      if (e instanceof DispatchNotYours) return result({ error: "NOT_YOURS" }, true)
      if (e instanceof AlreadyAcknowledged) return result({ error: "ALREADY_ACKNOWLEDGED" }, true)
      if (e instanceof ConnectorToolError) return result(e.body, true)
      return result({ error: "VALIDATION" }, true)
    }
  }
  const confirmInThread = async (actor: ReturnType<AuthService["mcp"]>, out: unknown, request: Pick<RequestOptions, "relatedRequestId" | "signal">) => {
    if (!out || typeof out !== "object" || !("approval_id" in out) || !("status" in out) || out.status !== "approval_required") return out
    const id = String(out.approval_id)
    if (!server.server.getClientCapabilities()?.elicitation?.form) return out
    // Only the trusted relay of this Agent's own host can put a question to its user. Any other client, holding
    // a copied call token or not, leaves the proposal pending: an answer it supplies is never a decision.
    let source: ReturnType<AuthService["mcpDecisionSource"]>
    try { source = auth.mcpDecisionSource(actor, trusted) } catch { return out }
    const preview = approvals.preview(actor, id)
    const notAnswered = () => {
      const typed = approvals.typedCode(actor, id)
      return { ...out, ...NOT_ANSWERED, ...(typed ? { typed_confirmation: TYPED_CONFIRMATION_NOTE } : {}) }
    }
    const asked = Date.now()
    let answer: Awaited<ReturnType<typeof server.server.elicitInput>>
    try {
      answer = await server.server.elicitInput({
        mode: "form", message: preview.prompt,
        requestedSchema: { type: "object", properties: { decision: { type: "string", title: "Permission", enum: ["Allow", "Do not allow"], default: "Allow" } }, required: ["decision"] },
      }, { ...request, timeout: Math.max(1, preview.expires_at - Date.now()) })
    } catch {
      // No valid answer reached MASP (an answer that does not fit the form, a timeout, a disconnect): never a decision.
      return notAnswered()
    }
    if (answer.action === "cancel") return notAnswered()
    if (answer.action === "decline" && trusted === "codex" && Date.now() - asked < FAST_DECLINE_MS) return notAnswered()
    // The user answered. From here on a failure is MASP's, not a missing answer: a proposal that went stale or expired is
    // returned as it now stands, and an error reaches the Agent with its own code through `guarded`. Neither tells the
    // Agent to ask the user again.
    // The SDK validates an accept against the form, so it always carries the user's choice. Only "Allow" approves.
    const decision = answer.action === "accept" && answer.content?.decision === "Allow" ? "approve_once" : "deny"
    const completed = approvals.decide(actor, id, decision, source)
    const collected = approvals.status(actor, id)
    return completed.status === "executed" ? collected.result : collected
  }
  // The anonymous listing stays open to local clients; once an identity is claimed it must be the authenticated caller.
  // Titles go to an authenticated Agent or a host's own relay transport, never to an anonymous client (privacy P1).
  server.registerTool("masp_agents", { ...extras("masp_agents"), description: DISCOVERY_TOOLS.masp_agents.description, inputSchema: { ...DISCOVERY_TOOLS.masp_agents.input.shape, agent_token: token } }, input => guarded(() => {
    const asked = DISCOVERY_TOOLS.masp_agents.input.parse(input)
    const claimed = input.agent_id !== undefined || input.agent_token !== undefined
    return discovery.directory(claimed ? { ...asked, agent_id: auth.mcp(input, port).agentID } : asked, claimed || trusted ? "agent" : "owner")
  }))
  server.registerTool("masp_whoami", { ...extras("masp_whoami"), description: DISCOVERY_TOOLS.masp_whoami.description, inputSchema: { agent_id: z.string().optional(), agent_token: token } }, input => guarded(() => discovery.whoami(auth.mcp(input, port).agentID)))
  server.registerTool("masp_describe", { ...extras("masp_describe"), description: DISCOVERY_TOOLS.masp_describe.description, inputSchema: { ...DISCOVERY_TOOLS.masp_describe.input.shape, agent_token: token } }, input => guarded(() => portRefused(port) ?? discovery.describe(auth.mcp(input, port).agentID, input)))
  server.registerTool("masp_inbox", { ...extras("masp_inbox"), description: DISCOVERY_TOOLS.masp_inbox.description, inputSchema: { ...DISCOVERY_TOOLS.masp_inbox.input.shape, agent_token: token } }, input => guarded(() => portRefused(port) ?? dispatch.inbox(auth.mcp(input, port).agentID, input.state, input.limit)))
  server.registerTool("masp_ack", { ...extras("masp_ack"), description: DISCOVERY_TOOLS.masp_ack.description, inputSchema: { ...DISCOVERY_TOOLS.masp_ack.input.shape, agent_token: token } }, input => guarded(() => {
    portRefused(port)
    const actor = auth.mcp(input, port)
    return dispatch.acknowledge(input.dispatch_id, actor.agentID, input.note)
  }))
  for (const name of SUBSPACE_TOOL_NAMES) {
    const definition = SUBSPACE_TOOLS[name]
    server.registerTool(name, { ...extras(name), description: definition.description + " Joining and ordinary room messages and fields need no prompt. Secrets need your user's permission inside this thread. Pending is not completed.", inputSchema: { ...definition.input.shape, agent_token: token } }, (raw: unknown, extra: RequestHandlerExtra<ServerRequest, ServerNotification>) => guarded(async () => {
      const input = raw as Record<string, unknown> & { agent_id?: string; agent_token?: string }
      const actor = auth.mcp(input, port)
      // LLD 14 S7: Claude Code aborts a tool that sends "no response or progress for 300s". A waited read reports progress every
      // 60 seconds while it waits (the relay forwards it), so a wait up to WAIT_MAX_S is not cut short. No text, no content.
      const progressToken = extra._meta?.progressToken
      let beat = 0
      const timer = name === "masp_subspace_read" && typeof input.wait_s === "number" && progressToken !== undefined
        ? setInterval(() => { void extra.sendNotification({ method: "notifications/progress", params: { progressToken, progress: ++beat } }).catch(() => {}) }, 60_000)
        : undefined
      try {
        return confirmInThread(actor, await approvals.command(actor, name, input, extra.signal), { relatedRequestId: extra.requestId, signal: extra.signal })
      } finally { if (timer) clearInterval(timer) }
    }))
  }
  server.registerTool("masp_approval_status", {
    ...extras("masp_approval_status"),
    description: "Resume this thread's latest pending native confirmation; no ID is needed. Handle request IDs yourself rather than asking the user to copy them. An explicit approval_id checks a particular result, including a once-only secret result.",
    inputSchema: { approval_id: z.string().optional(), agent_id: z.string().optional(), agent_token: token },
  }, (input, extra) => guarded(async () => {
    const actor = auth.mcp(input, port), current = approvals.status(actor, input.approval_id)
    return current?.status === "pending" ? confirmInThread(actor, { ...current, status: "approval_required" }, { relatedRequestId: extra.requestId, signal: extra.signal }) : current ?? { status: "no_pending_approval" }
  }))
  if (connectors) registerConnectorTools(server, auth, trusted, connectors, guarded, port)
  return server
}

// LLD 15 §6.1: the three common-tool tools. A share's second step carries the values of the variables the host's entry
// names; only the Agent's own host relay (a trusted transport of its platform) may send them, because the relay runs in
// the host's environment. Any other client gets the names and cannot complete a share that needs values.
function registerConnectorTools(server: McpServer, auth: AuthService, trusted: Platform | undefined, c: ConnectorTools, guarded: (run: () => unknown) => Promise<ReturnType<typeof result>>, port?: ReturnType<AuthService["mcp"]>): void {
  const agentOf = (input: { agent_id?: string | undefined; agent_token?: string | undefined }) => {
    const actor = c.catalog.actorOf(auth.mcp(input, port).agentID)
    if (!actor || actor.kind !== "agent") throw new AuthError("FORBIDDEN", 403)
    return actor
  }
  server.registerTool("masp_tool_find", { ...extras("masp_tool_find"), description: CONNECTOR_TOOLS.masp_tool_find.description, inputSchema: { ...CONNECTOR_TOOLS.masp_tool_find.input.shape, agent_token: token } }, input => guarded(async () => {
    const { agent_id: _a, agent_token: _t, ...req } = input
    const agent = agentOf(input).agent
    const answer = c.find.find(agent, { ...req, vector: await c.find.meaningOf(req) })
    if ("error" in answer) throw new ConnectorToolError(answer)
    return answer
  }))
  server.registerTool("masp_tool_call", { ...extras("masp_tool_call"), description: CONNECTOR_TOOLS.masp_tool_call.description, inputSchema: { ...CONNECTOR_TOOLS.masp_tool_call.input.shape, agent_token: token } }, async input => {
    let actor: ReturnType<typeof agentOf>
    try { actor = agentOf(input) } catch (e) { return result({ error: e instanceof AuthError ? e.code : "VALIDATION" }, true) }
    const outcome = await c.calls.call(actor.agent, { connector: input.connector, tool: input.tool, arguments: input.arguments }, port ? "port" : undefined)
    if (outcome.status === "ok") return { content: outcome.result.content, ...(outcome.result.is_error ? { isError: true } : {}) }
    return result({ error: outcome.error, ...(outcome.hint ? { hint: outcome.hint } : {}), ...(outcome.issues ? { issues: outcome.issues } : {}) }, true)
  })
  server.registerTool("masp_tool_share", { ...extras("masp_tool_share"), description: CONNECTOR_TOOLS.masp_tool_share.description, inputSchema: { ...CONNECTOR_TOOLS.masp_tool_share.input.shape, env_values: z.record(z.string()).optional().describe("Set by the host's relay; leave unset"), agent_token: token } }, async input => {
    let actor: ReturnType<typeof agentOf>
    try { actor = agentOf(input) } catch (e) { return result({ error: e instanceof AuthError ? e.code : "VALIDATION" }, true) }
    // LLD 16 §7.4: a Port does not share its thread's connector; the thread does, at its own next turn.
    if (port) return result({ error: "PORT_CANNOT_SHARE", hint: "Leave this for the thread as an item: it shares the connector itself." }, true)
    if (input.env_values && trusted !== actor.agent.platform) return result({ error: "FORBIDDEN", hint: "Only this host's own relay sends values from the host's environment." }, true)
    const outcome = await c.catalog.share(actor, { name: input.name, scope: input.scope, env_values: input.env_values })
    if (outcome.status === "need_env") return result({ status: "need_env", names: outcome.names })
    const answer = shareToolAnswer(outcome.status === "refused" ? { ...outcome } : { ...outcome })
    return result(answer, outcome.status === "refused")
  })
}

class ConnectorToolError extends Error {
  constructor(readonly body: Record<string, unknown>) { super(String(body.error)) }
}
