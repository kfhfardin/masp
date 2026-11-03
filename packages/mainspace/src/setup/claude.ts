import { execFileSync, spawn } from "node:child_process"
import { assertSafeWindowsCommand } from "./safe.js"
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { applyEdits, modify, parse, type ModificationOptions, type ParseError } from "jsonc-parser"
import { adapterInstallDir, bundledAdapterDir, home } from "./paths.js"

// The Claude Code side of `masp setup` and `masp doctor` (LLD §8.2, §9.5). Claude Code runs hooks it finds in
// its user-scope settings.json; we add one exec-form command hook per lifecycle event, pointing at the hook
// script this package ships, and never touch anything else in that file.

export const HOOK_EVENTS = ["SessionStart", "SubagentStart", "UserPromptSubmit", "Stop", "SubagentStop", "SessionEnd", "PreToolUse"] as const

export function claudeConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.CLAUDE_CONFIG_DIR ?? join(home(env), ".claude")
}

export function claudeSettingsFile(env: NodeJS.ProcessEnv = process.env): string {
  return join(claudeConfigDir(env), "settings.json")
}

export function claudeHookPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(adapterInstallDir("claude-code", env), "hook.js")
}

// Locates the `claude` CLI on PATH (npm installs a .cmd/.ps1 shim on Windows) or the native binary.
export function findClaude(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.CLAUDE_BIN && existsSync(env.CLAUDE_BIN)) return env.CLAUDE_BIN
  const dirs = (env.PATH ?? "").split(process.platform === "win32" ? ";" : ":").filter(Boolean)
  const names = process.platform === "win32" ? ["claude.exe", "claude.cmd", "claude"] : ["claude"]
  for (const dir of dirs) for (const n of names) if (existsSync(join(dir, n))) return join(dir, n)
  return undefined
}

export function claudeVersion(bin: string): string | undefined {
  try {
    assertSafeWindowsCommand(bin, ["--version"])
    const shim = /\.(cmd|bat)$/i.test(bin)
    const out = execFileSync(shim ? `"${bin}"` : bin, ["--version"], { encoding: "utf8", timeout: 20_000, windowsHide: true, shell: shim, stdio: ["ignore", "pipe", "ignore"] })
    return /(\d+\.\d+\.\d+)/.exec(out)?.[1]
  } catch {
    return undefined
  }
}

// Claude Code is present when its CLI is on PATH or its config directory exists.
export function claudeDetected(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(findClaude(env)) || existsSync(claudeConfigDir(env))
}

interface Handler {
  type?: string
  command?: string
  args?: unknown[]
}
interface Group {
  matcher?: string
  hooks?: Handler[]
}
type Hooks = Partial<Record<(typeof HOOK_EVENTS)[number] | string, Group[]>>

const OURS = /[\\/]\.masp[\\/]claude-code[\\/]hook\.js$/i

export function isOurHandler(h: Handler): boolean {
  const first = Array.isArray(h.args) ? h.args[0] : undefined
  const target = typeof first === "string" ? first : typeof h.command === "string" ? h.command : ""
  return OURS.test(target.replace(/\\/g, "/"))
}

export interface ClaudeHookOptions {
  hookPath: string
  // The node that runs the hook. An absolute path, so the hook does not depend on Claude Code's PATH.
  nodePath: string
}

