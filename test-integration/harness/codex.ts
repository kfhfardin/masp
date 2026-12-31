import { mkdirSync, readFileSync, existsSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { NativeHost, codexBinary, type Json } from "../codex/native.js"
import { waitFor } from "../helpers/server.js"
import { installedCli, runNode } from "../helpers/universal.js"
import { recordOutcome } from "../helpers/approval-outcome.js"
import type { AdapterHarness, HostSession, Rig, Seed } from "./harness.js"

// Shared duties use real Codex-created metadata, the built hook and real MCP calls.
// I40/I41 separately prove native hook trust/execution and protocol routing.
class CodexRig implements Rig {
  readonly host = new NativeHost()
  readonly home = this.host.home
  readonly projectA = this.host.project
  readonly projectB = join(this.home, "project-b")
  private sessions = new Map<HostSession, string>()
  private parents = new Map<string, string>()
  private contexts = new Map<string, string>()
  // What the last hook event printed for the model (undefined when it printed no context), unlike `contexts`, the last one seen.
  private printed: string | undefined
  constructor() { mkdirSync(this.projectB) }
  async open(): Promise<void> { await this.host.open() }
  private remember(id: string, directory: string): HostSession {
    const session = { id: this.host.storeID ? `cx:${this.host.storeID}:${id}` : id, directory }
    this.sessions.set(session, id)
    return session
  }
  private native(session: HostSession): string { return this.sessions.get(session)! }
  private async event(session: HostSession, event: string, fields: Json = {}): Promise<Json> {
    const native = this.native(session), parent = this.parents.get(native)
    const input = { hook_event_name: parent && event === "SessionStart" ? "SubagentStop" : event, session_id: parent ?? native, ...(parent ? { agent_id: native } : {}), cwd: session.directory, ...fields }
    const result = await runNode(join(this.home, ".masp/runtime/adapter-launcher.cjs"), ["codex-hook", this.host.storeID], this.host.env, session.directory, JSON.stringify(input))
    const output = JSON.parse(result.out || "{}") as Json
    const context = (output.hookSpecificOutput as Json)?.additionalContext ?? output.reason
    this.printed = typeof context === "string" ? context : undefined
    if (typeof context === "string") this.contexts.set(session.id, context)
    return output
  }
  async seed(seeds: Seed[]): Promise<HostSession[]> {
    const result: HostSession[] = []
    for (const seed of seeds) result.push(seed.parent ? await this.spawnSubagent(seed.parent, seed.title) : await this.create(seed.title, seed.directory ?? this.projectA, false))
    return result
  }
  async install(serverUrl: string): Promise<void> {
    this.host.disableHooks = true
    await this.host.install(serverUrl)
    for (const [session, id] of this.sessions) session.id = `cx:${this.host.storeID}:${id}`
    const result = await runNode(join(this.home, ".masp/runtime/adapter-launcher.cjs"), ["codex-hook", this.host.storeID, "--backfill"], this.host.env, this.home)
    if (result.code || result.err.includes("[masp]")) throw new Error(result.err)
  }
  private async create(title: string, directory: string, active: boolean): Promise<HostSession> {
    const { thread } = await this.host.call("thread/start", { cwd: directory, approvalPolicy: "on-request" }) as { thread: { id: string } }
    const session = this.remember(thread.id, directory)
    if (title) await this.host.call("thread/name/set", { threadId: thread.id, name: title })
    if (active) await this.event(session, "SessionStart", { source: "startup" })
    else {
      const { turn } = await this.host.call("turn/start", { threadId: thread.id, input: [{ type: "text", text: "history fixture", text_elements: [] }] }) as { turn: { id: string } }
      await waitFor(async () => this.host.messages.some(m => m.method === "turn/completed" && ((m.params as Json)?.turn as Json)?.id === turn.id), 10000, "persist native history")
    }
    return session
  }
  openSession(title: string, directory = this.projectA): Promise<HostSession> { return this.create(title, directory, true) }
  async spawnSubagent(parent: HostSession, title: string): Promise<HostSession> {
    const list = async () => (await this.host.call("thread/list", { parentThreadId: this.native(parent), sourceKinds: ["subAgentThreadSpawn"], useStateDbOnly: true }) as { data: Json[] }).data
    const before = new Set((await list()).map(t => t.id))
    let sent = false
    this.host.responder = () => {
      if (sent) return []
      sent = true
      return [{ type: "function_call", id: "fc_spawn", call_id: "call_spawn", namespace: "multi_agent_v1", name: "spawn_agent", arguments: JSON.stringify({ message: title }) }]
    }
    await this.host.call("turn/start", { threadId: this.native(parent), input: [{ type: "text", text: "spawn a fixture child", text_elements: [] }] })
    let child: Json | undefined
    await waitFor(async () => {
      child = (await list()).find(t => !before.has(t.id))
      return Boolean(child)
    }, 15000, "Codex child creation")
    const session = this.remember(child!.id as string, parent.directory)
    this.parents.set(child!.id as string, this.native(parent))
    await this.host.call("thread/name/set", { threadId: child!.id, name: title })
    await waitFor(async () => (await this.host.call("thread/read", { threadId: child!.id, includeTurns: false }) as { thread: { status: { type: string } } }).thread.status.type === "idle", 15000, "Codex child idle")
    this.host.responder = () => []
    if (this.host.storeID) await this.event(session, "SubagentStart")
    return session
  }
  async act(s: HostSession): Promise<void> { await this.event(s, "SessionStart", { source: "resume" }) }
  async rename(s: HostSession, title: string): Promise<void> {
    await this.host.call("thread/name/set", { threadId: this.native(s), name: title }); await this.act(s)
  }
  async prompt(s: HostSession, text: string): Promise<string | undefined> { await this.event(s, "UserPromptSubmit", { prompt: text }); return this.printed }
  async compact(s: HostSession): Promise<string | undefined> { this.contexts.delete(s.id); await this.event(s, "SessionStart", { source: "compact" }); return this.contexts.get(s.id) }
  async callTool(s: HostSession, name: string, input: Json): Promise<Json> {
    await this.up()
    await this.host.call("thread/resume", { threadId: this.native(s) })
    return this.host.tool(this.native(s), name, input)
  }
  async watchFolders(serverUrl: string, seconds: number, more: Record<string, string> = {}): Promise<{ code: number; out: string }> { const r = await runNode(installedCli(this.home), ["folders", "--for", String(seconds), "--server", serverUrl], { ...this.host.env, ...more }, this.home); return { code: r.code, out: r.out + r.err } }
  async portRound(serverUrl: string, more: Record<string, string> = {}): Promise<{ code: number; out: string }> { const r = await runNode(installedCli(this.home), ["port", "--server", serverUrl], { ...this.host.env, ...more }, this.home); return { code: r.code, out: r.out + r.err } }
  portRuns(): { kind: "port" | "resume"; prompt: string; calls: { tool: string; args: Record<string, unknown> }[]; one_step?: boolean }[] { return this.host.portRuns }
  // Closed means no engine holds the thread: Codex itself refuses a second writer ("already has an active writer"), so the
  // rig's app-server is stopped; it comes back when the rig next needs it, and then holds only the threads it resumes.
  private stopped = false
  async endSession(s: HostSession): Promise<void> { await this.event(s, "SessionEnd"); await this.host.stop(); this.stopped = true }
  private async up(): Promise<void> { if (this.stopped) { await this.host.start(); this.stopped = false } }
  // Codex has no hook for each tool call: the step is a real shell call in a real turn, which the adapter reads from the
  // rollout when the turn ends (finishTurn). The kind is always a command.
  async toolStep(s: HostSession, _kind: "read" | "edit" | "command", target: string): Promise<void> {
    let sent = false
    const before = this.host.responder
    this.host.responder = () => {
      if (sent) return [{ type: "message", id: "msg_step", role: "assistant", status: "completed", content: [{ type: "output_text", text: "Took the step.", annotations: [] }] }]
      sent = true
      return [{ type: "function_call", id: "fc_step", call_id: "call_step_" + Date.now(), name: "shell", arguments: JSON.stringify({ command: ["echo", target] }) }]
    }
    try {
      const { turn } = await this.host.call("turn/start", { threadId: this.native(s), input: [{ type: "text", text: "step fixture", text_elements: [] }] }) as { turn: { id: string } }
      await waitFor(async () => this.host.messages.some(m => m.method === "turn/completed" && ((m.params as Json)?.turn as Json)?.id === turn.id), 30000, "Codex turn with a step")
    } finally { this.host.responder = before }
    // The real engine ends each turn with its Stop hook; the rig drives the hooks itself.
    await this.event(s, "Stop")
  }
  // The rig drives MASP's hooks itself (the engine's own are off): the turn starts at UserPromptSubmit, and the hook after a
  // tool call is what hands a work order in.
  async midTurn(s: HostSession, ask: () => Promise<unknown>): Promise<string> {
    await this.event(s, "UserPromptSubmit", { prompt: "go on with the task" })
    await ask()
    const out = await this.event(s, "PostToolUse", { tool_name: "Bash", tool_input: { command: "echo step" }, tool_response: {} })
    const context = (out.hookSpecificOutput as Json | undefined)?.additionalContext
    return typeof context === "string" ? context : ""
  }
  // The rig drives MASP's hooks itself. A command is Codex's shell tool ("Bash" to a hook); an edit is `apply_patch`, whose
  // patch text names the file. `preToolUseApproved = false` stands for a user who has not approved the new hook yet.
  preToolUseApproved = true
  async withoutCheckBefore(during: () => Promise<void>): Promise<void> {
    this.preToolUseApproved = false
    try { await during() } finally { this.preToolUseApproved = true }
  }
  async toolAttempt(s: HostSession, kind: "read" | "edit" | "command", target: string, content?: string): Promise<{ held: boolean; given: string }> {
    const patch = ["*** Begin Patch", "*** Add File: " + target, ...(content ?? "").split("\n").map((l) => "+" + l), "*** End Patch"].join("\n")
    const call = { tool_name: kind === "edit" ? "apply_patch" : kind === "command" ? "Bash" : "read_file", tool_input: kind === "edit" ? { command: patch } : kind === "command" ? { command: target } : { path: target }, tool_use_id: "call_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8) }
    const context = (out: Json) => { const c = (out.hookSpecificOutput as Json | undefined)?.additionalContext; return typeof c === "string" ? c : "" }
    let given = ""
    if (this.preToolUseApproved) {
      const before = await this.event(s, "PreToolUse", call)
      const decided = before.hookSpecificOutput as Json | undefined
      if (decided?.permissionDecision === "deny") return { held: true, given: String(decided.permissionDecisionReason ?? "") }
      given = context(before)
    }
    if (kind === "edit" && content !== undefined) { const file = resolve(s.directory, target); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, content) }
    const after = context(await this.event(s, "PostToolUse", { ...call, tool_response: {} }))
    return { held: false, given: [given, after].filter(Boolean).join("\n\n") }
  }
  async pauseDelivery(): Promise<void> {}
  async allowAllTools(): Promise<void> {}
  async consentPrompts(s: HostSession): Promise<{ id: string; text: string }[]> {
    return [...this.host.permissions].filter(([, m]) => (m.params as Json).threadId === this.native(s)).map(([id, m]) => ({ id, text: (m.params as Json).message as string }))
  }
  async replyConsent(s: HostSession, id: string, decision: "approve" | "deny"): Promise<void> {
    const request = this.host.permissions.get(id)
    if (!request || (request.params as Json).threadId !== this.native(s)) throw new Error("Wrong thread consent reply")
    this.host.permissions.delete(id)
    this.host.reply(Number(id), decision === "approve" ? { action: "accept", content: { decision: "Allow" } } : { action: "decline" })
  }
  recordOutcome(base: string, agent: string, id: string, decision: "approve_once" | "deny", collect = false): void { recordOutcome(base, agent, id, decision, "codex.elicitation", collect) }
  async lastModelInput(s: HostSession): Promise<string | undefined> { return this.contexts.get(s.id) }
  async modelInputs(s: HostSession): Promise<string[]> { const value = this.contexts.get(s.id); return value ? [value] : [] }
  async modelContext(s: HostSession): Promise<string | undefined> { return this.contexts.get(s.id) }
  async respond(s: HostSession, u: { input: number; cacheRead: number; output: number }): Promise<void> {
    this.host.usage = { input_tokens: u.input + u.cacheRead, input_tokens_details: { cached_tokens: u.cacheRead }, output_tokens: u.output, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: u.input + u.cacheRead + u.output }
    const { turn } = await this.host.call("turn/start", { threadId: this.native(s), input: [{ type: "text", text: "usage fixture", text_elements: [] }] }) as { turn: { id: string } }
    await waitFor(async () => this.host.messages.some(m => m.method === "turn/completed" && ((m.params as Json)?.turn as Json)?.id === turn.id), 20000, "Codex turn with usage")
  }
  async sweepUsage(): Promise<void> {
    const result = await runNode(join(this.home, ".masp/runtime/adapter-launcher.cjs"), ["codex-hook", this.host.storeID, "--usage-sweep"], this.host.env, this.home)
    if (result.code) throw new Error("usage sweep failed: " + result.err)
  }
  async modelRequestCount(): Promise<number | undefined> { return undefined }
  contextMark(s: HostSession): unknown {
    const dir = join(this.home, ".masp", "codex", "threads", this.host.storeID, this.native(s), "agents")
    const file = join(dir, encodeURIComponent(s.id) + ".json")
    return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { meta?: { contextMark?: unknown } }).meta?.contextMark : undefined
  }
  async finishTurn(s: HostSession, stopHookActive = false): Promise<{ blocked: boolean; reason?: string }> {
    const out = await this.event(s, this.parents.has(this.native(s)) ? "SubagentStop" : "Stop", { stop_hook_active: stopHookActive })
    return { blocked: out.decision === "block", ...(typeof out.reason === "string" ? { reason: out.reason } : {}) }
  }
  seedForeignConfig(): void { throw new Error("Codex installation is covered by I40") }
  configText(): string { return readFileSync(join(this.host.codexHome, "config.toml"), "utf8") }
  ourEntries(): number { return this.configText().includes("codex-relay") ? 1 : 0 }
  masp(): { code: number; out: string } { throw new Error("Codex installation is covered by I40") }
  adapterFilesPresent(): boolean { return existsSync(join(this.home, ".masp/runtime/adapter-launcher.cjs")) }
  async adapterActive(): Promise<boolean> { return Boolean(this.host.storeID) }
  toolsConfigured(server: string): boolean { return this.configText().includes(server) && this.ourEntries() === 1 }
  async close(): Promise<void> { await this.host.close() }
}
export const codex: AdapterHarness = { platform: "codex", activeHookDelivery: true, available: () => Boolean(codexBinary()), async open() { const rig = new CodexRig(); await rig.open(); return rig } }
