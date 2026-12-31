// The OpenCode harness: drives a real OpenCode service (pinned @opencode/cli) with the plugin loaded by path.
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { parse } from "jsonc-parser"
import { findOpenCode, makeHome, removeHome, startOpenCode, type OpenCodeHome, type RunningOpenCode } from "../helpers/opencode.js"
import type { AdapterHarness, HostSession, Rig, Seed } from "./harness.js"
import { installCredentials, waitFor } from "../helpers/server.js"
import { recordOutcome } from "../helpers/approval-outcome.js"
import { configureHarnessAdapter, harnessCommand, installedCli, runNode, runtime, versionExecutable } from "../helpers/universal.js"
import { mkdirSync } from "node:fs"

const CLI = join(process.cwd(), "packages", "mainspace", "dist", "cli.js")

class OpenCodeRig implements Rig {
  recordOutcome(base: string, agentID: string, id: string, decision: "approve_once" | "deny", collect = false): void {
    recordOutcome(base, agentID, id, decision, "opencode.permission", collect)
  }
  readonly home: string
  readonly projectA: string
  readonly projectB: string
  private oc: RunningOpenCode | undefined
  private readonly env: NodeJS.ProcessEnv

  constructor(private readonly h: OpenCodeHome) {
    this.home = h.home
    this.projectA = h.project
    this.projectB = h.project2
    this.env = { ...process.env, HOME: h.home, USERPROFILE: h.home, XDG_CONFIG_HOME: join(h.home, ".config"), MASP_DATA_DIR: join(h.home, ".masp") }
    this.env.OPENCODE_BIN = versionExecutable(h.home, "opencode", "2.2.0").bin
  }

  private async running(): Promise<RunningOpenCode> {
    if (!this.oc) this.oc = await startOpenCode(this.h)
    return this.oc
  }

  private async restart(): Promise<RunningOpenCode> {
    await this.oc?.stop()
    this.oc = undefined
    return this.running()
  }

  async seed(seeds: Seed[]): Promise<HostSession[]> {
    // Before install the config has no plugin, so these sessions are history, not live registrations.
    if (!existsSync(join(this.h.configDir, "opencode.jsonc"))) this.h.writeEmptyConfig()
    const oc = await this.running()
    const out: HostSession[] = []
    for (const s of seeds) {
      const directory = s.directory ?? this.projectA
      const created = await oc.createSession(s.title, s.parent?.id, directory)
      out.push({ id: created.id, directory })
      await new Promise((r) => setTimeout(r, 20)) // distinct time.created, so "oldest first" is observable
    }
    return out
  }

  async install(serverUrl: string, opts?: { activate?: string[] }): Promise<void> {
    this.serverUrl = serverUrl
    installCredentials(serverUrl, this.home, "opencode")
    configureHarnessAdapter(this.home, serverUrl, "opencode", join(this.h.configDir, "opencode.jsonc"))
    const oc = await this.restart()
    for (const dir of [this.projectA, ...(opts?.activate ?? [])]) await oc.activateLocation(dir)
  }

  async openSession(title: string, directory = this.projectA): Promise<HostSession> {
    const oc = await this.running()
    const s = await oc.createSession(title, undefined, directory)
    return { id: s.id, directory }
  }

  async spawnSubagent(parent: HostSession, title: string): Promise<HostSession> {
    const oc = await this.running()
    const s = await oc.createSession(title, parent.id, parent.directory)
    return { id: s.id, directory: parent.directory }
  }

  // A prompt makes OpenCode assemble a model request (session.* events fire, the context hook runs) even with no
  // provider configured; the plugin reports it as activity. Leaves the title alone, so tests can assert on it.
  async act(s: HostSession): Promise<void> {
    await this.prompt(s, "ping")
  }

  async rename(s: HostSession, title: string): Promise<void> {
    await (await this.running()).renameSession(s.id, title, s.directory)
  }

  // A prompt makes OpenCode assemble a model request, which fires the plugin's context hook (D6 + the work line)
  // even when no provider is configured (spike S5). The assembled system prompt is not exposed over the API.
  async prompt(s: HostSession, text: string): Promise<string | undefined> {
    const oc = await this.running()
    const res = await fetch(`${oc.baseUrl}/api/session/${encodeURIComponent(s.id)}/prompt?location[directory]=${encodeURIComponent(s.directory)}`, {
      method: "POST",
      headers: oc.headers,
      body: JSON.stringify({ text }),
    })
    if (!res.ok) throw new Error(`prompt: ${res.status} ${await res.text()}`)
    await new Promise((r) => setTimeout(r, 1_500))   // the hook runs as the request is built
    return undefined
  }

