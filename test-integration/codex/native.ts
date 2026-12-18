import { WORK_ORDER_MARK } from "@masp/shared"
// @ts-expect-error a plain module shared with the fake `claude` of the Claude Code harness
import { ONE_STEP_MARK, oneStepAnswer, oneStepSettles, plan } from "../helpers/fake-host-port.mjs"
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { createServer } from "node:http"
import { createInterface } from "node:readline"
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { delimiter, join } from "node:path"
import { fixtureHome, installedCli, prepareHarnessRuntime, runNode } from "../helpers/universal.js"
import { installCredentials, waitFor } from "../helpers/server.js"
import { randomUUID } from "node:crypto"

export function codexBinary(): string | undefined {
  if (process.env.CODEX_BIN && existsSync(process.env.CODEX_BIN)) return process.env.CODEX_BIN
  if (process.platform !== "win32") {
    const candidates = (process.env.PATH ?? "").split(delimiter).filter(Boolean).map(dir => join(dir, "codex"))
    candidates.push(join(process.env.HOME ?? "", ".local/bin/codex"))
    if (process.platform === "darwin") candidates.push(join(process.env.HOME ?? "", "Applications/Codex.app/Contents/Resources/codex"), "/Applications/Codex.app/Contents/Resources/codex")
    return candidates.find(existsSync)
  }
  const dir = join(process.env.LOCALAPPDATA ?? "", "OpenAI/Codex/bin")
  if (existsSync(dir)) for (const name of readdirSync(dir).reverse()) {
    const file = join(dir, name, "codex.exe")
    if (existsSync(file)) return file
  }
  return undefined
}

