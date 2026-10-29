import { Hono } from "hono"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
import { DISCOVERY_TOOLS, type AgentsInput } from "@masp/shared"
import { HandleTaken, type DiscoveryService } from "../services/discovery.js"

// /mcp (LLD 05 §5.4): the discovery tools over the Model Context Protocol, Streamable HTTP, stateless. The tool
// definitions come from @masp/shared so the OpenCode in-process tools are the same tools. One McpServer and one
// transport per request keeps the route stateless (no session ids), which is what a loopback single-user box needs.
export function mcpRoutes(discovery: DiscoveryService, version: string): Hono {
  const r = new Hono()
  const handle = async (req: Request): Promise<Response> => {
    const server = buildServer(discovery, version)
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

export function buildServer(discovery: DiscoveryService, version: string): McpServer {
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

  return server
}