  async compact(s: HostSession): Promise<string | undefined> {
    const oc = await this.running()
    const url = (p: string) => `${oc.baseUrl}/api/session/${encodeURIComponent(s.id)}${p}?location[directory]=${encodeURIComponent(s.directory)}`
    const res = await fetch(url("/compact"), { method: "POST", headers: oc.headers, body: JSON.stringify({}) })
    if (!res.ok) throw new Error(`compact: ${res.status} ${await res.text()}`)
    await waitFor(async () => {
      const r = await fetch(url("/message") + "&limit=50", { headers: oc.headers })
      const body = (await r.json().catch(() => ({}))) as { data?: { type: string; status?: string }[] }
      return (body.data ?? []).some((m) => m.type === "compaction" && m.status === "completed")
    }, 30_000, "OpenCode compaction to complete")
    await new Promise((r) => setTimeout(r, 1_000))   // the plugin reports session.compaction.ended
    return undefined
  }

  // I43 holds a real model request open so receipt is exercised while the recipient is busy.
  async holdTurn(s: HostSession): Promise<() => void> {
    const oc = await this.running(), text = "I43 held model request " + s.id
    const release = oc.holdModel(text)
    try {
      await this.prompt(s, text)
      await waitFor(async () => oc.modelRequests().some(body => body.includes(text)), 15000, "busy recipient model request")
      return release
    } catch (error) { release(); throw error }
  }

  // The latest synthetic message the plugin put on the session (D8), through the service API.
  async lastModelInput(s: HostSession): Promise<string | undefined> {
    return (await this.modelInputs(s))[0]
  }

  async modelInputs(s: HostSession): Promise<string[]> {
    const oc = await this.running()
    const res = await fetch(`${oc.baseUrl}/api/session/${encodeURIComponent(s.id)}/message?location[directory]=${encodeURIComponent(s.directory)}&limit=20`, { headers: oc.headers })
    if (!res.ok) return []
    const body = (await res.json()) as { data?: { type: string; payload?: { text?: string }; text?: string; content?: { type: string; text?: string }[] }[] }
    const synthetic = (body.data ?? []).filter((m) => m.type === "synthetic")
    const text = (m: (typeof synthetic)[number]) => m.payload?.text ?? m.text ?? m.content?.find((c) => c.type === "text")?.text
    return synthetic.map(text).filter((t): t is string => t !== undefined)
  }

  async respond(s: HostSession, u: { input: number; cacheRead: number; output: number }): Promise<void> {
    const oc = await this.running(), before = oc.modelRequests().length
    oc.setUsage({ prompt_tokens: u.input + u.cacheRead, completion_tokens: u.output, cached_tokens: u.cacheRead })
    try {
      await this.prompt(s, "usage fixture")
      await waitFor(async () => oc.modelRequests().length > before, 15000, "OpenCode model request with usage")
      await new Promise((r) => setTimeout(r, 1_000))   // the step ends and the session goes idle
    } finally { oc.setUsage(undefined) }
  }

  async sweepUsage(): Promise<void> { /* the plugin reports from OpenCode's own events */ }

  contextMark(): unknown { return undefined }

  async modelRequestCount(agentID: string): Promise<number | undefined> {
    return (await this.running()).modelRequests().filter(text => text.includes(agentID)).length
  }

  async finishTurn(): Promise<undefined> {
    return undefined
  }

  async modelContext(_s: HostSession, agentID: string): Promise<string | undefined> {
    return [...(await this.running()).modelRequests()].reverse().find(text => text.includes(agentID))
  }

  // The real in-process tool handler, bound to the session, through the plugin's RPC.
  async callTool(s: HostSession, name: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const oc = await this.running()
    const res = await fetch(`${oc.baseUrl}/api/rpc/masp/tool?location[directory]=${encodeURIComponent(s.directory)}`, {
      method: "POST",
      headers: oc.headers,
      body: JSON.stringify({ input: { sessionID: s.id, name, input } }),
    })
    const body = (await res.json().catch(() => ({}))) as { data?: { output?: Record<string, unknown> } & Record<string, unknown>; output?: Record<string, unknown> }
    if (!res.ok) throw new Error(`rpc masp.tool: ${res.status} ${JSON.stringify(body).slice(0, 200)}`)
    return (body.data?.output ?? body.output ?? body.data ?? body) as Record<string, unknown>
  }