export type Json = Record<string, unknown>
export class NativeHost {
  readonly messages: Json[] = []
  readonly modelInputs: Json[] = []
  readonly home: string
  readonly env: NodeJS.ProcessEnv
  readonly codexHome: string
  readonly project: string
  private process?: ChildProcessWithoutNullStreams
  private id = 0
  private pending = new Map<number, { resolve: (v: Json) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  private stderr = ""
  onRequest?: (message: Json) => void
  readonly permissions = new Map<string, Json>()
  // Codex's own approval prompts for an MCP tool call, answered by the harness; I68 proves standing permission needs none.
  readonly toolApprovals: Json[] = []
  storeID = ""
  disableHooks = false
  // LLD 11: what the loopback model reports for each response (OpenAI Responses usage: cached tokens inside input_tokens).
  usage: Json = { input_tokens: 10, output_tokens: 5, total_tokens: 15 }
  responder: (input: Json) => Json[] = () => [{ type: "message", id: "msg_done", role: "assistant", status: "completed", content: [{ type: "output_text", text: "done", annotations: [] }] }]
  // LLD 16: what each Port session (`codex exec`) and each thread resumed with a work order was given and did. The loopback
  // model follows the plan the test wrote into the text (helpers/fake-host-port.mjs): one MASP tool call a request, then
  // the final message.
  readonly portRuns: { kind: "port" | "resume"; prompt: string; calls: { tool: string; args: Record<string, unknown> }[]; one_step?: boolean }[] = []
  private portOutput(input: Json): Json[] | undefined {
    const items = input.input as Json[]
    const text = items.filter(item => item.role === "user").flatMap(item => Array.isArray(item.content) ? (item.content as Json[]).map(c => typeof c.text === "string" ? c.text : "") : [typeof item.content === "string" ? item.content : ""]).join("\n")
    const port = text.includes("You are a MASP Port"), order = !port && text.includes(WORK_ORDER_MARK) && text.includes("<<thread:")
    if (!port && !order) {
      // A turn whose prompt is a work order with nothing written for the stand-in to do: recorded, then answered as usual.
      const last = items.filter(item => item.role === "user").at(-1)
      if (text.includes(WORK_ORDER_MARK) && JSON.stringify(last?.content ?? "").includes("MASP work order") && !this.portRuns.some(r => r.prompt === text)) this.portRuns.push({ kind: "resume", prompt: text, calls: [] })
      return undefined
    }
    if (port && text.includes(ONE_STEP_MARK)) {
      // LLD 16 §19: a one-step Port has no tool: one object, or nothing.
      const answer = oneStepAnswer(text) as string | undefined
      if (oneStepSettles(answer)) this.portRuns.push({ kind: "port", prompt: text, calls: [], one_step: true })
      return [{ type: "message", id: `msg_answer_${this.modelInputs.length}`, role: "assistant", status: "completed", content: [{ type: "output_text", text: answer ?? "I have no result.", annotations: [] }] }]
    }
    const p = plan(text, port ? "port" : "thread") as { calls: { tool: string; args: Record<string, unknown> }[]; result?: unknown; fail: boolean }
    // Only what happened since the prompt that carries the plan counts: a resumed thread has earlier calls in its history.
    const marked = (item: Json) => item.role === "user" && JSON.stringify(item.content ?? "").includes(port ? "You are a MASP Port" : "MASP work order")
    let from = 0
    items.forEach((item, index) => { if (marked(item)) from = index })
    const done = items.slice(from).filter(item => item.type === "function_call_output").length
    if (done === 0) this.portRuns.push({ kind: port ? "port" : "resume", prompt: text, calls: p.calls })
    const call = p.calls[done]
    if (call) return [{ type: "function_call", id: `fc_port_${this.modelInputs.length}`, call_id: `call_port_${this.modelInputs.length}`, namespace: "mcp__masp", name: call.tool, arguments: JSON.stringify(call.args) }]
    const final = port ? (p.fail ? "I have no result." : JSON.stringify(p.result)) : "Done with the work order."
    return [{ type: "message", id: `msg_port_${this.modelInputs.length}`, role: "assistant", status: "completed", content: [{ type: "output_text", text: final, annotations: [] }] }]
  }
  private model = createServer(async (req, res) => {
    if (!req.url?.includes("responses")) { res.writeHead(404).end(); return }
    let text = ""
    for await (const chunk of req) text += chunk
    const input = JSON.parse(text) as Json
    this.modelInputs.push(input)
    const lastUser = (input.input as Json[]).filter(item => item.role === "user").at(-1)
    const call = [...this.calls].find(([marker]) => JSON.stringify(lastUser).includes(marker))
    const output = call ? (call[1].sent ? [] : [{ type: "function_call", id: "fc_" + call[0], call_id: call[0], namespace: "mcp__masp", name: call[1].name, arguments: JSON.stringify(call[1].args) }]) : this.portOutput(input) ?? this.responder(input)
    if (call) call[1].sent = true
    res.writeHead(200, { "content-type": "text/event-stream" })
    const emit = (type: string, data: Json) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
    const response = { id: `resp_${this.modelInputs.length}`, object: "response", status: "in_progress", output: [] }
    emit("response.created", { response })
    output.forEach((item, index) => {
      emit("response.output_item.added", { output_index: index, item })
      if (item.type === "function_call") emit("response.function_call_arguments.done", { item_id: item.id, output_index: index, arguments: item.arguments })
      emit("response.output_item.done", { output_index: index, item })
    })
    emit("response.completed", { response: { ...response, status: "completed", output, usage: this.usage } })
    res.end()
  })
  private calls = new Map<string, { name: string; args: Json; sent: boolean }>()

  constructor() {
    const fixture = fixtureHome()
    this.home = fixture.home
    this.env = fixture.env
    this.codexHome = join(this.home, ".codex")
    this.project = join(this.home, "project")
    mkdirSync(this.codexHome); mkdirSync(this.project)
    Object.assign(this.env, { CODEX_HOME: this.codexHome, CODEX_SQLITE_HOME: this.codexHome, CODEX_BIN: codexBinary(), OPENAI_API_KEY: undefined, CODEX_API_KEY: undefined })
  }
  async open(): Promise<void> {
    await new Promise<void>(resolve => this.model.listen(0, "127.0.0.1", resolve))
    const address = this.model.address()
    if (!address || typeof address === "string") throw new Error("No loopback model")
    writeFileSync(join(this.codexHome, "config.toml"), `model = "gpt-5.2-codex"\nmodel_provider = "fixture"\napproval_policy = "never"\nweb_search = "disabled"\n[model_providers.fixture]\nname = "Local fixture"\nbase_url = "http://127.0.0.1:${address.port}/v1"\nwire_api = "responses"\nrequires_openai_auth = false\n[analytics]\nenabled = false\n[feedback]\nenabled = false\n[features]\nremote_models = false\n`)
    await this.start()
  }
  async start(): Promise<void> {
    const bin = codexBinary()
    if (!bin) throw new Error("Codex runtime unavailable")
    const child = spawn(bin, ["app-server", "--stdio", ...(this.disableHooks ? ["--disable", "hooks"] : [])], { cwd: this.project, env: this.env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] })
    this.process = child
    child.stderr.on("data", chunk => { this.stderr += String(chunk) })
    child.on("exit", () => {
      this.permissions.clear()
      for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error("Codex exited: " + this.stderr.slice(-2000))) }
      this.pending.clear()
    })
    createInterface({ input: child.stdout }).on("line", line => {
      const message = JSON.parse(line) as Json
      this.messages.push(message)
      if (message.id !== undefined && message.method) this.onRequest?.(message)
      const pending = this.pending.get(message.id as number)
      if (pending && !message.method) {
        clearTimeout(pending.timer); this.pending.delete(message.id as number)
        if (message.error) pending.reject(new Error(JSON.stringify(message.error)))
        else pending.resolve(message.result as Json)
      }
    })
    await this.call("initialize", { clientInfo: { name: "masp_fixture", version: "0" }, capabilities: { experimentalApi: true } })
    this.notify("initialized", {})
  }
  call(method: string, params: Json): Promise<Json> {
    const id = ++this.id
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`Codex ${method} timed out: ${this.stderr.slice(-2000)}`)) }, 25_000)
      this.pending.set(id, { resolve, reject, timer })
      this.process!.stdin.write(JSON.stringify({ id, method, params }) + "\n")
    })
  }
  notify(method: string, params: Json): void { this.process!.stdin.write(JSON.stringify({ method, params }) + "\n") }
  reply(id: unknown, result: unknown): void { this.process!.stdin.write(JSON.stringify({ id, result }) + "\n") }
  async trustFixtureHooks(): Promise<void> {
    const list = await this.call("hooks/list", { cwds: [this.project] }) as { data: { hooks: { key: string; currentHash: string }[] }[] }
    for (const hook of list.data[0]?.hooks ?? []) appendFileSync(join(this.codexHome, "config.toml"), `\n[hooks.state.${JSON.stringify(hook.key)}]\ntrusted_hash = ${JSON.stringify(hook.currentHash)}\n`)
    await this.stop(); await this.start()
  }
  async install(server: string): Promise<void> {
    await this.stop()
    installCredentials(server, this.home, "codex")
    prepareHarnessRuntime(this.home)
    const result = await runNode(installedCli(this.home), ["setup", "--platform", "codex", "--server", server, "--no-service", "--no-watch"], this.env, this.home)
    if (result.code) throw new Error(result.err + result.out)
    const storeFile = readdirSync(join(this.home, ".masp/codex/stores")).find(file => /^[0-9a-f-]{36}\.json$/.test(file))!
    this.storeID = JSON.parse(readFileSync(join(this.home, ".masp/codex/stores", storeFile), "utf8")).id
    this.env.MASP_SERVER = server
    this.env.MASP_CODEX_STORE = this.storeID
    this.onRequest = message => {
      const params = message.params as Json
      if ((params._meta as Json)?.codex_approval_kind === "mcp_tool_call") { this.toolApprovals.push(params); this.reply(message.id, { action: "accept", content: {} }) }
      else this.permissions.set(String(message.id), message)
    }
    await this.start()
    if (!this.disableHooks) await this.trustFixtureHooks()
  }
  async tool(threadId: string, name: string, args: Json): Promise<Json> {
    const marker = "MASP_FIXTURE_" + randomUUID()
    this.calls.set(marker, { name, args, sent: false })
    const { turn } = await this.call("turn/start", { threadId, approvalPolicy: "on-request", input: [{ type: "text", text: marker, text_elements: [] }] }) as { turn: { id: string } }
    let item: Json | undefined
    await waitFor(async () => {
      item = (this.messages.find(m => m.method === "item/completed" && (m.params as Json)?.threadId === threadId && ((m.params as Json).item as Json)?.id === marker)?.params as Json)?.item as Json | undefined
      return Boolean(item)
    }, 25000 + (typeof args.wait_s === "number" ? args.wait_s * 1000 : 0), "native tool " + name)   // a waited read (LLD 12 §9.4) takes its wait
    await waitFor(async () => this.messages.some(m => m.method === "turn/completed" && ((m.params as Json)?.turn as Json)?.id === turn.id), 20000, "native tool turn completion")
    this.calls.delete(marker)
    if (item!.error) throw new Error(JSON.stringify(item!.error))
    const result = item!.result as { structuredContent?: Json; content: { text?: string }[] }
    if (result.structuredContent) return result.structuredContent
    try { return JSON.parse(result.content.find(c => c.text)?.text ?? "{}") as Json } catch { return { text: result.content.map(c => c.text ?? "").join("\n\n") } }
  }
  async stop(): Promise<void> {
    const child = this.process
    if (!child || child.exitCode !== null) return
    await new Promise<void>(resolve => {
      const timer = setTimeout(() => child.kill(), 3000)
      child.once("exit", () => { clearTimeout(timer); resolve() })
      child.stdin.end()
    })
  }
  async close(): Promise<void> {
    await this.stop()
    this.model.closeAllConnections()
    await new Promise<void>(resolve => this.model.close(() => resolve()))
  }
}
