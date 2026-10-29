import { existsSync, readFileSync } from "node:fs"
import { findMaspEntry } from "./config.js"
import { findOpenCode, openCodeVersion, supportsBackfill } from "./opencode.js"
import { dataDir, openCodeConfigFile, pluginInstallDir } from "./paths.js"
import { pluginInstalled } from "./plugin.js"
import { serviceStatus } from "./service.js"

export interface DoctorOptions {
  server: string
  env?: NodeJS.ProcessEnv
  log?: (line: string) => void
}

// Prints one line per check. Exit code 0 when everything a working install needs is present, 1 otherwise.
export async function doctor(opts: DoctorOptions): Promise<number> {
  const env = opts.env ?? process.env
  const say = opts.log ?? ((l: string) => console.log(l))
  let problems = 0
  const ok = (l: string) => say(`✓ ${l}`)
  const bad = (l: string) => { problems++; say(`✗ ${l}`) }
  const note = (l: string) => say(`• ${l}`)

  try {
    const r = await fetch(`${opts.server}/healthz`, { signal: AbortSignal.timeout(2_000) })
    const body = (await r.json()) as { version?: string; db?: string }
    r.ok ? ok(`MainSpace ${body.version ?? "?"} at ${opts.server} (db ${body.db ?? "?"})`) : bad(`MainSpace at ${opts.server} answered ${r.status}`)
  } catch {
    bad(`MainSpace not reachable at ${opts.server}`)
  }

  const svc = serviceStatus(env)
  svc === "not installed" ? note(`login service not installed (masp service install)`) : ok(`login service ${svc}`)
  note(`data directory ${dataDir(env)}`)

  pluginInstalled(env) ? ok(`OpenCode plugin files present in ${pluginInstallDir(env)}`) : bad(`OpenCode plugin files missing; run masp setup`)

  const file = openCodeConfigFile(env)
  if (!existsSync(file)) bad(`OpenCode config missing at ${file}; run masp setup`)
  else {
    const entry = findMaspEntry(readFileSync(file, "utf8"))
    if (!entry) bad(`no MASP plugin entry in ${file}; run masp setup`)
    else if (entry.server && entry.server !== opts.server) bad(`plugin points at ${entry.server} but this check used ${opts.server}`)
    else ok(`OpenCode plugin configured (${entry.package})`)
  }

  const bin = findOpenCode(env)
  if (!bin) bad(`OpenCode CLI not found on PATH; cannot restart it or read its version`)
  else {
    const v = openCodeVersion(bin)
    ok(`OpenCode ${v ?? "?"} at ${bin}`)
    supportsBackfill(v, env) ? ok(`backfill of existing sessions supported`) : note(`backfill needs OpenCode 2.2.0+ or a running background service; new sessions register live`)
  }

  try {
    const r = await fetch(`${opts.server}/v1/agents?limit=1`, { signal: AbortSignal.timeout(2_000) })
    const { agents } = (await r.json()) as { agents: { handle: string; last_seen: number }[] }
    const a = agents[0]
    a ? ok(`last active agent ${a.handle} seen ${new Date(a.last_seen).toLocaleString()}`) : note(`no agents yet; open a thread in OpenCode`)
  } catch { /* already reported */ }

  say(problems === 0 ? "all good" : `${problems} problem(s)`)
  return problems === 0 ? 0 : 1
}
