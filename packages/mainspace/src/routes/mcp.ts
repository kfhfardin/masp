import { Hono } from "hono"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
import { DISCOVERY_TOOLS, SUBSPACE_TOOLS, type AgentsInput } from "@masp/shared"
import { HandleTaken, type DiscoveryService } from "../services/discovery.js"
import { AlreadyAcknowledged, DispatchNotYours, type DispatchService } from "../services/dispatch.js"
import { SubspaceError, type SubspaceService } from "../services/subspace.js"

// /mcp (LLD 05 §5.4): the discovery tools over the Model Context Protocol, Streamable HTTP, stateless. The tool
// definitions come from @masp/shared so the OpenCode in-process tools are the same tools. One McpServer and one
// transport per request keeps the route stateless (no session ids), which is what a loopback single-user box needs.
export function mcpRoutes(discovery: DiscoveryService, dispatch: DispatchService, subspaces: SubspaceService, version: string): Hono {
  const r = new Hono()
  const handle = async (req: Request): Promise<Response> => {
    const server = buildServer(discovery, dispatch, subspaces, version)
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true })
    await server.connect(transport)
    try {
      return await transport.handleRequest(req)
    } finally {
      void server.close().catch(() => {})
    }
  }
  r.post("/", (c) => handle(c.req.raw))
  r.get("/", (c) => handle(c.req.raw))
  r.delete("/", (c) => handle(c.req.raw))
  return r
}

interface ToolResult {
  [key: string]: unknown
  content: { type: "text"; text: string }[]
  structuredContent?: Record<string, unknown>
  isError?: boolean
}
const ok = (v: object): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(v, null, 2) }], structuredContent: v as Record<string, unknown> })
const fail = (v: Record<string, unknown>): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(v) }], isError: true })

