import { spawn } from "node:child_process"
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import {
  PORT_AGENT_ENV, PORT_ANSWER_ENV, PORT_ANSWER_INSTRUCTIONS, PORT_INSTRUCTIONS, PORT_SESSION_TITLE, PORT_KEY_ENV, PORT_KEY_FILE_ENV, PORT_SESSION_ENV, adapterHeaders, home, portAct, portJobResult, portJobs, portWakeResult, portWakes, renderBrief,
} from "@masp/adapter-core"
import { Platform, TRAIL_SUMMARY_CHARS, oneStepFits, parsePortAnswer, parsePortResult, planPortAnswer, settlePortAnswer, type PortAct, type PortJobClaim, type PortJobOutcome, type PortWakeClaim, type PortWakeOutcome } from "@masp/shared"
import { command, findExecutable } from "../install/process.js"
import { openCodeBinary } from "../hosts/opencode.js"

// LLD 16 §7.2, §7.6: the worker's part of the Port. It asks MainSpace for the jobs of each host it has a credential for,
// starts one small session of that host for each (the host's own command line, with the user's own login), and reports what
// the session returned. For a closed thread it resumes the thread's own session with the work order, as a user would.
// The thread's session and its hooks have no part in starting a Port, so a Port does not depend on its thread running.

export interface Ran { code: number | null; stdout: string; stderr: string; timedOut: boolean }
export interface Run { output: string; input_tokens: number; output_tokens: number; error?: string; detail?: string }
export interface Host {
  // One Port session: the fixed instructions, then the brief with its questions. Returns the session's final text.
  port(claim: PortJobClaim, prompt: string, ctx: Ctx): Promise<Run>
  // LLD 16 §19: the same brief answered in one step by a session with no tools, which returns one object (PortAnswer).
  answer?(claim: PortJobClaim, prompt: string, ctx: Ctx): Promise<Run>
  // The thread's own closed session, resumed with `text` as the prompt.
  resume(wake: PortWakeClaim, ctx: Ctx): Promise<Run>
  // The thread's open, idle session, given `text` through the host so that it starts a turn by itself. Hosts whose own
  // adapter starts the turn (OpenCode's plugin) have none.
  live?(wake: PortWakeClaim, ctx: Ctx): Promise<Run>
}
export interface Ctx { data: string; server: string; env: NodeJS.ProcessEnv; scratch: string }

// The host and everything it started: on Windows a `.cmd` shim's `cmd.exe` is only the top of it.
function killTree(child: ReturnType<typeof spawn>): void {
  if (!child.pid) return
  if (process.platform === "win32") {
    try { spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).on("error", () => child.kill()) } catch { child.kill() }
    return
  }
  child.kill("SIGTERM")
  setTimeout(() => { try { child.kill("SIGKILL") } catch { /* gone */ } }, 5_000).unref()
}

export function exec(file: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; input?: string; timeoutMs: number }): Promise<Ran> {
  return new Promise((resolve) => {
    let cmd: ReturnType<typeof command>
    try { cmd = command(file, args) } catch { resolve({ code: null, stdout: "", stderr: "unsafe argument", timedOut: false }); return }
    const child = spawn(cmd.file, cmd.args, { cwd: opts.cwd, env: opts.env, windowsHide: true, windowsVerbatimArguments: cmd.verbatim ?? false, stdio: ["pipe", "pipe", "pipe"] })
    let stdout = "", stderr = "", timedOut = false, settled = false
    const settle = (code: number | null) => { if (settled) return; settled = true; clearTimeout(timer); clearTimeout(hard); resolve({ code, stdout, stderr, timedOut }) }
    const timer = setTimeout(() => { timedOut = true; killTree(child) }, opts.timeoutMs)
    // A process left holding the pipes (a host's own child on Windows) does not keep the job open past this.
    const hard = setTimeout(() => settle(null), opts.timeoutMs + 15_000)
    child.stdout.on("data", (d) => { if (stdout.length < 4_000_000) stdout += String(d) })
    child.stderr.on("data", (d) => { if (stderr.length < 200_000) stderr += String(d) })
    child.on("error", () => settle(null))
    child.on("close", (code) => settle(code))
    child.stdin.on("error", () => undefined)
    child.stdin.end(opts.input ?? "")
  })
}

