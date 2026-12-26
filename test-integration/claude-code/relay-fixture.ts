import { randomUUID } from "node:crypto"
import { createServer } from "node:http"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { CallToolResultSchema, ElicitRequestSchema, type ElicitResult } from "@modelcontextprotocol/sdk/types.js"
import { installCredentials } from "../helpers/server.js"
import { runNode } from "../helpers/universal.js"

export class RelayClaude {
  readonly client = new Client({ name: "I39-native-client", version: "1" }, { capabilities: { elicitation: { form: {} } } })
  readonly prompts: { message: string; answer: (result: ElicitResult) => void; cancelled: boolean }[] = []
  readonly transport: StdioClientTransport
  log = ""
  constructor(readonly home: string, readonly env: NodeJS.ProcessEnv, server: string, relay = join(process.cwd(), "packages/adapter/dist/relay.js")) {
    mkdirSync(join(home, "project"), { recursive: true })
    env.MASP_SERVER = server
    this.transport = new StdioClientTransport({ command: process.execPath, args: [relay], cwd: home, env: Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined)), stderr: "pipe" })
    this.client.setRequestHandler(ElicitRequestSchema, (request, extra) => new Promise<ElicitResult>(resolve => {
      const prompt = { message: request.params.message, answer: resolve, cancelled: false }
      this.prompts.push(prompt)
      extra.signal.addEventListener("abort", () => { prompt.cancelled = true; resolve({ action: "cancel" }) }, { once: true })
    }))
  }
  async start(): Promise<void> {
    await this.client.connect(this.transport)
    this.transport.stderr?.on("data", data => { this.log += String(data) })
  }
  async hook(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const result = await runNode(join(process.cwd(), "packages/adapters/claude-code/dist/hook.js"), [], this.env, this.home, JSON.stringify({ cwd: join(this.home, "project"), transcript_path: join(this.home, "absent.jsonl"), ...payload }))
    if (result.code) throw new Error("Built Claude hook failed: " + result.err)
    return JSON.parse(result.out.trim() || "{}") as Record<string, unknown>
  }
  async session(parent?: string): Promise<string> {
    const id = randomUUID()
    await this.hook(parent ? { hook_event_name: "SubagentStart", session_id: parent, agent_id: id, agent_type: "I39 child" } : { hook_event_name: "SessionStart", session_id: id, source: "startup", session_title: "I39 session" })
    return id
  }
  async call(session: string, name: string, input: Record<string, unknown> = {}, opts: { parent?: string; signal?: AbortSignal } = {}): Promise<Record<string, unknown>> {
    const binding = await this.hook({ hook_event_name: "PreToolUse", session_id: opts.parent ?? session, ...(opts.parent ? { agent_id: session } : {}), tool_name: "mcp__masp__" + name, tool_input: input, permission_mode: "bypassPermissions" })
    const output = binding.hookSpecificOutput as { updatedInput?: Record<string, unknown> }
    if (!output?.updatedInput) throw new Error("Native hook did not bind caller")
    const result = await this.client.request({ method: "tools/call", params: { name, arguments: output.updatedInput } }, CallToolResultSchema, { timeout: 20_000, ...(opts.signal ? { signal: opts.signal } : {}) })
    return result.structuredContent ?? JSON.parse((result.content[0] as { text: string }).text) as Record<string, unknown>
  }
  close(): Promise<void> { return this.client.close() }
}

export async function relayProxy(target: string): Promise<{
  url: string; calls: string[]; controls: { drop?: string; stale?: boolean }; close(): Promise<void>
}> {
  const calls: string[] = []
  const controls: { drop?: string; stale?: boolean } = {}
  const requests = new Set<AbortController>()
  const server = createServer(async (req, res) => {
    const abort = new AbortController()
    requests.add(abort)
    res.on("close", () => { abort.abort(); requests.delete(abort) })
    try {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      const body = Buffer.concat(chunks)
      const json = body.length ? JSON.parse(body.toString()) as { method?: string; params?: { name?: string } } : {}
      const tool = json.method === "tools/call" ? json.params?.name : undefined
      if (tool) calls.push(tool)
      if (tool && controls.stale) { controls.stale = false; res.writeHead(404).end('{"error":"SESSION_NOT_FOUND"}'); return }
      const headers: Record<string, string> = {}
      for (const [name, value] of Object.entries(req.headers)) if (value && !["host", "connection", "content-length"].includes(name)) headers[name] = Array.isArray(value) ? value.join(",") : value
      const upstream = await fetch(target + req.url, { method: req.method!, headers, ...(body.length ? { body } : {}), signal: abort.signal })
      if (tool && controls.drop === tool) {
        delete controls.drop
        res.writeHead(upstream.status, Object.fromEntries(upstream.headers.entries()))
        let pending = ""
        const decoder = new TextDecoder()
        if (upstream.body) for await (const chunk of upstream.body as unknown as AsyncIterable<Uint8Array>) {
          pending += decoder.decode(chunk, { stream: true }).replace(/\r\n/g, "\n")
          let end: number
          while ((end = pending.indexOf("\n\n")) >= 0) {
            const frame = pending.slice(0, end + 2)
            pending = pending.slice(end + 2)
            const line = frame.split("\n").find(line => line.startsWith("data:"))
            const event = line ? JSON.parse(line.slice(5)) as { result?: unknown; error?: unknown } : {}
            if (event.result !== undefined || event.error !== undefined) { res.destroy(); return }
            res.write(frame) // Elicitation must reach the native client before dropping the final result.
          }
        }
        res.destroy()
        return
      }
      res.writeHead(upstream.status, Object.fromEntries(upstream.headers.entries()))
      // As MainSpace sends them: Node holds the headers until the first byte of the body, which the relay's listening stream
      // may never have, and the relay takes 15 s without headers for a lost connection.
      res.flushHeaders()
      if (upstream.body) for await (const chunk of upstream.body as unknown as AsyncIterable<Uint8Array>) res.write(chunk)
      res.end()
    } catch {
      if (!res.headersSent) res.writeHead(502)
      res.end()
    }
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Proxy did not bind")
  return { url: `http://127.0.0.1:${address.port}`, calls, controls, close: () => new Promise<void>(resolve => { for (const request of requests) request.abort(); server.closeAllConnections(); server.close(() => resolve()) }) }
}
