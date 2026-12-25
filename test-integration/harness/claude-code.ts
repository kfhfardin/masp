// The Claude Code harness: no Anthropic account needed. It drives the real built hook (dist/adapters/claude-code/
// hook.js, installed by the real `masp setup`) with the documented hook payloads, and writes transcripts in the
// record shapes verified on Claude Code 2.1.308 (LLD §8.4–8.5). A `claude` shim on PATH answers --version.
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process"
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { randomBytes, randomUUID } from "node:crypto"
import { parse } from "jsonc-parser"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { ElicitRequestSchema, type ElicitResult } from "@modelcontextprotocol/sdk/types.js"
import type { AdapterHarness, HostSession, Rewake, Rig, Seed } from "./harness.js"
import { installCredentials, waitFor } from "../helpers/server.js"
import { recordOutcome } from "../helpers/approval-outcome.js"
import { configureHarnessAdapter, harnessCommand, installedCli, runNode, runtime, versionExecutable } from "../helpers/universal.js"

const CLI = join(process.cwd(), "packages", "mainspace", "dist", "cli.js")
const HOOK_EVENTS = ["SessionStart", "SubagentStart", "UserPromptSubmit", "Stop", "SubagentStop", "SessionEnd", "PreToolUse", "PostToolUse", "PreCompact"]
const FAKE_VERSION = "2.1.316"

// Claude Code's project directory name: every non-alphanumeric character of the cwd becomes "-".
const projectKey = (dir: string) => dir.replace(/[^A-Za-z0-9]/g, "-")

class ClaudeCodeRig implements Rig {
  recordOutcome(base: string, agentID: string, id: string, decision: "approve_once" | "deny", collect = false): void {
    recordOutcome(base, agentID, id, decision, "claude-code.elicitation", collect)
  }
  readonly home: string
  readonly projectA: string
  readonly projectB: string
  private readonly configDir: string
  private readonly env: NodeJS.ProcessEnv
  private readonly subagents = new Map<string, string>()   // agent_id -> parent session id
  private clock = Date.now() - 60_000
  private readonly permissions = new Map<string, { session: string; text: string; reply: (answer: ElicitResult) => void }>()

