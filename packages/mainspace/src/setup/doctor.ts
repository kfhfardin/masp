import { existsSync, readFileSync } from "node:fs"
import type { Platform } from "@masp/shared"
import { findMaspEntry } from "./config.js"
import { findOpenCode, openCodeVersion, supportsBackfill } from "./opencode.js"
import { dataDir, openCodeConfigFile, pluginInstallDir } from "./paths.js"
import { pluginInstalled } from "./plugin.js"
import { serviceStatus } from "./service.js"
import { detectPlatforms } from "./setup.js"

export interface DoctorOptions {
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

  const svc = serviceStatus(env)
  svc === "not installed" ? r.note(`login service not installed (masp service install)`) : r.ok(`login service ${svc}`)
  r.note(`data directory ${dataDir(env)}`)

  const platforms = opts.only ? [opts.only] : detectPlatforms(env)
  if (platforms.length === 0) r.bad(`no supported agent platform found on this machine (OpenCode, Claude Code)`)
  for (const p of platforms) {
    if (p === "opencode") doctorOpenCode(opts, env, r)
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
