import { existsSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import type { Platform } from "@masp/shared"
import { HOOK_EVENTS, claudeHookPath, claudeLastLogError, claudeMcpConfigured, claudePendingCount, claudeSettingsFile, claudeVersion, findClaude, maspHookEvents, readClaudeMeta } from "./claude.js"
import { findMaspEntry } from "./config.js"
import { findOpenCode, openCodeVersion, supportsBackfill } from "./opencode.js"
import { adapterInstallDir, dataDir, openCodeConfigFile, pluginInstallDir } from "./paths.js"
import { pluginInstalled } from "./plugin.js"
import { serviceStatus } from "./service.js"
import { detectPlatforms } from "./setup.js"

export interface DoctorOptions {
  serverOnly?: boolean
  server: string
  only?: Platform | undefined
  env?: NodeJS.ProcessEnv
  log?: (line: string) => void
}

export interface Report {
  ok(line: string): void
  bad(line: string): void
  note(line: string): void
}

// Prints one line per check. Exit code 0 when everything a working install needs is present, 1 otherwise.
export async function doctor(opts: DoctorOptions): Promise<number> {
  const env = opts.env ?? process.env
  const say = opts.log ?? ((l: string) => console.log(l))
  let problems = 0
  const r: Report = {
    ok: (l) => say(`✓ ${l}`),
    bad: (l) => { problems++; say(`✗ ${l}`) },
    note: (l) => say(`• ${l}`),
  }

  try {
    const res = await fetch(`${opts.server}/healthz`, { signal: AbortSignal.timeout(2_000) })
    const body = (await res.json()) as { version?: string; db?: string }
    res.ok ? r.ok(`MainSpace ${body.version ?? "?"} at ${opts.server} (db ${body.db ?? "?"})`) : r.bad(`MainSpace at ${opts.server} answered ${res.status}`)
  } catch {
    r.bad(`MainSpace not reachable at ${opts.server}`)
  }

  try {
    const res = await fetch(`${opts.server}/v1/roster`, { signal: AbortSignal.timeout(2_000) })
    const v = (await res.json()) as { active?: unknown[]; total_agents?: number }
    res.ok ? r.ok(`discovery: ${v.active?.length ?? 0} active of ${v.total_agents ?? "?"} agents; /mcp serves masp_whoami, masp_agents, masp_describe`) : r.bad(`GET /v1/roster answered ${res.status}`)
  } catch { /* MainSpace already reported */ }

  const svc = serviceStatus(env)
  svc === "not installed" ? r.note(`login service not installed (masp service install)`) : r.ok(`login service ${svc}`)
  r.note(`data directory ${dataDir(env)}`)
  const secretPath = join(dataDir(env), "secret.key")
  if (env.MASP_SECRET_KEY) {
    Buffer.from(env.MASP_SECRET_KEY, "base64url").length === 32 ? r.ok("subspace secret key supplied by environment") : r.bad("MASP_SECRET_KEY must encode 32 bytes")
  } else if (existsSync(secretPath)) {
    const valid = Buffer.from(readFileSync(secretPath, "utf8").trim(), "base64url").length === 32
    const privateMode = process.platform === "win32" || (statSync(secretPath).mode & 0o077) === 0
    valid && privateMode ? r.ok("subspace secret key present (Windows access follows directory ACLs)") : r.bad("subspace secret key has invalid length or non-private permissions")
  } else r.note("subspace secret key will be created on first secret use")

  const platforms = opts.serverOnly ? [] : opts.only ? [opts.only] : detectPlatforms(env)
  if (!opts.serverOnly && platforms.length === 0) r.bad(`no supported agent platform found on this machine (OpenCode, Claude Code)`)
  if (opts.serverOnly) r.note("Host checks: masp-adapter doctor")
  for (const p of platforms) {
    if (p === "opencode") doctorOpenCode(opts, env, r)
    if (p === "claude-code") doctorClaudeCode(opts, env, r)
  }

  try {
    const res = await fetch(`${opts.server}/v1/agents?limit=1`, { signal: AbortSignal.timeout(2_000) })
    const { agents } = (await res.json()) as { agents: { handle: string; last_seen: number }[] }
    const a = agents[0]
    a ? r.ok(`last active agent ${a.handle} seen ${new Date(a.last_seen).toLocaleString()}`) : r.note(`no agents yet; open a session on a supported platform`)
  } catch { /* already reported */ }

  say(problems === 0 ? "all good" : `${problems} problem(s)`)
  return problems === 0 ? 0 : 1
}

function doctorClaudeCode(opts: DoctorOptions, env: NodeJS.ProcessEnv, r: Report): void {
  const hook = claudeHookPath(env)
  existsSync(hook) ? r.ok(`Claude Code hook present at ${hook}`) : r.bad(`Claude Code hook missing at ${hook}; run masp setup`)

  const file = claudeSettingsFile(env)
  if (!existsSync(file)) r.bad(`Claude Code settings missing at ${file}; run masp setup`)
  else {
    const events = maspHookEvents(readFileSync(file, "utf8"))
    const missing = HOOK_EVENTS.filter((e) => !events.includes(e))
    missing.length === 0 ? r.ok(`Claude Code hooks configured for ${HOOK_EVENTS.length} events`) : r.bad(`Claude Code hooks missing for ${missing.join(", ")}; run masp setup`)
  }

  const meta = readClaudeMeta(env)
  if (!meta) r.bad(`Claude Code adapter has no meta.json; run masp setup`)
  else if (meta.server && meta.server !== opts.server) r.bad(`Claude Code hook points at ${meta.server} but this check used ${opts.server}`)
  else r.ok(`Claude Code hook points at ${meta.server ?? opts.server}`)

  const bin = findClaude(env)
  if (bin) {
    r.ok(`Claude Code ${claudeVersion(bin) ?? "?"} at ${bin}`)
    claudeMcpConfigured(bin, opts.server, env) ? r.ok(`Claude Code MCP entry masp → ${opts.server}/mcp`) : r.bad(`Claude Code has no MCP entry for ${opts.server}/mcp; run masp setup`)
  } else r.note(`Claude Code CLI not on PATH (its config directory exists)`)

  const pending = claudePendingCount(env)
  pending > 0 ? r.note(`Claude Code: ${pending} registration(s) pending; they are sent at the next hook event`) : r.ok(`Claude Code: nothing pending`)
  const lastError = claudeLastLogError(env)
  if (lastError) r.note(`Claude Code hook log, last problem: ${lastError.slice(0, 160)}`)
  const bf = join(adapterInstallDir("claude-code", env), "backfill.json")
  if (existsSync(bf)) {
    try {
      const b = JSON.parse(readFileSync(bf, "utf8")) as { at?: number; scanned?: number; enqueued?: number }
      r.ok(`Claude Code history scanned ${b.at ? new Date(b.at).toLocaleString() : "?"}: ${b.scanned ?? "?"} transcript(s) read, ${b.enqueued ?? "?"} registered`)
    } catch { /* unreadable marker: the next backfill rewrites it */ }
  } else r.note(`Claude Code history not scanned yet (masp setup runs it, or: node "${hook}" --backfill)`)
}

function doctorOpenCode(opts: DoctorOptions, env: NodeJS.ProcessEnv, r: Report): void {
  pluginInstalled(env) ? r.ok(`OpenCode plugin files present in ${pluginInstallDir(env)}`) : r.bad(`OpenCode plugin files missing; run masp setup`)

  const file = openCodeConfigFile(env)
  if (!existsSync(file)) r.bad(`OpenCode config missing at ${file}; run masp setup`)
  else {
    const entry = findMaspEntry(readFileSync(file, "utf8"))
    if (!entry) r.bad(`no MASP plugin entry in ${file}; run masp setup`)
    else if (entry.server && entry.server !== opts.server) r.bad(`OpenCode plugin points at ${entry.server} but this check used ${opts.server}`)
    else r.ok(`OpenCode plugin configured (${entry.package})`)
  }

  const bin = findOpenCode(env)
  if (!bin) r.bad(`OpenCode CLI not found on PATH; cannot restart it or read its version`)
  else {
    const v = openCodeVersion(bin)
    r.ok(`OpenCode ${v ?? "?"} at ${bin}`)
    supportsBackfill(v, env) ? r.ok(`OpenCode backfill of existing sessions supported`) : r.note(`OpenCode backfill needs 2.2.0+ or a running background service; new sessions register live`)
  }
}