// A thread whose directory is gone gets an empty private one, never the shared temporary directory, where another user
// could have left settings or a plugin that the host would load.
function cwdOf(directory: string, scratch: string): string {
  if (existsSync(directory)) return directory
  const empty = join(scratch, "nowhere")
  mkdirSync(empty, { recursive: true, mode: 0o700 })
  return empty
}
// A one-step Port reads no file: it runs in the empty directory, so nothing of a project is loaded into it.
const nowhere = (scratch: string) => cwdOf("", scratch)
// A one-step answer is one model request. Past this it is given up and a session with tools takes the job.
const ANSWER_MS = 45_000
// Paths a Port never reads, wherever the thread's directory is: MASP's own keys and data, and the usual places of logins.
function secretPaths(env: NodeJS.ProcessEnv, data: string, extra: string[] = []): string[] {
  const h = home(env)
  return [data, ...extra, ...[".ssh", ".aws", ".azure", ".gnupg", ".kube", ".docker", ".claude", ".config", ".local/share/opencode", ".netrc", ".npmrc", ".pypirc", ".git-credentials"].map((p) => join(h, p))]
}
const slash = (p: string) => p.replace(/\\/g, "/")
const portEnv = (ctx: Ctx, claim: { agent_id: string }, key?: string): NodeJS.ProcessEnv => ({ ...ctx.env, [PORT_SESSION_ENV]: "1", [PORT_AGENT_ENV]: claim.agent_id, MASP_SERVER: ctx.server, MASP_DATA_DIR: ctx.data, ...(key ? { [PORT_KEY_ENV]: key } : {}) })
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0)
const fail = (ran: Ran, what: string): string => (ran.timedOut ? "port_timeout" : ran.code === null ? `${what}_not_started` : `${what}_exit_${ran.code}`)
// Why a session did not end well: the host's own error output only. Its standard output can hold what a room said.
const detail = (ran: Ran) => (ran.code === 0 && !ran.timedOut ? {} : { detail: ran.stderr.slice(-800) })