const FORMAT: ModificationOptions = { formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" } }

// Returns the new text of settings.json with exactly one MASP handler on each hook event, leaving every other
// byte as it was (other hooks, permissions, env, comments). A missing or empty file becomes a minimal document.
// Only a synchronous hook's stdout reaches the model, so the two events that inject the active table run
// synchronously (LLD 05 §8.1), and Stop, whose block continues a turn with a pending dispatch (LLD 06 §8.2);
// the rest stay async so they never delay Claude.
export const SYNC_EVENTS: ReadonlySet<string> = new Set(["SessionStart", "UserPromptSubmit", "Stop", "PreToolUse"])

function handlerFor(opts: ClaudeHookOptions, event: string) {
  return SYNC_EVENTS.has(event)
    ? { type: "command", command: opts.nodePath, args: [opts.hookPath], timeout: 20 }
    : { type: "command", command: opts.nodePath, args: [opts.hookPath], async: true, timeout: 20 }
}

export function upsertClaudeSettings(text: string | undefined, opts: ClaudeHookOptions): string {
  if (text === undefined || text.trim() === "") {
    const hooks: Record<string, unknown> = {}
    for (const ev of HOOK_EVENTS) hooks[ev] = [{ hooks: [handlerFor(opts, ev)] }]
    return JSON.stringify({ hooks }, null, 2) + "\n"
  }
  const errors: ParseError[] = []
  const doc = parse(text, errors, { allowTrailingComma: true }) as { hooks?: Hooks } | undefined
  if (errors.length || typeof doc !== "object" || doc === null) {
    throw new Error("settings.json could not be parsed; fix it by hand before running masp setup")
  }
  let out = text
  const current = (): Hooks => ((parse(out, [], { allowTrailingComma: true }) as { hooks?: Hooks }).hooks ?? {})
  for (const ev of HOOK_EVENTS) {
    const handler = handlerFor(opts, ev)
    const groups = current()[ev]
    if (!Array.isArray(groups)) {
      out = applyEdits(out, modify(out, ["hooks", ev], [{ hooks: [handler] }], FORMAT))
      continue
    }
    let replaced = false
    for (let gi = 0; gi < groups.length && !replaced; gi++) {
      const hs = groups[gi]?.hooks
      if (!Array.isArray(hs)) continue
      const hi = hs.findIndex(isOurHandler)
      if (hi >= 0) {
        if (JSON.stringify(hs[hi]) !== JSON.stringify(handler)) out = applyEdits(out, modify(out, ["hooks", ev, gi, "hooks", hi], handler, FORMAT))
        replaced = true
      }
    }
    if (!replaced) out = applyEdits(out, modify(out, ["hooks", ev, groups.length], { hooks: [handler] }, { ...FORMAT, isArrayInsertion: true }))
  }
  return out
}

// Which events carry our handler, as configured right now.
export function maspHookEvents(text: string): string[] {
  const doc = parse(text, [], { allowTrailingComma: true }) as { hooks?: Hooks } | undefined
  const out: string[] = []
  for (const [ev, groups] of Object.entries(doc?.hooks ?? {})) {
    if (Array.isArray(groups) && groups.some((g) => Array.isArray(g.hooks) && g.hooks.some(isOurHandler))) out.push(ev)
  }
  return out
}

export function installClaudeHook(env: NodeJS.ProcessEnv = process.env): string {
  const from = join(bundledAdapterDir("claude-code"), "hook.js")
  if (!existsSync(from)) throw new Error(`bundled Claude Code hook not found at ${from}; this build of masp was not packaged correctly`)
  const dir = adapterInstallDir("claude-code", env)
  mkdirSync(dir, { recursive: true })
  copyFileSync(from, join(dir, "hook.js"))
  if (existsSync(from + ".map")) copyFileSync(from + ".map", join(dir, "hook.js.map"))
  return join(dir, "hook.js")
}

export function writeClaudeMeta(env: NodeJS.ProcessEnv, meta: { server: string; hostVersion: string | undefined }): void {
  const dir = adapterInstallDir("claude-code", env)
  mkdirSync(dir, { recursive: true })
  const previous = readClaudeMeta(env) as { roster?: unknown; dispatch?: unknown } | undefined
  writeFileSync(
    join(dir, "meta.json"),
    JSON.stringify(
      {
        server: meta.server,
        hostVersion: meta.hostVersion ?? "unknown",
        hookPath: join(dir, "hook.js"),
        roster: previous?.roster ?? { enabled: true, maxLines: 25 },
        dispatch: previous?.dispatch ?? { enabled: true, wakeBudget: 3 },
      },
      null,
      2,
    ) + "\n",
  )
}

function claudeExec(bin: string, args: string[], env: NodeJS.ProcessEnv): { ok: boolean; out: string } {
  const shim = /\.(cmd|bat)$/i.test(bin)
  try {
    assertSafeWindowsCommand(bin, args)
    const out = execFileSync(shim ? `"${bin}"` : bin, args, { encoding: "utf8", timeout: 30_000, windowsHide: true, shell: shim, env, stdio: ["ignore", "pipe", "pipe"] })
    return { ok: true, out }
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; message: string }
    return { ok: false, out: (err.stdout ?? "") + (err.stderr ?? "") + err.message }
  }
}

// Box 2 D7: the discovery tools reach Claude Code over MCP. One user-scope entry named `masp`, replaced when the
// URL differs (LLD 05 §8.2). Idempotent.
export function ensureClaudeMcp(bin: string, server: string, env: NodeJS.ProcessEnv): { ok: boolean; detail: string } {
  const url = `${server.replace(/\/+$/, "")}/mcp`
  const existing = claudeExec(bin, ["mcp", "get", "masp"], env)
  if (existing.ok && existing.out.includes(url)) return { ok: true, detail: `masp → ${url} (already configured)` }
  if (existing.ok) claudeExec(bin, ["mcp", "remove", "masp", "-s", "user"], env)
  const added = claudeExec(bin, ["mcp", "add", "--transport", "http", "--scope", "user", "masp", url], env)
  return added.ok ? { ok: true, detail: `masp → ${url}` } : { ok: false, detail: added.out.trim().slice(0, 200) }
}

export function claudeMcpConfigured(bin: string, server: string, env: NodeJS.ProcessEnv): boolean {
  const r = claudeExec(bin, ["mcp", "get", "masp"], env)
  return r.ok && r.out.includes(`${server.replace(/\/+$/, "")}/mcp`)
}

export function readClaudeMeta(env: NodeJS.ProcessEnv = process.env): { server?: string; hostVersion?: string } | undefined {
  const f = join(adapterInstallDir("claude-code", env), "meta.json")
  try {
    return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as { server?: string; hostVersion?: string }) : undefined
  } catch {
    return undefined
  }
}

// Runs the one-time transcript backfill. Detached by default so setup returns at once; synchronous when asked
// (tests, and `--wait`), because the hook caps its own run time.
export function runClaudeBackfill(env: NodeJS.ProcessEnv, opts: { wait: boolean; full?: boolean }): void {
  const args = [claudeHookPath(env), "--backfill", ...(opts.full ? ["--full"] : [])]
  if (opts.wait) {
    execFileSync(process.execPath, args, { env, stdio: "ignore", timeout: 180_000, windowsHide: true })
    return
  }
  spawn(process.execPath, args, { env, detached: true, stdio: "ignore", windowsHide: true }).unref()
}

export function claudePendingCount(env: NodeJS.ProcessEnv = process.env): number {
  const dir = join(adapterInstallDir("claude-code", env), "pending")
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")).length : 0
}

export function claudeLastLogError(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const f = join(adapterInstallDir("claude-code", env), "hook.log")
  if (!existsSync(f)) return undefined
  const lines = readFileSync(f, "utf8").split("\n").filter((l) => / (warn|error) /.test(l))
  return lines.at(-1)
}