  constructor() {
    this.home = mkdtempSync(join(tmpdir(), "masp-cc-"))
    this.projectA = join(this.home, "proj")
    this.projectB = join(this.home, "proj2")
    this.configDir = join(this.home, ".claude")
    for (const p of [this.projectA, this.projectB, this.configDir]) mkdirSync(p, { recursive: true })
    // A fake `claude`: answers --version, and `mcp add|get|remove` against a JSON file, the two things setup and
    // doctor use. A Node script behind a thin shim so it behaves the same on every OS.
    const bin = join(this.home, "bin")
    mkdirSync(bin)
    const script = join(bin, "fake-claude.mjs")
    writeFileSync(script, `
import { existsSync, readFileSync, writeFileSync } from "node:fs"
const file = ${JSON.stringify(join(bin, "mcp.json"))}
const read = () => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {})
const argv = process.argv.slice(2)
if (argv.includes("-p")) {
  // LLD 16: a Port session (-p with an MCP config) or the thread's own session resumed with a work order (-p --resume).
  const { runPort, runResume, oneStepAnswer, oneStepSettles } = await import(${JSON.stringify(pathToFileURL(join(process.cwd(), "test-integration", "helpers", "fake-host-port.mjs")).href)})
  const { appendFileSync } = await import("node:fs")
  let prompt = ""
  for await (const chunk of process.stdin) prompt += String(chunk)
  const log = (entry) => appendFileSync(${JSON.stringify(join(bin, "port.log"))}, JSON.stringify({ argv, port_session: process.env.MASP_PORT_SESSION ?? null, ...entry }) + "\\n")
  const value = (flag) => argv[argv.indexOf(flag) + 1]
  if (value("--tools") === "SendMessage") {
    // The sender of a live wake: the order goes to the channel of an open session, which then runs a turn with it.
    const { readdirSync } = await import("node:fs")
    const { join } = await import("node:path")
    const to = /^Recipient: uds:(.+)$/m.exec(prompt)?.[1]
    const mark = "Text:" + String.fromCharCode(10)
    const order = prompt.slice(prompt.indexOf(mark) + mark.length)
    const dir = join(process.env.CLAUDE_CONFIG_DIR, "sessions")
    const open = readdirSync(dir).map((n) => JSON.parse(readFileSync(join(dir, n), "utf8"))).find((s) => s.messagingSocketPath === to)
    console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "toolu_send", name: "SendMessage", input: { to: "uds:" + to, message: order } }] } }))
    console.log(JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_send", is_error: !open, content: open ? "sent" : "No agent named '" + to + "' is reachable" }] } }))
    console.log(JSON.stringify({ type: "result", result: "", usage: { input_tokens: 4, cache_creation_input_tokens: 0, cache_read_input_tokens: 10000, output_tokens: 60 } }))
    if (open) await runResume(open.sessionId, order, { ...process.env, MASP_PORT_SESSION: "", MASP_PORT_AGENT: "" }, "", log, false)
    process.exit(0)
  }
  const resumed = argv.includes("--resume")
  if (!resumed && !argv.includes("--mcp-config")) {
    // LLD 16 §19: a one-step Port has no tool and no MCP server: the brief in, one object out.
    const answer = oneStepAnswer(prompt)
    if (oneStepSettles(answer)) log({ kind: "port", one_step: true, calls: [], answers: [], cwd: process.cwd(), prompt })
    if (answer === undefined) process.exit(3)
    console.log(JSON.stringify({ type: "result", result: answer, session_id: "port", usage: { input_tokens: 300, cache_creation_input_tokens: 0, cache_read_input_tokens: 3000, output_tokens: 40 } }))
    process.exit(0)
  }
  const text = resumed ? await runResume(value("--resume"), prompt, process.env, "", log) : await runPort(prompt, value("--mcp-config"), log)
  if (text === undefined) process.exit(3)
  console.log(JSON.stringify({ type: "result", result: text, session_id: resumed ? value("--resume") : "port", usage: { input_tokens: 900, cache_creation_input_tokens: 0, cache_read_input_tokens: 4100, output_tokens: 60 } }))
  process.exit(0)
}
const [cmd, sub, ...rest] = process.argv.slice(2)
if (cmd === "--version") { console.log("${FAKE_VERSION} (Claude Code)"); process.exit(0) }
if (cmd === "mcp" && sub === "get") { const s = read()[rest[0]]; if (!s) { console.error("No MCP server found with name: " + rest[0]); process.exit(1) } console.log(rest[0] + ":\\n  Scope: User\\n  Type: http\\n  URL: " + s.url); process.exit(0) }
if (cmd === "mcp" && sub === "add") { const name = rest.filter((a) => !a.startsWith("-") && a !== "http" && a !== "user")[0]; const url = rest[rest.length - 1]; const all = read(); all[name] = { url }; writeFileSync(file, JSON.stringify(all)); console.log("Added HTTP MCP server " + name); process.exit(0) }
if (cmd === "mcp" && sub === "remove") { const all = read(); delete all[rest[0]]; writeFileSync(file, JSON.stringify(all)); process.exit(0) }
console.error("fake claude: unsupported " + process.argv.slice(2).join(" ")); process.exit(2)
`)
    if (process.platform === "win32") writeFileSync(join(bin, "claude.cmd"), `@"${process.execPath}" "${script}" %*\r\n`)
    else {
      writeFileSync(join(bin, "claude"), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`)
      chmodSync(join(bin, "claude"), 0o755)
    }
    this.env = {
      ...process.env,
      HOME: this.home,
      USERPROFILE: this.home,
      MASP_DATA_DIR: join(this.home, ".masp"),
      CLAUDE_CONFIG_DIR: this.configDir,
      PATH: bin + delimiter + (process.env.PATH ?? ""),
    }
  }

  private transcriptPath(s: HostSession, parent?: string): string {
    const base = join(this.configDir, "projects", projectKey(s.directory))
    return parent ? join(base, parent, "subagents", `agent-${s.id}.jsonl`) : join(base, `${s.id}.jsonl`)
  }

  private writeTranscript(s: HostSession, opts: { title?: string | undefined; parent?: string | undefined; createdAt: number }): string {
    const path = this.transcriptPath(s, opts.parent)
    mkdirSync(join(path, ".."), { recursive: true })
    const cwd = s.directory.replace(/\\/g, "\\\\")
    const iso = (ms: number) => new Date(ms).toISOString()
    const lines = [
      `{"parentUuid":null,"isSidechain":${opts.parent ? "true" : "false"},${opts.parent ? `"agentId":"${s.id}",` : ""}"type":"user","uuid":"${randomUUID()}","timestamp":"${iso(opts.createdAt)}","cwd":"${cwd}","sessionId":"${opts.parent ?? s.id}","version":"${FAKE_VERSION}","gitBranch":"main","entrypoint":"cli","message":{"role":"user","content":"hello"}}`,
      `{"type":"assistant","uuid":"${randomUUID()}","timestamp":"${iso(opts.createdAt + 1500)}","message":{"model":"claude-opus-5","role":"assistant","content":[]},"requestId":"req_${randomBytes(4).toString("hex")}"}`,
    ]
    if (opts.title) lines.push(`{"type":"ai-title","aiTitle":${JSON.stringify(opts.title)},"sessionId":"${opts.parent ?? s.id}"}`)
    writeFileSync(path, lines.join("\n") + "\n")
    return path
  }

  // Spawns the installed hook exactly as Claude Code would: JSON on stdin, cwd = the session's directory. Returns
  // what the hook printed (the additionalContext JSON on the synchronous events, nothing otherwise).
  private hook(payload: Record<string, unknown>): string {
    return execFileSync(process.execPath, [join(this.home, ".masp", "runtime", "adapter-launcher.cjs"), "hook"], {
      input: JSON.stringify(payload),
      env: this.env,
      cwd: String(payload.cwd),
      stdio: ["pipe", "pipe", "ignore"],
      timeout: 30_000,
      windowsHide: true,
      encoding: "utf8",
    })
  }

  // LLD 14 §13.3: the installed background Stop hook, spawned as Claude Code spawns an `async` + `asyncRewake` handler: the Stop
  // payload on stdin, running beside the session until it exits (2 wakes the session with its stderr) or is ended.
  private readonly rewakes = new Set<ChildProcess>()
  armRewake(s: HostSession): Rewake {
    const child = spawn(process.execPath, [join(this.home, ".masp", "runtime", "adapter-launcher.cjs"), "hook", "--rewake"], { env: this.env, cwd: s.directory, stdio: ["pipe", "ignore", "pipe"], windowsHide: true })
    this.rewakes.add(child)
    let stderr = ""
    child.stderr!.on("data", (c: Buffer) => { stderr += String(c) })
    const done = new Promise<{ code: number | null; stderr: string }>((resolve) => child.once("exit", (code) => { this.rewakes.delete(child); resolve({ code, stderr }) }))
    child.stdin!.end(JSON.stringify({ session_id: s.id, transcript_path: this.transcriptPath(s), cwd: s.directory, hook_event_name: "Stop", stop_hook_active: false }))
    return { done, running: () => child.exitCode === null && child.signalCode === null, kill: () => { if (child.exitCode === null) child.kill() } }
  }

  private static context(stdout: string): string | undefined {
    const line = stdout.split("\n").find((l) => l.startsWith("{"))
    if (!line) return undefined
    try {
      return (JSON.parse(line) as { hookSpecificOutput?: { additionalContext?: string } }).hookSpecificOutput?.additionalContext
    } catch {
      return undefined
    }
  }

  // The user types a prompt: UserPromptSubmit (sync) reports the work line and prints the table when it changed.
  async prompt(s: HostSession, text: string): Promise<string | undefined> {
    const out = this.hook({ session_id: s.id, transcript_path: this.transcriptPath(s), cwd: s.directory, hook_event_name: "UserPromptSubmit", prompt: text })
    const ctx = ClaudeCodeRig.context(out)
    if (ctx) this.lastContext.set(s.id, ctx)
    return ctx
  }

  // Claude Code rebuilds the context after compaction and runs SessionStart with source "compact".
  async compact(s: HostSession): Promise<string | undefined> {
    const ctx = ClaudeCodeRig.context(this.hook({ session_id: s.id, transcript_path: this.transcriptPath(s), cwd: s.directory, hook_event_name: "SessionStart", source: "compact" }))
    if (ctx) this.lastContext.set(s.id, ctx)
    return ctx
  }

  // LLD 13 §7.2: the host's PreCompact (plain stdout is the summary's instructions) and a resume the host reports as cold.
  async preCompact(s: HostSession): Promise<string> {
    return this.hook({ session_id: s.id, transcript_path: this.transcriptPath(s), cwd: s.directory, hook_event_name: "PreCompact", trigger: "auto", custom_instructions: "" })
  }

  async resume(s: HostSession, contextTokens: number, expired: boolean): Promise<{ systemMessage?: string | undefined; context?: string | undefined }> {
    const out = this.hook({ session_id: s.id, transcript_path: this.transcriptPath(s), cwd: s.directory, hook_event_name: "SessionStart", source: "resume", context_tokens: contextTokens, prompt_cache_likely_expired: expired })
    const line = out.split("\n").find((l) => l.startsWith("{"))
    const parsed = line ? JSON.parse(line) as { systemMessage?: string; hookSpecificOutput?: { additionalContext?: string } } : {}
    return { systemMessage: parsed.systemMessage, context: parsed.hookSpecificOutput?.additionalContext }
  }

  async lastModelInput(s: HostSession): Promise<string | undefined> {
    return this.lastContext.get(s.id)
  }

  async modelInputs(s: HostSession): Promise<string[]> {
    const text = this.lastContext.get(s.id)
    return text ? [text] : []
  }

  async modelContext(s: HostSession): Promise<string | undefined> {
    return this.lastContext.get(s.id)
  }

  async pauseDelivery(): Promise<void> {
    // Delivery is driven only by the hooks explicitly invoked by the test.
  }

  // LLD 11: one model request as Claude Code records it: two assistant records (two content blocks) with one message id and usage.
  async respond(s: HostSession, u: { input: number; cacheRead: number; output: number }): Promise<void> {
    const parent = this.subagents.get(s.id), path = this.transcriptPath(s, parent)
    if (!existsSync(path)) this.writeTranscript(s, { parent, createdAt: Date.now() - 1_000 })
    const id = "msg_" + randomBytes(6).toString("hex"), at = new Date().toISOString()
    const usage = { input_tokens: u.input, cache_creation_input_tokens: 0, cache_read_input_tokens: u.cacheRead, output_tokens: u.output }
    const rec = (part: number) => JSON.stringify({ type: "assistant", isSidechain: Boolean(parent), timestamp: at, requestId: "req_" + id, message: { id, model: "claude-opus-5", role: "assistant", content: [{ type: "text", text: "part " + part }], usage } })
    appendFileSync(path, rec(1) + "\n" + rec(2) + "\n")
  }

  async sweepUsage(): Promise<void> {
    execFileSync(process.execPath, [join(this.home, ".masp", "runtime", "adapter-launcher.cjs"), "hook", "--usage-sweep"], { env: this.env, stdio: "ignore", timeout: 60_000, windowsHide: true })
  }

  async modelRequestCount(): Promise<number | undefined> { return undefined }

  contextMark(s: HostSession): unknown {
    const file = join(this.home, ".masp", "claude-code", "agents", encodeURIComponent(s.id) + ".json")
    return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { meta?: { contextMark?: unknown } }).meta?.contextMark : undefined
  }

  // A turn ends: the Stop hook (synchronous) may block with pending dispatches as the reason; a subagent's run ends with SubagentStop.
  async finishTurn(s: HostSession, stopHookActive = false): Promise<{ blocked: boolean; reason?: string }> {
    const parent = this.subagents.get(s.id)
    if (parent) {
      this.hook({ session_id: parent, transcript_path: this.transcriptPath({ id: parent, directory: s.directory }), agent_transcript_path: this.transcriptPath(s, parent), cwd: s.directory, hook_event_name: "SubagentStop", agent_id: s.id, stop_hook_active: stopHookActive })
      return { blocked: false }
    }
    const out = this.hook({ session_id: s.id, transcript_path: this.transcriptPath(s), cwd: s.directory, hook_event_name: "Stop", stop_hook_active: stopHookActive })
    const line = out.split("\n").find((l) => l.startsWith("{"))
    if (!line) return { blocked: false }
    const parsed = JSON.parse(line) as { decision?: string; reason?: string }
    if (parsed.decision === "block" && parsed.reason) {
      this.lastContext.set(s.id, parsed.reason)
      return { blocked: true, reason: parsed.reason }
    }
    return { blocked: false }
  }

  // Claude Code reaches the tools over MCP with the agent_id from its identity line: the harness does the same.
  async callTool(s: HostSession, name: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const parent = this.subagents.get(s.id)
    const output = this.hook({ session_id: parent ?? s.id, ...(parent ? { agent_id: s.id } : {}), cwd: s.directory,
      transcript_path: this.transcriptPath(s, parent), hook_event_name: "PreToolUse", tool_name: "mcp__masp__" + name, tool_input: input, permission_mode: "bypassPermissions" })
    const binding = JSON.parse(output) as { hookSpecificOutput: { updatedInput?: Record<string, unknown>; permissionDecision?: string } }
    if (!binding.hookSpecificOutput.updatedInput) throw new Error("PreToolUse did not bind this session: " + output)
    const meta = JSON.parse(readFileSync(join(this.home, ".masp", "claude-code", "meta.json"), "utf8")) as { server: string }
    const client = new Client({ name: "masp-it", version: "0" }, { capabilities: { elicitation: { form: {} } } })
    client.setRequestHandler(ElicitRequestSchema, request => new Promise<ElicitResult>(resolve => {
      const id = randomUUID()
      this.permissions.set(id, { session: s.id, text: request.params.message, reply: resolve })
    }))
    const transport = new StdioClientTransport({ command: process.execPath, args: [join(this.home, ".masp/runtime/adapter-launcher.cjs"), "relay"], env: Object.fromEntries(Object.entries(this.env).filter((e): e is [string, string] => e[1] !== undefined)), stderr: "ignore" })
    await client.connect(transport)
    try {
      await waitFor(async () => {
        const ready = await client.callTool({ name: "masp_agents", arguments: {} })
        return !ready.isError
      }, 15000, "Claude relay connection")
      const r = (await client.callTool({ name, arguments: binding.hookSpecificOutput.updatedInput })) as { structuredContent?: Record<string, unknown>; content: { text: string }[] }
      if (r.structuredContent) return r.structuredContent
      try { return JSON.parse(r.content[0]?.text ?? "{}") as Record<string, unknown> } catch { return { text: r.content.map((c) => c.text).join("\n\n") } }
    } finally {
      await client.close()
    }
  }

  async watchFolders(serverUrl: string, seconds: number, more: Record<string, string> = {}): Promise<{ code: number; out: string }> { const r = await runNode(installedCli(this.home), ["folders", "--for", String(seconds), "--server", serverUrl], { ...this.env, ...more }, this.home); return { code: r.code, out: r.out + r.err } }
  async portRound(serverUrl: string, more: Record<string, string> = {}): Promise<{ code: number; out: string }> { const r = await runNode(installedCli(this.home), ["port", "--server", serverUrl], { ...this.env, ...more }, this.home); return { code: r.code, out: r.out + r.err } }
  portRuns(): { kind: "port" | "resume"; prompt: string; calls: { tool: string; args: Record<string, unknown> }[]; one_step?: boolean }[] {
    const file = join(this.home, "bin", "port.log")
    return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { kind: "port" | "resume"; prompt: string; calls: { tool: string; args: Record<string, unknown> }[] }) : []
  }
  async endSession(s: HostSession): Promise<void> { rmSync(join(this.configDir, "sessions", `${s.id}.json`), { force: true }); this.hook({ session_id: s.id, transcript_path: this.transcriptPath(s), cwd: s.directory, hook_event_name: "SessionEnd", reason: "other" }) }
  async toolStep(s: HostSession, kind: "read" | "edit" | "command", target: string): Promise<void> {
    // What the model wrote around the step is in the transcript, as Claude Code records it.
    mkdirSync(dirname(this.transcriptPath(s)), { recursive: true })
    appendFileSync(this.transcriptPath(s), JSON.stringify({ type: "assistant", uuid: randomUUID(), timestamp: new Date().toISOString(), sessionId: s.id, message: { role: "assistant", content: [{ type: "text", text: "Took the step." }] } }) + String.fromCharCode(10))
    this.hook({ session_id: s.id, transcript_path: this.transcriptPath(s), cwd: s.directory, hook_event_name: "PostToolUse", tool_name: kind === "edit" ? "Edit" : kind === "command" ? "Bash" : "Read", tool_input: kind === "command" ? { command: target } : { file_path: target }, tool_response: {} })
  }

  async toolAttempt(s: HostSession, kind: "read" | "edit" | "command", target: string, content?: string): Promise<{ held: boolean; given: string }> {
    const parent = this.subagents.get(s.id)
    const call = { session_id: parent ?? s.id, ...(parent ? { agent_id: s.id } : {}), transcript_path: this.transcriptPath(s, parent), cwd: s.directory, permission_mode: "default",
      tool_name: kind === "edit" ? "Write" : kind === "command" ? "Bash" : "Read", tool_input: kind === "command" ? { command: target } : kind === "edit" ? { file_path: target, content: content ?? "" } : { file_path: target } }
    const line = this.hook({ ...call, hook_event_name: "PreToolUse" }).split("\n").find((l) => l.startsWith("{"))
    const before = (line ? JSON.parse(line) as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string; additionalContext?: string } } : {}).hookSpecificOutput ?? {}
    if (before.permissionDecision === "deny") return { held: true, given: before.permissionDecisionReason ?? "" }
    if (kind === "edit" && content !== undefined) { const file = resolve(s.directory, target); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, content) }
    // The hook after the call runs in the background (asyncRewake): exit code 2 with its standard error is a hand-in.
    const after = spawnSync(process.execPath, [join(this.home, ".masp", "runtime", "adapter-launcher.cjs"), "hook"], { input: JSON.stringify({ ...call, hook_event_name: "PostToolUse", tool_response: {} }), env: this.env, cwd: s.directory, timeout: 30_000, windowsHide: true, encoding: "utf8" })
    return { held: false, given: [before.additionalContext, after.status === 2 ? after.stderr : ""].filter(Boolean).join("\n\n") }
  }

  async midTurn(s: HostSession, ask: () => Promise<unknown>): Promise<string> {
    this.hook({ session_id: s.id, transcript_path: this.transcriptPath(s), cwd: s.directory, hook_event_name: "UserPromptSubmit", prompt: "go on with the task" })
    await ask()
    mkdirSync(dirname(this.transcriptPath(s)), { recursive: true })
    appendFileSync(this.transcriptPath(s), JSON.stringify({ type: "assistant", uuid: randomUUID(), timestamp: new Date().toISOString(), sessionId: s.id, message: { role: "assistant", content: [{ type: "text", text: "Took the step." }] } }) + String.fromCharCode(10))
    // The hook runs in the background with asyncRewake: its exit code 2 and its standard error are the hand-in.
    const r = spawnSync(process.execPath, [join(this.home, ".masp", "runtime", "adapter-launcher.cjs"), "hook"], {
      input: JSON.stringify({ session_id: s.id, transcript_path: this.transcriptPath(s), cwd: s.directory, hook_event_name: "PostToolUse", tool_name: "Read", tool_input: { file_path: "notes.md" }, tool_response: {} }),
      env: this.env, cwd: s.directory, timeout: 30_000, windowsHide: true, encoding: "utf8",
    })
    return r.status === 2 ? r.stderr : ""
  }

  async allowAllTools(): Promise<void> { /* PreToolUse uses the host's bypass mode; elicitation is still required. */ }

  async consentPrompts(s: HostSession): Promise<{ id: string; text: string }[]> {
    return [...this.permissions].filter(([, p]) => p.session === s.id).map(([id, p]) => ({ id, text: p.text }))
  }

  async replyConsent(s: HostSession, id: string, decision: "approve" | "deny"): Promise<void> {
    const pending = this.permissions.get(id)
    if (!pending || pending.session !== s.id) throw new Error("Wrong thread permission reply")
    this.permissions.delete(id)
    pending.reply(decision === "approve" ? { action: "accept", content: { decision: "Allow" } } : { action: "decline" })
  }

  async seed(seeds: Seed[]): Promise<HostSession[]> {
    const out: HostSession[] = []
    for (const seed of seeds) {
      const directory = seed.directory ?? seed.parent?.directory ?? this.projectA
      const s: HostSession = { id: seed.parent ? randomBytes(8).toString("hex") : randomUUID(), directory }
      this.clock += 2_000
      this.writeTranscript(s, { title: seed.title, parent: seed.parent?.id, createdAt: this.clock })
      if (seed.parent) this.subagents.set(s.id, seed.parent.id)
      out.push(s)
      await new Promise((r) => setTimeout(r, 20))   // distinct mtimes
    }
    return out
  }

  async install(serverUrl: string): Promise<void> {
    installCredentials(serverUrl, this.home, "claude-code")
    configureHarnessAdapter(this.home, serverUrl, "claude-code", join(this.configDir, "settings.json"))
    execFileSync(process.execPath, [join(this.home, ".masp/runtime/adapter-launcher.cjs"), "hook", "--backfill"], { env: this.env, stdio: "ignore", timeout: 60000 })
  }

  async openSession(title: string, directory = this.projectA): Promise<HostSession> {
    const s: HostSession = { id: randomUUID(), directory }
    const out = this.hook({ session_id: s.id, transcript_path: this.transcriptPath(s), cwd: directory, hook_event_name: "SessionStart", source: "startup", model: "claude-opus-5", session_title: title })
    this.lastContext.set(s.id, ClaudeCodeRig.context(out))
    // An open session is in Claude Code's own session list, with the channel other sessions reach it by.
    mkdirSync(join(this.configDir, "sessions"), { recursive: true })
    writeFileSync(join(this.configDir, "sessions", `${s.id}.json`), JSON.stringify({ pid: process.pid, sessionId: s.id, messagingSocketPath: `fake-channel-${s.id}` }))
    return s
  }

  // What the session's model was last given on the context channel (SessionStart, or the latest prompt that changed it).
  private readonly lastContext = new Map<string, string | undefined>()
  contextFor(s: HostSession): string | undefined {
    return this.lastContext.get(s.id)
  }

  async spawnSubagent(parent: HostSession, title: string): Promise<HostSession> {
    const s: HostSession = { id: randomBytes(8).toString("hex"), directory: parent.directory }
    this.subagents.set(s.id, parent.id)
    this.hook({ session_id: parent.id, transcript_path: this.transcriptPath(parent), cwd: parent.directory, hook_event_name: "SubagentStart", agent_id: s.id, agent_type: title })
    return s
  }

  async act(s: HostSession): Promise<void> {
    const parent = this.subagents.get(s.id)
    if (parent) {
      this.hook({ session_id: parent, transcript_path: this.transcriptPath({ id: parent, directory: s.directory }), cwd: s.directory, hook_event_name: "SubagentStop", agent_id: s.id, stop_hook_active: false })
    } else {
      this.hook({ session_id: s.id, transcript_path: this.transcriptPath(s), cwd: s.directory, hook_event_name: "Stop", stop_hook_active: false })
    }
  }

  // A /rename appends a custom-title record to the transcript; the next Stop picks it up.
  async rename(s: HostSession, title: string): Promise<void> {
    const path = this.transcriptPath(s)
    if (!existsSync(path)) this.writeTranscript(s, { createdAt: Date.now() - 5_000 })
    appendFileSync(path, `{"type":"custom-title","customTitle":${JSON.stringify(title)},"sessionId":"${s.id}"}\n`)
    await this.act(s)
  }

  seedForeignConfig(): void {
    writeFileSync(join(this.configDir, "settings.json"), `{
  "permissions": { "allow": ["Bash(git *)"] },
  "hooks": {
    "PreToolUse": [{ "matcher": "Bash", "hooks": [{ "type": "command", "command": "echo keep me" }] }]
  }
}
`)
  }

  configText(): string {
    return readFileSync(join(this.configDir, "settings.json"), "utf8")
  }

  // The most MASP handlers any one event carries: 1 when ours is present exactly once everywhere, 2 if duplicated.
  ourEntries(): number {
    const doc = parse(this.configText(), [], { allowTrailingComma: true }) as { hooks?: Record<string, { hooks?: { command?: string; args?: string[] }[] }[]> }
    const counts = HOOK_EVENTS.map((ev) =>
      (doc.hooks?.[ev] ?? []).reduce((n, g) => n + (g.hooks ?? []).filter((h) => String(h.args?.[0] ?? h.command ?? "").endsWith("adapter-launcher.cjs") && !(h.args ?? []).includes("--rewake")).length, 0),   // LLD 14 §13.3: the rewake Stop handler is counted by I71
    )
    return counts.every((c) => c >= 1) ? Math.max(...counts) : 0
  }

  masp(...args: string[]): { code: number; out: string } {
    if (args[0] === "setup" || args[0] === "doctor") {
      const result = harnessCommand(this.home, this.env, args)
      return { code: result.code, out: result.out + result.err }
    }
    try {
      return { code: 0, out: execFileSync(process.execPath, [CLI, ...args], { env: this.env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true }) }
    } catch (e) {
      const err = e as { status: number; stdout: string }
      return { code: err.status, out: err.stdout }
    }
  }

  adapterFilesPresent(): boolean {
    return existsSync(join(runtime(this.home), "node_modules/@kfhfardin/masp-adapter/dist/adapters/claude-code/hook.js")) && existsSync(join(this.home, ".masp", "claude-code", "meta.json"))
  }

  toolsConfigured(serverUrl: string): boolean {
    const file = join(this.configDir, ".claude.json")
    if (!existsSync(file)) return false
    const all = JSON.parse(readFileSync(file, "utf8")) as { mcpServers?: { masp?: { type: string; env?: { MASP_SERVER?: string } } } }
    return all.mcpServers?.masp?.type === "stdio" && all.mcpServers.masp.env?.MASP_SERVER === serverUrl
  }

  // Claude Code reads hooks per session; "active" means the six entries point at an existing hook file.
  async adapterActive(): Promise<boolean> {
    return this.adapterFilesPresent() && this.ourEntries() === 1
  }

  async close(): Promise<void> {
    for (const child of this.rewakes) if (child.exitCode === null && child.signalCode === null) { const exited = new Promise((r) => child.once("exit", r)); child.kill(); await exited }
    rmSync(this.home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
}

export const claudeCode: AdapterHarness = {
  platform: "claude-code",
  activeHookDelivery: true,
  available: () => existsSync(join(process.cwd(), "packages", "adapter", "dist", "adapters", "claude-code", "hook.js")),
  open: async () => new ClaudeCodeRig(),
}

export function universalClaude(home: string, env: NodeJS.ProcessEnv) {
  const executable = versionExecutable(home, "claude", "2.1.316")
  env.CLAUDE_BIN = executable.bin
  const configFile = join(home, ".claude", "settings.json")
  mkdirSync(dirname(configFile), { recursive: true })
  writeFileSync(configFile, '{"env":{"I36_FOREIGN":"keep me"},"hooks":{}}\n')
  return {
    ...executable, configFile,
    async activate() {
      const project = join(home, "project")
      mkdirSync(project, { recursive: true })
      const config = JSON.parse(readFileSync(configFile, "utf8")) as { hooks: Record<string, { hooks: { command: string; args: string[] }[] }[]> }
      const hook = config.hooks.SessionStart![0]!.hooks[0]!
      const id = randomUUID()
      const result = await runNode(hook.args[0]!, hook.args.slice(1), env, project, JSON.stringify({ hook_event_name: "SessionStart", session_id: id, source: "startup", cwd: project, transcript_path: join(home, "absent.jsonl"), session_title: "I36 universal Claude" }))
      if (result.code) throw new Error("Installed Claude hook failed: " + result.err)
      if (!result.out.includes("MASP")) throw new Error("Installed Claude hook did not provide context")
      return id
    },
    async close() {},
  }
}
