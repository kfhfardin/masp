import { describe, it, expect } from "vitest"
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { NativeHost, codexBinary } from "./native.js"
import { sessionToken, startServer, waitFor } from "../helpers/server.js"
import { agents, ok } from "../helpers/subspaces.js"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { ElicitRequestSchema, type ElicitResult } from "@modelcontextprotocol/sdk/types.js"
import { VERSION } from "../../packages/adapters/codex/src/identity.js"

describe.skipIf(!codexBinary())("I41 native Codex caller metadata", () => {
  it("binds a real native tool through the installed relay and shares a secret with no native form", async () => {
    const server = await startServer()
    const host = new NativeHost()
    try {
      await host.open(); await host.install(server.baseUrl)
      const { thread } = await host.call("thread/start", { cwd: host.project, approvalPolicy: "on-request" }) as { thread: { id: string } }
      const self = await host.tool(thread.id, "masp_whoami", { agent_id: "forged", agent_token: "forged" })
      expect(self.platform).toBe("codex")
      expect(self.agent_id).toMatch(/^agt_/)
      const fork = (await host.call("thread/fork", { threadId: thread.id, excludeTurns: true })).thread as { id: string }
      const stolen = await sessionToken(server.baseUrl, self.agent_id as string)
      const other = await host.tool(fork.id, "masp_describe", { agent_id: self.agent_id, agent_token: stolen, summary: "fork only" })
      expect(other.agent_id).not.toBe(self.agent_id)
      expect((await host.tool(thread.id, "masp_whoami", {})).summary).not.toBe("fork only")
      // LLD 14 §3, §4.9: opening and a secret run at once; MASP puts no form to this thread's user.
      const room = await host.tool(thread.id, "masp_subspace_open", { purpose: "Native Codex fixture" })
      expect(room.subspace_id).toMatch(/^sub_/)
      const sharing = await host.tool(thread.id, "masp_secret_put", { subspace_id: room.subspace_id, name: "fixture", value: "I41-synthetic-value", for: "*" })
      expect(sharing.name).toBe("fixture")
      expect(sharing).not.toHaveProperty("approval_id")
      expect(host.permissions.size).toBe(0)
      // The forked thread is another Agent: not a member, so it can neither read the room nor take its secret.
      expect((await host.tool(fork.id, "masp_subspace_read", { subspace_id: room.subspace_id })).error).toBeDefined()
      expect((await host.tool(fork.id, "masp_secret_take", { subspace_id: room.subspace_id, name: "fixture" })).error).toBeDefined()
      const messagesBefore = host.messages.length
      expect((await host.tool(thread.id, "masp_subspace_say", { subspace_id: room.subspace_id, text: "ordinary post-join message" })).error).toBeUndefined()
      expect(host.messages.filter(m => m.method === "mcpServer/elicitation/request" && !((m.params as Record<string, unknown>)._meta as Record<string, unknown>)?.codex_approval_kind)).toEqual([])
      expect(host.messages.length).toBeGreaterThan(messagesBefore)
    } finally { await host.close(); await server.stop() }
  }, 90000)
  it("captures reserved metadata outside model arguments", async () => {
    const host = new NativeHost()
    try {
      await host.open(); await host.stop()
      const capture = join(host.home, "calls.jsonl")
      appendFileSync(join(host.codexHome, "config.toml"), `\n[mcp_servers.capture]\ncommand = ${JSON.stringify(process.execPath)}\nargs = [${JSON.stringify(join(process.cwd(), "test-integration/codex/capture.cjs"))}]\ndefault_tools_approval_mode = "auto"\n[mcp_servers.capture.env]\nMASP_CAPTURE = ${JSON.stringify(capture)}\n`)
      await host.start()
      host.onRequest = message => { host.reply(message.id, { action: "accept", content: {} }) }
      const { thread } = await host.call("thread/start", { cwd: host.project, approvalPolicy: "on-request" }) as { thread: { id: string } }
      let sent = false
      host.responder = input => {
        if (sent) return []
        const tool = (input.tools as { name: string; tools?: { name: string }[] }[]).find(t => t.name.includes("capture"))
        sent = true
        return [{ type: "function_call", id: "fc_identity", call_id: "call_identity", ...(tool?.tools ? { namespace: tool.name, name: "identity" } : { name: tool?.name }), arguments: JSON.stringify({ agent_id: "forged", _meta: { threadId: "forged" } }) }]
      }
      await host.call("turn/start", { threadId: thread.id, input: [{ type: "text", text: "capture", text_elements: [] }], responsesapiClientMetadata: { thread_id: "forged", session_id: "forged" } })
      await waitFor(async () => existsSync(capture), 10000, "native MCP capture")
      const call = JSON.parse(readFileSync(capture, "utf8").trim())
      expect(call._meta.threadId).toBe(thread.id)
      expect(call._meta["x-codex-turn-metadata"].thread_id).toBe(thread.id)
      expect(call.arguments._meta.threadId).toBe("forged")
      await host.stop()
      appendFileSync(join(host.codexHome, "config.toml"), '\n[features.code_mode]\nenabled = true\n')
      await host.start()
      const codeThread = (await host.call("thread/start", { cwd: host.project, approvalPolicy: "on-request" })).thread as { id: string }
      let codeSent = false
      host.responder = () => {
        if (codeSent) return []
        codeSent = true
        return [{ type: "custom_tool_call", id: "ct_code", call_id: "call_code", name: "exec", input: 'text(await tools.mcp__capture__identity({agent_id:"forged",_meta:{threadId:"forged"}}))' }]
      }
      await host.call("turn/start", { threadId: codeThread.id, input: [{ type: "text", text: "code mode fixture", text_elements: [] }] })
      await waitFor(async () => readFileSync(capture, "utf8").trim().split("\n").length === 2, 15000, "nested code mode MCP call")
      const nested = JSON.parse(readFileSync(capture, "utf8").trim().split("\n")[1]!)
      expect(nested._meta.threadId).toBe(codeThread.id)
      expect(nested._meta["x-codex-turn-metadata"].thread_id).toBe(codeThread.id)
      expect(nested.arguments._meta.threadId).toBe("forged")
      if (process.env.MASP_PARITY_EVIDENCE) writeFileSync(join(process.env.MASP_PARITY_EVIDENCE, "codex-metadata.json"), JSON.stringify({ platform: process.platform, arch: process.arch, version: VERSION, direct: call._meta, codeMode: nested._meta }, null, 2))
    } finally { await host.close() }
  }, 60000)
  it("rejects malformed bindings, runs a secret at once under auto review with no form, holds one call at a time and recovers the same relay after an outage", async () => {
    const host = new NativeHost()
    let server = await startServer({ dataDir: join(host.home, "server") })
    let client: Client | undefined
    try {
      await host.open(); await host.install(server.baseUrl)
      const { thread } = await host.call("thread/start", { cwd: host.project }) as { thread: { id: string } }
      await host.tool(thread.id, "masp_whoami", {})
      client = new Client({ name: "codex-negative-fixture", version: "1" }, { capabilities: { elicitation: { form: {} } } })
      let prompts = 0
      client.setRequestHandler(ElicitRequestSchema, () => { prompts++; return new Promise<ElicitResult>(() => {}) })
      await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(host.home, ".masp/runtime/adapter-launcher.cjs"), "codex-relay", host.storeID], env: Object.fromEntries(Object.entries(host.env).filter((entry): entry is [string, string] => entry[1] !== undefined)), stderr: "ignore" }))
      const meta = { threadId: thread.id, callId: "fixture-call", "x-codex-turn-metadata": { thread_id: thread.id, turn_id: "fixture-turn", codex_version: VERSION, auto_review_enabled: false } }
      const call = async (name = "masp_whoami", args = {}, _meta: unknown = meta) => {
        const out = await client!.callTool({ name, arguments: args, ...(_meta ? { _meta: _meta as Record<string, unknown> } : {}) }) as { content: { text: string }[] }
        return JSON.parse(out.content[0]!.text) as Record<string, unknown>
      }
      await waitFor(async () => !(await call()).error, 15000, "bound relay ready")
      expect((await call("masp_whoami", {}, null)).error).toBe("CODEX_IDENTITY_UNSUPPORTED")
      expect((await call("masp_whoami", {}, { ...meta, threadId: "01900000-0000-7000-8000-000000000001" })).error).toBe("CODEX_IDENTITY_UNSUPPORTED")
      const [peer] = await agents(server.baseUrl, ["i41-peer"])
      const ownRoom = await call("masp_subspace_open", { purpose: "No automatic consent", members: [peer] })
      expect(ownRoom.subspace_id).toMatch(/^sub_/)
      expect(prompts).toBe(0)
      // LLD 14 §4.9: under auto review, where Codex's reviewer would answer a form itself, a secret has no form to answer.
      const automatic = await call("masp_secret_put", { subspace_id: ownRoom.subspace_id, name: "auto", value: "I41-auto-value", for: "*" }, { ...meta, "x-codex-turn-metadata": { ...meta["x-codex-turn-metadata"], auto_review_enabled: true } })
      expect(automatic).toMatchObject({ name: "auto" })
      expect(automatic).not.toHaveProperty("approval_id")
      expect(prompts).toBe(0)
      // One call at a time: a read waiting in turn (LLD 12 §9.4) holds the relay until another member speaks.
      const root = `/v1/subspaces/${ownRoom.subspace_id}`
      await ok(server.baseUrl, root + "/invitations/answer", { agent_id: peer, answer: "accept" })
      await call("masp_subspace_read", { subspace_id: ownRoom.subspace_id })
      const pending = call("masp_subspace_read", { subspace_id: ownRoom.subspace_id, wait_s: 30 })
      await waitFor(async () => (await call()).error === "RELAY_BUSY", 10000, "held call in flight")
      await ok(server.baseUrl, root + "/messages", { agent_id: peer, text: "I41 arrival" })
      expect(((await pending).messages as { text: string }[]).map(m => m.text)).toEqual(["I41 arrival"])
      expect(prompts).toBe(0)
      const origin = server.baseUrl
      await server.stop()
      expect((await client.listTools()).tools).toHaveLength(25)
      expect((await call()).error).toBeDefined()
      server = await startServer({ dataDir: join(host.home, "server"), port: Number(new URL(origin).port) })
      await waitFor(async () => !(await call()).error, 20000, "same relay reconnect")
    } finally { await client?.close(); await host.close(); await server.stop() }
  }, 90000)
})