// ---- Claude Code: `claude -p`, the user's login, no user hooks, read-only tools and the MASP tools ----
const claudeBin = (env: NodeJS.ProcessEnv) => findExecutable("claude", env.MASP_PORT_CLAUDE_BIN ?? env.CLAUDE_BIN) ?? findExecutable("claude", join(home(env), ".local", "bin", process.platform === "win32" ? "claude.exe" : "claude"))
function claudeRun(ran: Ran): Run {
  // `--output-format json` prints one object: the final text in `result`, the tokens in `usage`.
  let body: { result?: unknown; usage?: Record<string, unknown>; is_error?: unknown } | undefined
  try { body = JSON.parse(ran.stdout.slice(ran.stdout.indexOf("{"))) as typeof body } catch { body = undefined }
  const usage = body?.usage ?? {}
  return {
    output: typeof body?.result === "string" ? body.result : ran.stdout,
    input_tokens: num(usage.input_tokens) + num(usage.cache_creation_input_tokens) + num(usage.cache_read_input_tokens), output_tokens: num(usage.output_tokens),
    ...(ran.code === 0 && !ran.timedOut ? {} : { error: fail(ran, "claude") }), ...detail(ran),
  }
}
// A running Claude Code session registers a message channel in its own session list (`sessions/<pid>.json`). The address
// of the channel is unique to the session, where a session's name is not.
export function claudeChannel(env: NodeJS.ProcessEnv, sessionID: string): string | undefined {
  const dir = join(env.CLAUDE_CONFIG_DIR ?? join(home(env), ".claude"), "sessions")
  let names: string[]
  try { names = readdirSync(dir) } catch { return undefined }
  for (const name of names) {
    if (!name.endsWith(".json")) continue
    try {
      const s = JSON.parse(readFileSync(join(dir, name), "utf8")) as { pid?: unknown; sessionId?: unknown; messagingSocketPath?: unknown }
      if (s.sessionId !== sessionID || typeof s.messagingSocketPath !== "string" || typeof s.pid !== "number") continue
      try { process.kill(s.pid, 0) } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EPERM") continue }
      return `uds:${s.messagingSocketPath}`
    } catch { /* not a session record */ }
  }
  return undefined
}
// Whether the sender session delivered the order, from its `stream-json` output: exactly one SendMessage call, to `to`,
// with `text` unchanged, whose result is not an error. Anything else (another recipient, an edited text, a second
// call, no call) is not delivered, whatever the session wrote. Pure.
export function claudeSent(stdout: string, to: string, text: string): { sent: boolean; input_tokens: number; output_tokens: number } {
  let input = 0, output = 0
  const calls: { id: string; to: unknown; message: unknown }[] = []
  const failed = new Set<string>(), answered = new Set<string>()
  for (const line of stdout.split("\n")) {
    if (!line.trim().startsWith("{")) continue
    try {
      const e = JSON.parse(line) as { type?: string; usage?: Record<string, unknown>; message?: { content?: unknown } }
      if (e.type === "result" && e.usage) { input = num(e.usage.input_tokens) + num(e.usage.cache_creation_input_tokens) + num(e.usage.cache_read_input_tokens); output = num(e.usage.output_tokens) }
      if (!Array.isArray(e.message?.content)) continue
      for (const part of e.message.content as { type?: string; id?: string; name?: string; input?: { to?: unknown; message?: unknown }; tool_use_id?: string; is_error?: unknown }[]) {
        if (e.type === "assistant" && part.type === "tool_use") calls.push({ id: part.id ?? "", to: part.name === "SendMessage" ? part.input?.to : undefined, message: part.input?.message })
        if (e.type === "user" && part.type === "tool_result" && part.tool_use_id) { answered.add(part.tool_use_id); if (part.is_error === true) failed.add(part.tool_use_id) }
      }
    } catch { /* not an event line */ }
  }
  const call = calls.length === 1 ? calls[0]! : undefined
  const sent = call !== undefined && call.to === to && typeof call.message === "string" && call.message.trim() === text.trim() && answered.has(call.id) && !failed.has(call.id)
  return { sent, input_tokens: input, output_tokens: output }
}
const CLAUDE_SENDER = "You deliver one message. Call SendMessage once, to the given recipient, with the given text exactly as written. Then stop. Write nothing else."
const claude: Host = {
  // Claude Code has no command that sends into a session; its SendMessage tool does. So one small session with that tool
  // alone, and none of the default prompt, carries the order to the thread's channel. The thread starts a turn by itself.
  async live(wake, ctx) {
    const bin = claudeBin(ctx.env)
    if (!bin) return { output: "", input_tokens: 0, output_tokens: 0, error: "claude_not_found" }
    const to = claudeChannel(ctx.env, wake.host_session_id)
    if (!to) return { output: "", input_tokens: 0, output_tokens: 0, error: "session_not_open" }
    const args = ["-p", "--output-format", "stream-json", "--verbose", "--model", ctx.env.MASP_PORT_CLAUDE_MODEL ?? "haiku", "--setting-sources", "project", "--strict-mcp-config",
      "--tools", "SendMessage", "--allowedTools", "SendMessage", "--disable-slash-commands", "--no-session-persistence", "--system-prompt", CLAUDE_SENDER]
    const ran = await exec(bin, args, { cwd: cwdOf(wake.directory, ctx.scratch), env: portEnv(ctx, wake), input: `Recipient: ${to}\nText:\n${wake.text}`, timeoutMs: 120_000 })
    const got = claudeSent(ran.stdout, to, wake.text)
    return { output: "", input_tokens: got.input_tokens, output_tokens: got.output_tokens, ...(got.sent ? {} : { error: ran.code === 0 && !ran.timedOut ? "live_not_delivered" : fail(ran, "claude"), detail: ran.stderr.slice(-800) }) }
  },
  async port(claim, prompt, ctx) {
    const bin = claudeBin(ctx.env)
    if (!bin) return { output: "", input_tokens: 0, output_tokens: 0, error: "claude_not_found" }
    const mcp = join(ctx.scratch, `${claim.job_id}.mcp.json`), system = join(ctx.scratch, `${claim.job_id}.system.txt`)
    writeFileSync(mcp, JSON.stringify({ mcpServers: { masp: { type: "http", url: `${ctx.server}/mcp`, headers: { Authorization: `Bearer ${claim.port_key}` } } } }), { mode: 0o600 })
    writeFileSync(system, PORT_INSTRUCTIONS, { mode: 0o600 })
    try {
      // Read, Grep and Glob are allowed inside the thread's directory only; anything else is refused, not asked about.
      const cwd = cwdOf(claim.directory, ctx.scratch), within = `//${slash(cwd).replace(/^\/+/, "")}/**`
      const args = ["-p", "--output-format", "json", "--model", ctx.env.MASP_PORT_CLAUDE_MODEL ?? "haiku", "--setting-sources", "project", "--strict-mcp-config", "--mcp-config", mcp,
        "--tools", "Read,Grep,Glob", "--allowedTools", "mcp__masp", `Read(${within})`, `Grep(${within})`, `Glob(${within})`, "--disallowedTools", "Read(**/.env)", "Read(**/.env.*)",
        "--disable-slash-commands", "--no-session-persistence", "--system-prompt-file", system]
      return claudeRun(await exec(bin, args, { cwd, env: portEnv(ctx, claim), input: prompt, timeoutMs: (claim.limits.seconds + 20) * 1000 }))
    } finally { rmSync(mcp, { force: true }); rmSync(system, { force: true }) }
  },
  async answer(claim, prompt, ctx) {
    const bin = claudeBin(ctx.env)
    if (!bin) return { output: "", input_tokens: 0, output_tokens: 0, error: "claude_not_found" }
    const system = join(ctx.scratch, `${claim.job_id}.answer.txt`)
    writeFileSync(system, PORT_ANSWER_INSTRUCTIONS, { mode: 0o600 })
    try {
      // No tool at all (`--tools ""`) and no MCP server: the session can only read the brief and reply.
      const args = ["-p", "--output-format", "json", "--model", ctx.env.MASP_PORT_CLAUDE_MODEL ?? "haiku", "--setting-sources", "project", "--strict-mcp-config", "--tools", "",
        "--disable-slash-commands", "--no-session-persistence", "--system-prompt-file", system]
      return claudeRun(await exec(bin, args, { cwd: nowhere(ctx.scratch), env: portEnv(ctx, claim), input: prompt, timeoutMs: ANSWER_MS }))
    } finally { rmSync(system, { force: true }) }
  },
  async resume(wake, ctx) {
    const bin = claudeBin(ctx.env)
    if (!bin) return { output: "", input_tokens: 0, output_tokens: 0, error: "claude_not_found" }
    return claudeRun(await exec(bin, ["-p", "--resume", wake.host_session_id, "--output-format", "json"], { cwd: cwdOf(wake.directory, ctx.scratch), env: { ...ctx.env }, input: wake.text, timeoutMs: 30 * 60_000 }))
  },
}