  async allowAllTools(s: HostSession): Promise<void> {
    const oc = await this.running()
    const res = await fetch(`${oc.baseUrl}/api/session/${s.id}`, { method: "PATCH", headers: oc.headers, body: JSON.stringify({ permissions: [{ action: "*", resource: "*", effect: "allow" }] }) })
    if (!res.ok) throw new Error(`session permission rules: ${res.status} ${await res.text()}`)
  }

  async consentPrompts(s: HostSession): Promise<{ id: string; text: string }[]> {
    const oc = await this.running()
    const res = await fetch(`${oc.baseUrl}/api/session/${s.id}/permission`, { headers: oc.headers })
    if (!res.ok) throw new Error(`permission list: ${res.status} ${await res.text()}`)
    const body = await res.json() as { data: { id: string; action: string; resources: string[]; metadata?: unknown }[] }
    return body.data.filter(p => p.action === "masp.consent").map(p => ({ id: p.id, text: JSON.stringify(p) }))
  }

  async replyConsent(s: HostSession, id: string, decision: "approve" | "deny"): Promise<void> {
    const oc = await this.running()
    const res = await fetch(`${oc.baseUrl}/api/session/${s.id}/permission/${id}/reply`, { method: "POST", headers: oc.headers, body: JSON.stringify({ decision: decision === "approve" ? "once" : "reject" }) })
    if (!res.ok) throw new Error(`permission reply: ${res.status} ${await res.text()}`)
  }

  seedForeignConfig(): void {
    writeFileSync(join(this.h.configDir, "opencode.jsonc"), `{
  "$schema": "https://opencode.ai/config.json",
  // keep me
  "mcp": { "servers": { "other": { "type": "remote", "url": "http://127.0.0.1:1/mcp", }, }, },
}
`)
  }

  configText(): string {
    return readFileSync(join(this.h.configDir, "opencode.jsonc"), "utf8")
  }

  ourEntries(): number {
    const cfg = parse(this.configText(), [], { allowTrailingComma: true }) as { plugins?: (string | { package: string })[] }
    return (cfg.plugins ?? []).filter((p) => (typeof p === "string" ? p : p.package).replace(/\\/g, "/").endsWith("/dist/adapters/opencode")).length
  }

