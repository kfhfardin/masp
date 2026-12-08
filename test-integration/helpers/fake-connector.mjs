// A small MCP server over stdio that a test registers in a fixture host's configuration. Test-only.
//   node fake-connector.mjs [--tools=a,b] [--log=<file>] [other arguments]
// With --log it appends one JSON line at start: its arguments, its working directory and the names and values of the
// environment it was given, so a test can see what reached it (a sealed credential) and what did not (MainSpace's own).
import { appendFileSync } from "node:fs"
import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js"

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
const tools = (arg("tools") ?? "echo").split(",").filter(Boolean)
if (arg("log")) appendFileSync(arg("log"), JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), env: process.env }) + "\n")
if (process.argv.includes("--fail")) process.exit(3)

const server = new Server({ name: "fake-connector", version: "1.0.0" }, { capabilities: { tools: {} } })
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: tools.map((name) => ({ name, description: `Fake tool ${name}`, inputSchema: { type: "object", properties: { text: { type: "string" } } } })),
}))
server.setRequestHandler(CallToolRequestSchema, async (request) => ({ content: [{ type: "text", text: `${request.params.name}: ${JSON.stringify(request.params.arguments ?? {})}` }] }))
await server.connect(new StdioServerTransport())