// ---- Codex: `codex exec`, read-only sandbox, the MASP relay bound to the Port's key ----
interface CodexStore { id: string; home: string; sqlite: string; binary: string }
function codexStore(data: string, id?: string): CodexStore | undefined {
  const dir = join(data, "codex", "stores")
  let names: string[]
  try { names = readdirSync(dir) } catch { return undefined }
  for (const name of names) {
    try {
      const store = JSON.parse(readFileSync(join(dir, name), "utf8")) as CodexStore
      if (store.home && (!id || store.id === id)) return store
    } catch { /* not a store record */ }
  }
  return undefined
}
function codexRun(ran: Ran, last: string): Run {
  let input = 0, output = 0
  for (const line of ran.stdout.split("\n")) {
    if (!line.includes("input_tokens")) continue
    try {
      const usage = (JSON.parse(line) as { usage?: Record<string, unknown> }).usage
      if (usage) { input += num(usage.input_tokens); output += num(usage.output_tokens) }
    } catch { /* not an event line */ }
  }
  let text = ""
  try { text = readFileSync(last, "utf8") } catch { text = ran.stdout }
  return { output: text, input_tokens: input, output_tokens: output, ...(ran.code === 0 && !ran.timedOut ? {} : { error: fail(ran, "codex") }), ...detail(ran) }
}
const toml = (path: string) => JSON.stringify(path.replace(/\\/g, "/"))
// The user's own MCP servers and plugins are turned off for a Port: it has the `masp` server and its read-only shell only.
// Codex splits a `-c` key on its dots and keeps quotes as part of a name, so a server is named bare: `mcp_servers."x"`
// would add a second server literally named `"x"`, with no command, and Codex would refuse its whole configuration
// (observed on 0.177.1, 2026-12-17). A name that is not bare cannot be addressed this way and is left as it is. Pure.
export function codexOthersOff(text: string): string[] {
  const off: string[] = []
  for (const m of text.matchAll(/^\[mcp_servers\.(?:"([^"]+)"|([A-Za-z0-9_-]+))\]\s*$/gm)) { const name = m[1] ?? m[2]!; if (name !== "masp" && /^[A-Za-z0-9_-]+$/.test(name)) off.push("-c", `mcp_servers.${name}.enabled=false`) }
  for (const m of text.matchAll(/^\[plugins\."([^"]+)"\]\s*$/gm)) off.push("-c", `plugins.${JSON.stringify(m[1]!)}.enabled=false`)
  return off
}
// A permissions profile for the Port's shell (Codex's own sandbox): it reads, never writes, never reaches the network, and
// never reads MASP's data, the usual login folders or a `.env` file. Windows' sandbox needs read access at the root, so the
// rule there is "everything but these" rather than "only the thread's directory".
function codexPortProfile(paths: string[]): string[] {
  const deny = paths.map((p) => `${toml(p)}="deny"`).join(", ")
  return ["-c", `default_permissions="masp_port"`, "-c", `permissions.masp_port={filesystem={":root"="read", ${deny}, ":workspace_roots"={"."="read", "**/.env"="deny", "**/.env.*"="deny"}}, network={enabled=false}}`]
}
// One engine of the same Codex store, spoken to over its standard streams (`codex app-server`), for the calls a wake needs.
async function codexEngine<T>(bin: string, env: NodeJS.ProcessEnv, cwd: string, work: (call: (method: string, params: unknown) => Promise<unknown>) => Promise<T>): Promise<T> {
  const cmd = command(bin, ["app-server"])
  const child = spawn(cmd.file, cmd.args, { cwd, env, windowsHide: true, windowsVerbatimArguments: cmd.verbatim ?? false, stdio: ["pipe", "pipe", "ignore"] })
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  let buf = "", id = 0
  const stop = (why: string) => { for (const p of pending.values()) p.reject(new Error(why)); pending.clear() }
  child.on("error", () => stop("codex_not_started"))
  child.on("close", () => stop("codex_engine_closed"))
  child.stdin.on("error", () => undefined)
  child.stdout.on("data", (d) => {
    buf += String(d)
    for (let at = buf.indexOf("\n"); at >= 0; at = buf.indexOf("\n")) {
      const line = buf.slice(0, at); buf = buf.slice(at + 1)
      try {
        const m = JSON.parse(line) as { id?: number; method?: string; result?: unknown; error?: { message?: string } }
        const p = m.id === undefined || m.method !== undefined ? undefined : pending.get(m.id)
        if (!p) continue
        pending.delete(m.id!)
        if (m.error) p.reject(new Error(m.error.message ?? "codex_error")); else p.resolve(m.result)
      } catch { /* not a message */ }
    }
  })
  const call = (method: string, params: unknown) => new Promise<unknown>((resolve, reject) => {
    const n = ++id
    const timer = setTimeout(() => { pending.delete(n); reject(new Error("codex_engine_timeout")) }, 30_000)
    pending.set(n, { resolve: (v) => { clearTimeout(timer); resolve(v) }, reject: (e) => { clearTimeout(timer); reject(e) } })
    child.stdin.write(JSON.stringify({ id: n, method, params }) + "\n")
  })
  try {
    await call("initialize", { clientInfo: { name: "masp_port", version: "0.1.0" }, capabilities: { experimentalApi: true } })
    child.stdin.write('{"method":"initialized","params":{}}\n')
    return await work(call)
  } finally { child.kill() }
}
// How long the engine that holds a thread is given to take a queued order before it is withdrawn.
const CODEX_QUEUE_WAIT_MS = 20_000
const codex: Host = {
  // Codex keeps a queue of submissions for each thread, shared by every engine of the store. The order is put there; the
  // engine that has the thread open (the desktop app, a terminal session) starts the turn itself: one writer, its own cache.
  // When no engine takes it the order is withdrawn, so nothing is left to run unattended later.
  async live(wake, ctx) {
    const [, storeID, thread] = /^cx:([^:]+):(.+)$/.exec(wake.host_session_id) ?? []
    const store = codexStore(ctx.data, storeID)
    const bin = ctx.env.MASP_PORT_CODEX_BIN ?? ctx.env.CODEX_BIN ?? store?.binary
    if (!bin || !store || !thread) return { output: "", input_tokens: 0, output_tokens: 0, error: "codex_not_found" }
    const none = { output: "", input_tokens: 0, output_tokens: 0 }
    const env = { ...ctx.env, CODEX_HOME: store.home, CODEX_SQLITE_HOME: store.sqlite }, cwd = cwdOf(wake.directory, ctx.scratch)
    let queuedID: string | undefined
    try {
      return await codexEngine(bin, env, cwd, async (call) => {
        const added = await call("thread/queue/add", { threadId: thread, clientUserMessageId: wake.wake_id, input: [{ type: "text", text: wake.text, text_elements: [] }] }) as { queuedSubmission: { id: string } }
        queuedID = added.queuedSubmission.id
        const queued = async () => ((await call("thread/queue/list", { threadId: thread })) as { data: { id: string }[] }).data.some(q => q.id === queuedID)
        for (const end = Date.now() + CODEX_QUEUE_WAIT_MS; Date.now() < end;) {
          await new Promise(r => setTimeout(r, 500))
          if (!await queued()) return none
        }
        const gone = await call("thread/queue/delete", { threadId: thread, queuedSubmissionId: queuedID }) as { deleted: boolean }
        queuedID = undefined
        // Taken in the last moment: the delete found nothing.
        return gone.deleted ? { ...none, error: "live_not_taken" } : none
      })
    } catch (e) {
      // Whatever failed, an order left in the queue would run later with nobody expecting it: it is withdrawn first, and the
      // wake counts as failed only when it is gone.
      if (queuedID) {
        const id = queuedID
        try {
          const gone = await codexEngine(bin, env, cwd, async (call) => await call("thread/queue/delete", { threadId: thread, queuedSubmissionId: id }) as { deleted: boolean })
          if (!gone.deleted) return none
        } catch { return { ...none, error: "live_unknown", detail: "the order could not be withdrawn" } }
      }
      return { ...none, error: "live_failed", detail: String((e as Error).message).slice(0, 400) }
    }
  },
  async port(claim, prompt, ctx) {
    const store = codexStore(ctx.data, /^cx:([^:]+):/.exec(claim.host_session_id)?.[1])
    const bin = ctx.env.MASP_PORT_CODEX_BIN ?? ctx.env.CODEX_BIN ?? store?.binary
    if (!bin || !store) return { output: "", input_tokens: 0, output_tokens: 0, error: "codex_not_found" }
    const key = join(ctx.scratch, `${claim.job_id}.key`), last = join(ctx.scratch, `${claim.job_id}.last.txt`)
    writeFileSync(key, claim.port_key, { mode: 0o600 })
    try {
      // The relay Codex starts for `masp` reads the Port's key from this file and binds every call to it.
      const cwd = cwdOf(claim.directory, ctx.scratch)
      const argsWith = (sandbox: string[]) => ["exec", "--json", "--ephemeral", "--skip-git-repo-check", "-C", cwd, "-c", `approval_policy="never"`, ...sandbox, ...codexOthersOff((() => { try { return readFileSync(join(store.home, "config.toml"), "utf8") } catch { return "" } })()),
        "--disable", "apps", "--disable", "browser_use", "--disable", "computer_use", "--disable", "image_generation",
        "-c", `mcp_servers.masp.env.${PORT_KEY_FILE_ENV}=${toml(key)}`, "-c", `mcp_servers.masp.env.${PORT_SESSION_ENV}="1"`,
        ...(ctx.env.MASP_PORT_CODEX_MODEL ? ["-m", ctx.env.MASP_PORT_CODEX_MODEL] : []), "-o", last, "-"]
      const env = { ...portEnv(ctx, claim), CODEX_HOME: store.home, CODEX_SQLITE_HOME: store.sqlite }
      const run = (sandbox: string[]) => exec(bin, argsWith(sandbox), { cwd, env, input: `${PORT_INSTRUCTIONS}\n\n${prompt}`, timeoutMs: (claim.limits.seconds + 20) * 1000 })
      let ran = await run(codexPortProfile(secretPaths(ctx.env, ctx.data, [join(store.home, "auth.json")])))
      // Codex enforces a denied read only with a sandbox that can (on Windows, the elevated one set up from Codex's own
      // settings; on Linux, one its sandbox tool supports). Where it cannot, Codex refuses to start the thread rather than
      // run unconfined, and the Port runs in Codex's plain read-only sandbox instead: it writes nothing, but its reads are
      // not held away from secrets there. A run that failed after its turn began is not run again.
      if (ran.code !== 0 && !ran.timedOut && !ran.stdout.includes('"turn.started"')) {
        note(ctx.scratch, { job: claim.job_id, platform: "codex", note: "deny_read_unsupported" })
        ran = await run(["-s", "read-only"])
      }
      return codexRun(ran, last)
    } finally { rmSync(key, { force: true }); rmSync(last, { force: true }) }
  },
  async answer(claim, prompt, ctx) {
    const store = codexStore(ctx.data, /^cx:([^:]+):/.exec(claim.host_session_id)?.[1])
    const bin = ctx.env.MASP_PORT_CODEX_BIN ?? ctx.env.CODEX_BIN ?? store?.binary
    if (!bin || !store) return { output: "", input_tokens: 0, output_tokens: 0, error: "codex_not_found" }
    const last = join(ctx.scratch, `${claim.job_id}.answer.txt`)
    try {
      // The `masp` server is off, so the session has no MASP tool; Codex's own shell stays, held as a Port's is: it
      // reads, never writes, and the same paths are denied. It runs in the empty directory.
      const cwd = nowhere(ctx.scratch)
      const argsWith = (sandbox: string[]) => ["exec", "--json", "--ephemeral", "--skip-git-repo-check", "-C", cwd, "-c", `approval_policy="never"`, ...sandbox, "-c", "mcp_servers.masp.enabled=false",
        ...codexOthersOff((() => { try { return readFileSync(join(store.home, "config.toml"), "utf8") } catch { return "" } })()),
        "--disable", "apps", "--disable", "browser_use", "--disable", "computer_use", "--disable", "image_generation",
        ...(ctx.env.MASP_PORT_CODEX_MODEL ? ["-m", ctx.env.MASP_PORT_CODEX_MODEL] : []), "-o", last, "-"]
      const env = { ...portEnv(ctx, claim), CODEX_HOME: store.home, CODEX_SQLITE_HOME: store.sqlite }
      const run = (sandbox: string[]) => exec(bin, argsWith(sandbox), { cwd, env, input: `${PORT_ANSWER_INSTRUCTIONS}\n\n${prompt}`, timeoutMs: ANSWER_MS })
      let ran = await run(codexPortProfile(secretPaths(ctx.env, ctx.data, [join(store.home, "auth.json")])))
      if (ran.code !== 0 && !ran.timedOut && !ran.stdout.includes('"turn.started"')) ran = await run(["-s", "read-only"])
      return codexRun(ran, last)
    } finally { rmSync(last, { force: true }) }
  },
  async resume(wake, ctx) {
    const [, storeID, thread] = /^cx:([^:]+):(.+)$/.exec(wake.host_session_id) ?? []
    const store = codexStore(ctx.data, storeID)
    const bin = ctx.env.MASP_PORT_CODEX_BIN ?? ctx.env.CODEX_BIN ?? store?.binary
    if (!bin || !store || !thread) return { output: "", input_tokens: 0, output_tokens: 0, error: "codex_not_found" }
    const last = join(ctx.scratch, `${wake.wake_id}.last.txt`)
    try {
      // `exec resume` takes its prompt as an argument (it does not read `-` from stdin as `exec` does). Codex's engine is a
      // program, not a shell script, so the text is passed as one argument and never parsed by a shell.
      const env = { ...ctx.env, CODEX_HOME: store.home, CODEX_SQLITE_HOME: store.sqlite }
      return codexRun(await exec(bin, ["exec", "resume", "--json", "--skip-git-repo-check", "-o", last, "--", thread, wake.text], { cwd: cwdOf(wake.directory, ctx.scratch), env, timeoutMs: 30 * 60_000 }), last)
    } finally { rmSync(last, { force: true }) }
  },
}

// ---- OpenCode: `opencode run` with a private server, so it needs no OpenCode running; the plugin is in Port mode ----
// The desktop app ships its command line as `opencode-cli` outside PATH; setup finds it the same way (2026-12-17).
const openCodeBin = (env: NodeJS.ProcessEnv) => openCodeBinary(env, process.platform, env.MASP_PORT_OPENCODE_BIN)
function openCodeRun(ran: Ran): Run {
  // `--format json` prints events, one a line; the text parts of the last assistant message are the answer.
  let text = "", input = 0, output = 0
  for (const line of ran.stdout.split("\n")) {
    if (!line.trim().startsWith("{")) continue
    try {
      const event = JSON.parse(line) as { type?: string; text?: unknown; part?: { type?: string; text?: unknown; tokens?: { input?: unknown; output?: unknown; cache?: { read?: unknown; write?: unknown } } } }
      const part = event.part
      if ((event.type === "text" || part?.type === "text") && typeof (part?.text ?? event.text) === "string") text = String(part?.text ?? event.text)
      if (part?.tokens) { input += num(part.tokens.input) + num(part.tokens.cache?.read) + num(part.tokens.cache?.write); output += num(part.tokens.output) }
    } catch { /* not an event line */ }
  }
  return { output: text || ran.stdout, input_tokens: input, output_tokens: output, ...(ran.code === 0 && !ran.timedOut ? {} : { error: fail(ran, "opencode") }), ...detail(ran) }
}
// OpenCode's background service, when one is registered and answers: a session is then resumed through it (one writer).
// With none running, the resume brings up a private server for the turn.
async function openCodeServiceAlive(env: NodeJS.ProcessEnv): Promise<boolean> {
  try {
    const reg = JSON.parse(readFileSync(join(env.XDG_STATE_HOME ?? join(home(env), ".local", "state"), "opencode", "service.json"), "utf8")) as { url: string; password: string }
    const res = await fetch(new URL("/api/info", reg.url), { headers: { authorization: "Basic " + Buffer.from(`opencode:${reg.password}`).toString("base64") }, signal: AbortSignal.timeout(1500) })
    return res.ok
  } catch { return false }
}
const opencode: Host = {
  async port(claim, prompt, ctx) {
    const bin = openCodeBin(ctx.env)
    if (!bin) return { output: "", input_tokens: 0, output_tokens: 0, error: "opencode_not_found" }
    const file = join(ctx.scratch, `${claim.job_id}.port.md`)
    writeFileSync(file, `${PORT_INSTRUCTIONS}\n\n${prompt}`, { mode: 0o600 })
    try {
      const args = ["run", "--standalone", "--format", "json", "--title", PORT_SESSION_TITLE, ...(ctx.env.MASP_PORT_OPENCODE_MODEL ? ["--model", ctx.env.MASP_PORT_OPENCODE_MODEL] : []), "--file", file, "Follow the attached MASP port instructions and brief. Reply with the one JSON object they ask for."]
      return openCodeRun(await exec(bin, args, { cwd: cwdOf(claim.directory, ctx.scratch), env: portEnv(ctx, claim, claim.port_key), timeoutMs: (claim.limits.seconds + 40) * 1000 }))
    } finally { rmSync(file, { force: true }) }
  },
  async answer(claim, prompt, ctx) {
    const bin = openCodeBin(ctx.env)
    if (!bin) return { output: "", input_tokens: 0, output_tokens: 0, error: "opencode_not_found" }
    const file = join(ctx.scratch, `${claim.job_id}.answer.md`)
    writeFileSync(file, `${PORT_ANSWER_INSTRUCTIONS}\n\n${prompt}`, { mode: 0o600 })
    try {
      // The plugin is in Port mode with the answer marker: it registers no MASP tool and refuses every action.
      const args = ["run", "--standalone", "--format", "json", "--title", PORT_SESSION_TITLE, ...(ctx.env.MASP_PORT_OPENCODE_MODEL ? ["--model", ctx.env.MASP_PORT_OPENCODE_MODEL] : []), "--file", file, "Follow the attached MASP port instructions and brief. Reply with the one JSON object they ask for."]
      return openCodeRun(await exec(bin, args, { cwd: nowhere(ctx.scratch), env: { ...portEnv(ctx, claim), [PORT_ANSWER_ENV]: "1" }, timeoutMs: ANSWER_MS + 20_000 }))
    } finally { rmSync(file, { force: true }) }
  },
  async resume(wake, ctx) {
    const bin = openCodeBin(ctx.env)
    if (!bin) return { output: "", input_tokens: 0, output_tokens: 0, error: "opencode_not_found" }
    const file = join(ctx.scratch, `${wake.wake_id}.order.md`)
    writeFileSync(file, wake.text, { mode: 0o600 })
    try {
      return openCodeRun(await exec(bin, ["run", ...(await openCodeServiceAlive(ctx.env) ? [] : ["--standalone"]), "--session", wake.host_session_id, "--format", "json", "--file", file, "A MASP work order is attached. Do what it asks."], { cwd: cwdOf(wake.directory, ctx.scratch), env: { ...ctx.env }, timeoutMs: 30 * 60_000 }))
    } finally { rmSync(file, { force: true }) }
  },
}

export const HOSTS: Record<Platform, Host> = { "claude-code": claude, codex, opencode }

// What the worker reports for one finished Port session. Pure.
function trailOf(output: string): string | undefined {
  const at = output.lastIndexOf('"trail_summary"')
  if (at < 0) return undefined
  try { const m = /"trail_summary"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(output.slice(at)); return m ? (JSON.parse(m[1]!) as string).slice(0, TRAIL_SUMMARY_CHARS) : undefined } catch { return undefined }
}
export function outcomeOf(run: Run): PortJobOutcome {
  const result = parsePortResult(run.output)
  const trail = result ? trailOf(run.output) : undefined
  return { result: result ?? null, input_tokens: run.input_tokens, output_tokens: run.output_tokens, ...(result ? {} : { error: (run.error ?? "no_result").slice(0, 200) }), ...(trail ? { trail_summary: trail } : {}) }
}

// Why a Port session or a resume did not end well, for `doctor` and for whoever looks: the host's own last words. Kept short.
const NOTES_MAX = 1_000_000
function note(scratch: string, entry: Record<string, unknown>): void {
  const file = join(scratch, "errors.log")
  try {
    if (existsSync(file) && statSync(file).size > NOTES_MAX) renameSync(file, `${file}.1`)
    appendFileSync(file, JSON.stringify({ at: Date.now(), ...entry }) + String.fromCharCode(10), { mode: 0o600 })
  } catch { /* nowhere to note it */ }
}

// MASP_PORT_ONE_STEP=off: every job goes to the session with tools, as before §19.
const oneStepOn = (env: NodeJS.ProcessEnv) => (env.MASP_PORT_ONE_STEP ?? "on").toLowerCase() !== "off"

const active = new Set<Promise<void>>()
export const portIdle = (): Promise<unknown> => Promise.all([...active])

// One round: every host with an installed credential is asked for jobs and wakes, and each is started without waiting for
// the others. MainSpace bounds how many run at once. Returns how many were started.
export async function portRound(data: string, server: string, env: NodeJS.ProcessEnv = process.env, hosts: Record<Platform, Host> = HOSTS, waitS = 0): Promise<number> {
  const scratch = join(data, "port")
  mkdirSync(scratch, { recursive: true, mode: 0o700 })
  const ctx: Ctx = { data, server, env, scratch }
  let started = 0
  const track = (work: Promise<void>) => { const p = work.catch(() => undefined).finally(() => { active.delete(p) }); active.add(p); started++ }
  await Promise.all(Platform.options.map(async (platform) => {
    const headers = adapterHeaders(platform, data, server)()
    if (!headers.authorization) return
    for (const claim of await portJobs(server, platform, headers, waitS)) {
      track((async () => {
        const brief = renderBrief(claim.brief), host = hosts[platform], began = Date.now()
        // §19: one step with no tools first. What it names is carried out here, under the Port's key.
        let spent = { input_tokens: 0, output_tokens: 0 }
        if (host.answer && oneStepOn(env) && oneStepFits(claim.brief)) {
          let first: Run
          try { first = await host.answer(claim, brief, ctx) } catch { first = { output: "", input_tokens: 0, output_tokens: 0, error: "launcher_failed" } }
          spent = { input_tokens: first.input_tokens, output_tokens: first.output_tokens }
          const answer = first.error ? undefined : parsePortAnswer(first.output)
          const planned = answer ? planPortAnswer(answer, claim.brief) : undefined
          if (first.error) note(scratch, { job: claim.job_id, platform, step: "answer", error: first.error, detail: first.detail })
          if (planned) {
            const failed: PortAct[] = []
            for (const [index, act] of planned.acts.entries()) if (!await portAct(server, claim.port_key, claim.agent_id, act, `${claim.job_id}:${index}`)) failed.push(act)
            const trail = trailOf(first.output)
            await portJobResult(server, headers, claim.job_id, { result: settlePortAnswer(planned.result, failed, claim.brief), ...spent, ...(trail ? { trail_summary: trail } : {}) })
            return
          }
        }
        // The brief was not enough, or the job needs the Port's tools: the session that has them, in the time that is left.
        const left = { ...claim, limits: { ...claim.limits, seconds: Math.max(30, claim.limits.seconds - Math.ceil((Date.now() - began) / 1000)) } }
        let run: Run
        try { run = await host.port(left, brief, ctx) } catch { run = { output: "", input_tokens: 0, output_tokens: 0, error: "launcher_failed" } }
        if (run.error) note(scratch, { job: claim.job_id, platform, error: run.error, detail: run.detail })
        const outcome = outcomeOf(run)
        await portJobResult(server, headers, claim.job_id, { ...outcome, input_tokens: outcome.input_tokens + spent.input_tokens, output_tokens: outcome.output_tokens + spent.output_tokens })
      })())
    }
    for (const wake of await portWakes(server, platform, headers)) {
      track((async () => {
        let run: Run
        const host = hosts[platform]
        try { run = wake.how === "live" ? await (host.live?.(wake, ctx) ?? Promise.resolve({ output: "", input_tokens: 0, output_tokens: 0, error: "live_not_supported" })) : await host.resume(wake, ctx) } catch { run = { output: "", input_tokens: 0, output_tokens: 0, error: "launcher_failed" } }
        if (run.error) note(scratch, { wake: wake.wake_id, platform, error: run.error, detail: run.detail })
        const outcome: PortWakeOutcome = { ok: !run.error, input_tokens: run.input_tokens, output_tokens: run.output_tokens, ...(run.error ? { reason: run.error } : {}) }
        await portWakeResult(server, headers, wake.wake_id, outcome)
      })())
    }
  }))
  return started
}