  masp(...args: string[]): { code: number; out: string } {
    if (args[0] === "setup" || args[0] === "doctor") {
      const result = harnessCommand(this.home, this.env, args)
      return { code: result.code, out: result.out + result.err }
    }
    try {
      return { code: 0, out: execFileSync(process.execPath, [CLI, ...args], { env: this.env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) }
    } catch (e) {
      const err = e as { status: number; stdout: string }
      return { code: err.status, out: err.stdout }
    }
  }

  adapterFilesPresent(): boolean {
    return existsSync(join(runtime(this.home), "node_modules/@kfhfardin/masp-adapter/dist/adapters/opencode/index.js"))
  }

  toolsConfigured(): boolean {
    return this.adapterFilesPresent()   // the tools live inside the plugin
  }

  async adapterActive(): Promise<boolean> {
    const oc = await this.restart()
    await oc.activateLocation(this.projectA)
    const masp = (await oc.pluginState(this.projectA)).data.find((p) => p.id === "masp") as
      | { source: { type: string; path: string }; state: { status: string } }
      | undefined
    return (
      masp?.source.type === "local" &&
      masp.source.path.replace(/\\/g, "/").toLowerCase().startsWith(join(runtime(this.home), "node_modules/@kfhfardin/masp-adapter/dist/adapters/opencode").replace(/\\/g, "/").toLowerCase()) &&
      masp.state.status === "active"
    )
  }

  async close(): Promise<void> {
    await this.oc?.stop()
    removeHome(this.h)
  }

  // The worker starts `opencode run` with a private server of its own, so this rig's running OpenCode is not involved; both
  // reach the same loopback model through the same configuration.
  async watchFolders(serverUrl: string, seconds: number, more: Record<string, string> = {}): Promise<{ code: number; out: string }> { const r = await runNode(installedCli(this.home), ["folders", "--for", String(seconds), "--server", serverUrl], { ...this.env, ...more }, this.home); return { code: r.code, out: r.out + r.err } }
  async portRound(serverUrl: string, more: Record<string, string> = {}): Promise<{ code: number; out: string }> {
    const env = { ...this.env, ...more, XDG_DATA_HOME: join(this.home, ".local", "share"), XDG_CACHE_HOME: join(this.home, ".cache"), XDG_STATE_HOME: join(this.home, ".local", "state"), MASP_PORT_OPENCODE_BIN: findOpenCode() }
    const r = await runNode(installedCli(this.home), ["port", "--server", serverUrl], env, this.home)
    return { code: r.code, out: r.out + r.err }
  }
  private readonly closedRuns: { kind: "port" | "resume"; prompt: string; calls: { tool: string; args: Record<string, unknown> }[]; one_step?: boolean }[] = []
  portRuns(): { kind: "port" | "resume"; prompt: string; calls: { tool: string; args: Record<string, unknown> }[]; one_step?: boolean }[] { return [...this.closedRuns, ...(this.oc?.portRuns() ?? [])] }
  // OpenCode reports no end of a session to a plugin; the host's own end is the session going idle for good. The adapter's
  // activity report says so, as its hooks would on a host that has the event.
  async endSession(s: HostSession): Promise<void> {
    const agents = (await (await fetch(`${this.serverUrl}/v1/agents?limit=200`, { headers: this.adapterHeaders() })).json() as { agents: { agent_id: string; host_session_id: string }[] }).agents
    const agent = agents.find((a) => a.host_session_id === s.id)
    // Closed means no OpenCode has the session: this rig's server is stopped (it comes back when the rig next needs it, for
    // its other sessions). When it comes back its plugin reports the sessions it finds as seen; the end is therefore reported
    // with a time two minutes ahead, so those reports, which carry the present time, do not make the session look open again.
    await this.oc?.stop()
    this.closedRuns.push(...(this.oc?.portRuns() ?? []))
    this.oc = undefined
    if (agent) await fetch(`${this.serverUrl}/v1/agents/${agent.agent_id}/activity`, { method: "POST", headers: { ...this.adapterHeaders(), "x-masp-agent": agent.agent_id }, body: JSON.stringify({ at: Date.now() + 120_000, ended: true }) })
  }
  // One real tool call in a real turn: the loopback model asks for it, OpenCode runs it, and the plugin sees its events.
  async toolStep(s: HostSession, kind: "read" | "edit" | "command", target: string): Promise<void> {
    const oc = await this.running()
    const marker = `step fixture ${Date.now()}`
    // On OpenCode 2.2 the model makes every tool call through Code Mode's one `execute` tool: the step is that call, and its
    // target is the start of its code.
    await this.allowAllTools(s)
    void kind
    oc.script([marker], [{ tools: [{ name: "execute", args: { code: `// ${target}
return await tools.masp.masp_whoami({});` } }] }, "Took the step."], true)
    const before = oc.modelRequests().length
    await this.prompt(s, marker)
    await waitFor(async () => oc.modelRequests().slice(before).filter((b) => b.includes(marker)).length >= 2, 30000, "OpenCode turn with a step")
  }
  // One real tool call in a real turn: the loopback model asks for `shell`, `write` or `read`, the host asks its permission
  // step (where MASP's check runs) and the turn's next model request shows what happened: the tool's result, or the
  // host's refusal, and whatever MASP steered into the turn.
  async toolAttempt(s: HostSession, kind: "read" | "edit" | "command", target: string, content?: string): Promise<{ held: boolean; given: string }> {
    const oc = await this.running()
    await this.allowAllTools(s)
    const marker = `attempt fixture ${Date.now()}${Math.random().toString(36).slice(2, 6)}`
    const call = kind === "command" ? { name: "shell", args: { command: target } } : kind === "edit" ? { name: "write", args: { path: target, content: content ?? "" } } : { name: "read", args: { path: target } }
    oc.script([marker], [{ tools: [call] }, "Took the step."], true)
    const before = oc.modelRequests().length
    await this.prompt(s, marker)
    await waitFor(async () => oc.modelRequests().slice(before).filter((b) => b.includes(marker)).length >= 2, 30000, "OpenCode turn with a tool attempt")
    await new Promise((r) => setTimeout(r, 500))
    // The turn's own second request, right after the tool call: a later turn of the session repeats this one's history.
    const body = JSON.parse(oc.modelRequests().slice(before).filter((b) => b.includes(marker))[1]!) as { messages: { role: string; content: unknown }[] }
    const at = body.messages.findLastIndex((m) => m.role === "user" && JSON.stringify(m.content).includes(marker))
    const text = (m: { content: unknown }) => typeof m.content === "string" ? m.content : Array.isArray(m.content) ? (m.content as { text?: unknown }[]).map((p) => typeof p.text === "string" ? p.text : "").join("\n") : ""
    const after = body.messages.slice(at + 1)
    // What MASP steered in: each message from its first MASP line on (an injected section is several lines).
    const mine = (l: string) => /^\[MASP (rule|skill)\]/.test(l) || /^\[MASP\] (More rules apply|Before you finish|Also verify|Your change to|rules\/|At the start of a new task)/.test(l)
    // On this host the step starts with a prompt of the harness's own; what MASP added to that prompt is part of the step.
    const prompted = text(body.messages[at]!).split("\n").filter(mine).join("\n")
    const given = [prompted, ...after.filter((m) => m.role !== "tool").map((m) => { const lines = text(m).split("\n"); const from = lines.findIndex(mine); return from < 0 ? "" : lines.slice(from).join("\n").trim() })].filter(Boolean)
    const held = after.some((m) => m.role === "tool" && text(m).includes("permission.rejected"))
    // The plugin catalogues a write a moment after the host made it: the next step is taken once that is done.
    if (kind === "edit" && !held) await new Promise((r) => setTimeout(r, 3_000))
    return { held, given: given.join("\n") }
  }
  // A real turn with its model request held open; the plugin steers what arrives into it, and the turn's next model
  // request holds what was steered.
  async midTurn(s: HostSession, ask: () => Promise<unknown>): Promise<string> {
    const oc = await this.running()
    // A hand-in stays in the session's history, so every later request of the session repeats it: only a request that
    // holds more of them than any before is a new one.
    const HEAD = "work order, arrived while you work]"
    const count = (body: string) => body.split(HEAD).length - 1
    const had = Math.max(0, ...oc.modelRequests().map(count))
    const release = await this.holdTurn(s)
    try { await ask(); await new Promise((r) => setTimeout(r, 6_000)) } finally { release() }
    const handed = () => oc.modelRequests().find((body) => count(body) > had)
    try { await waitFor(async () => handed() !== undefined, 25_000, "a hand-in in the running turn") } catch { return "" }
    // The request body is JSON: the text inside it has its quotes and line ends escaped.
    return handed()!.replaceAll('\\"', '"').replaceAll(String.fromCharCode(92) + "n", String.fromCharCode(10))
  }
  private serverUrl = ""
  private adapterHeaders(): Record<string, string> {
    const auth = JSON.parse(readFileSync(join(this.home, ".masp", "opencode", "auth.json"), "utf8")) as { token: string }
    return { "content-type": "application/json", authorization: `Bearer ${auth.token}` }
  }

  async pauseDelivery(): Promise<void> {
    await this.oc?.stop()
    this.oc = undefined
  }
}

export const openOpenCode = async () => new OpenCodeRig(makeHome())

export const opencode: AdapterHarness = {
  platform: "opencode",
  available: () => Boolean(findOpenCode()),
  open: openOpenCode,
}

// I36 uses the real host against the universal install without changing legacy harness scopes.
export function universalOpenCode(home: string, env: NodeJS.ProcessEnv) {
  const executable = versionExecutable(home, "opencode", "2.2.0")
  env.OPENCODE_BIN = executable.bin
  const configDir = join(home, ".config", "opencode")
  mkdirSync(configDir, { recursive: true })
  const configFile = join(configDir, "opencode.jsonc")
  writeFileSync(configFile, '{\n// keep me\n"plugins":[]\n}\n')
  let running: RunningOpenCode | undefined
  return {
    ...executable, configFile,
    async activate() {
      const project = join(home, "project"), project2 = join(home, "project2")
      mkdirSync(project, { recursive: true }); mkdirSync(project2, { recursive: true })
      running = await startOpenCode({ home, project, project2, configDir, writeEmptyConfig() {}, writePluginConfig() {} }, env)
      await running.activateLocation(project)
      const session = await running.createSession("I36 universal OpenCode", undefined, project)
      return session.id
    },
    async close() { if (running) { await running.stop(); running = undefined } },
  }
}
