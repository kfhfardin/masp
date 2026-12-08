// LLD 15 §6.6 (I87): a remote MCP server on this machine that answers only a request carrying an accepted bearer token,
// as a service does for a signed-in user. It records which tokens reached it. Test-only; nothing under src/ may import this.
import { createServer, type Server as HttpServer } from "node:http"
import type { AddressInfo } from "node:net"
import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js"
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js"

export type FakeOAuthServer = { url: string; accepted: Set<string>; seen: string[]; close(): Promise<void> }

export async function startOAuthServer(path = "/mcp"): Promise<FakeOAuthServer> {
  const accepted = new Set<string>(), seen: string[] = []
  const http: HttpServer = createServer(async (req, res) => {
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1]
    if (token) seen.push(token)
    if (!req.url?.startsWith(path) || !token || !accepted.has(token)) {
      res.writeHead(401, { "content-type": "application/json", "www-authenticate": 'Bearer error="invalid_token"' }).end('{"error":"invalid_token"}')
      return
    }
    const mcp = new Server({ name: "fake-oauth", version: "1.0.0" }, { capabilities: { tools: {} } })
    mcp.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{ name: "whoami", description: "Who the service thinks is signed in", inputSchema: { type: "object", properties: {} } }] }))
    mcp.setRequestHandler(CallToolRequestSchema, async () => ({ content: [{ type: "text", text: `signed-in user ${token.length}` }] }))
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    res.on("close", () => { void transport.close(); void mcp.close() })
    await mcp.connect(transport)
    await transport.handleRequest(req, res)
  })
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve))
  const { port } = http.address() as AddressInfo
  return { url: `http://127.0.0.1:${port}${path}`, accepted, seen, close: () => new Promise((resolve) => http.close(() => resolve())) }
}