export function buildServer(discovery: DiscoveryService, dispatch: DispatchService, subspaces: SubspaceService, version: string): McpServer {
  const server = new McpServer({ name: "masp", version })

  server.registerTool(
    "masp_whoami",
    { description: DISCOVERY_TOOLS.masp_whoami.description, inputSchema: DISCOVERY_TOOLS.masp_whoami.input.shape },
    async (input) => {
      const me = discovery.whoami(input.agent_id)
      return me ? ok(me) : fail({ error: "NOT_FOUND", agent_id: input.agent_id })
    },
  )

  server.registerTool(
    "masp_agents",
    { description: DISCOVERY_TOOLS.masp_agents.description, inputSchema: DISCOVERY_TOOLS.masp_agents.input.shape },
    async (raw) => {
      const input = DISCOVERY_TOOLS.masp_agents.input.parse(raw) as AgentsInput
      return ok(discovery.directory(input))
    },
  )

  server.registerTool(
    "masp_describe",
    { description: DISCOVERY_TOOLS.masp_describe.description, inputSchema: DISCOVERY_TOOLS.masp_describe.input.shape },
    async (input) => {
      try {
        const patch: { handle?: string; summary?: string } = {}
        if (input.handle !== undefined) patch.handle = input.handle
        if (input.summary !== undefined) patch.summary = input.summary
        const entry = discovery.describe(input.agent_id, patch)
        return entry ? ok(entry) : fail({ error: "NOT_FOUND", agent_id: input.agent_id })
      } catch (e) {
        if (e instanceof HandleTaken) return fail({ error: "HANDLE_TAKEN", by: e.by })
        throw e
      }
    },
  )

  server.registerTool(
    "masp_inbox",
    { description: DISCOVERY_TOOLS.masp_inbox.description, inputSchema: DISCOVERY_TOOLS.masp_inbox.input.shape },
    async (input) => {
      if (!input.agent_id) return fail({ error: "VALIDATION", message: "agent_id is required (from your [MASP] line)" })
      const out = dispatch.inbox(input.agent_id, input.state, input.limit)
      return out ? ok(out) : fail({ error: "NOT_FOUND", agent_id: input.agent_id })
    },
  )

  server.registerTool(
    "masp_ack",
    { description: DISCOVERY_TOOLS.masp_ack.description, inputSchema: DISCOVERY_TOOLS.masp_ack.input.shape },
    async (input) => {
      if (!input.agent_id) return fail({ error: "VALIDATION", message: "agent_id is required (from your [MASP] line)" })
      try {
        const d = dispatch.acknowledge(input.dispatch_id, input.agent_id, input.note)
        return d ? ok(d) : fail({ error: "NOT_FOUND", dispatch_id: input.dispatch_id })
      } catch (e) {
        if (e instanceof DispatchNotYours) return fail({ error: "NOT_YOURS" })
        if (e instanceof AlreadyAcknowledged) return fail({ error: "ALREADY_ACKNOWLEDGED", acknowledged_at: e.at })
        throw e
      }
    },
  )

  // Box 6 Part 2: the subspace tools, one handler shape: resolve the caller, call the service, map SubspaceError.
  const sub = <I>(name: keyof typeof SUBSPACE_TOOLS, run: (input: I & { idempotency_key?: string | undefined }, agentID: string) => object) => {
    const def = SUBSPACE_TOOLS[name]
    server.registerTool(name, { description: def.description, inputSchema: def.input.shape }, async (raw: unknown) => {
      const input = def.input.parse(raw) as unknown as I & { agent_id?: string; idempotency_key?: string }
      if (!input.agent_id) return fail({ error: "VALIDATION", message: "agent_id is required (from your [MASP] line)" })
      try {
        return ok(run(input, input.agent_id))
      } catch (e) {
        if (e instanceof SubspaceError) return fail({ error: e.code, ...e.extra })
        throw e
      }
    })
  }
  sub<{ purpose: string; members: string[]; fields?: Record<string, { type: "text" | "number" | "bool" | "json" | "agent" | "url"; value: unknown }> | undefined }>("masp_subspace_open", (i, a) => subspaces.open({ agent_id: a, purpose: i.purpose, members: i.members, idempotency_key: i.idempotency_key, ...(i.fields ? { fields: i.fields } : {}) }).subspace)
  sub<{ subspace_id: string; text: string; to?: string[] | undefined }>("masp_subspace_say", (i, a) => subspaces.say(i.subspace_id, { agent_id: a, text: i.text, idempotency_key: i.idempotency_key, ...(i.to ? { to: i.to } : {}) }))
  sub<{ subspace_id: string; since_seq?: number | undefined; limit: number }>("masp_subspace_read", (i, a) => subspaces.read(i.subspace_id, a, i.since_seq ?? 0, i.limit))
  sub<{ scope: "mine" | "all"; state: "open" | "closed" | "all"; limit: number; cursor?: string }>("masp_subspaces", (i, a) => subspaces.listPage(a, i.scope, i.state, i.limit, i.cursor))
  sub<{ subspace_id: string; name: string; type: "text" | "number" | "bool" | "json" | "agent" | "url"; value: unknown }>("masp_field_set", (i, a) => subspaces.fieldSet(i.subspace_id, i.name, { agent_id: a, type: i.type, value: i.value, idempotency_key: i.idempotency_key }))
  sub<{ subspace_id: string; name: string; value: string; for: string }>("masp_secret_put", (i, a) => subspaces.secretPut(i.subspace_id, { agent_id: a, name: i.name, value: i.value, for: i.for, idempotency_key: i.idempotency_key }))
  sub<{ subspace_id: string; name: string }>("masp_secret_take", (i, a) => subspaces.secretTake(i.subspace_id, i.name, a))
  sub<{ subspace_id: string; agent: string; note?: string | undefined }>("masp_subspace_invite", (i, a) => subspaces.invite(i.subspace_id, a, i.agent, i.note))
  sub<{ subspace_id: string; note?: string | undefined }>("masp_subspace_accept", (i, a) => subspaces.answerInvitation(i.subspace_id, a, "accept", i.note).subspace!)
  sub<{ subspace_id: string; note?: string | undefined }>("masp_subspace_decline", (i, a) => subspaces.answerInvitation(i.subspace_id, a, "decline", i.note).invitation)
  sub<{ subspace_id: string; note: string }>("masp_subspace_request", (i, a) => subspaces.request(i.subspace_id, a, i.note))
  sub<{ subspace_id: string; agent: string }>("masp_subspace_approve", (i, a) => subspaces.answerRequest(i.subspace_id, a, i.agent, "approve").subspace!)
  sub<{ subspace_id: string; agent: string; reason?: string | undefined }>("masp_subspace_deny", (i, a) => subspaces.answerRequest(i.subspace_id, a, i.agent, "deny", i.reason).request)
  sub<{ subspace_id: string; note?: string | undefined }>("masp_subspace_leave", (i, a) => subspaces.leave(i.subspace_id, a, i.note))
  sub<{ subspace_id: string; member: string; reason: string }>("masp_subspace_remove", (i, a) => subspaces.remove(i.subspace_id, a, i.member, i.reason))
  sub<{ subspace_id: string; note?: string | undefined }>("masp_subspace_close", (i, a) => subspaces.close(i.subspace_id, a, i.note))

  return server
}
