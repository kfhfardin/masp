import { DATA_FILES } from "@masp/shared"
import { existsSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { MOVED_STUB, systemVault } from "../services/keystore.js"
import { dataDir } from "./paths.js"
import { serviceStatus } from "./service.js"

// `masp doctor` checks MainSpace only. Host installation, configuration and activation are `masp-adapter doctor`.
export interface DoctorOptions {
  server: string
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
    const body = (await res.json()) as { version?: string; db?: string; search?: string }
    res.ok ? r.ok(`MainSpace ${body.version ?? "?"} at ${opts.server} (db ${body.db ?? "?"})`) : r.bad(`MainSpace at ${opts.server} answered ${res.status}`)
    // LLD 17 §8.5: search by meaning needs the embedding; without it search runs on words alone, and nothing else changes.
    if (res.ok && body.search === "words") r.note("rules and skills: search by words only; the embedding for search by meaning is not installed")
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
  const secretPath = join(dataDir(env), DATA_FILES.secretKey)
  if (env.MASP_SECRET_KEY) {
    Buffer.from(env.MASP_SECRET_KEY, "base64url").length === 32 ? r.ok("subspace secret key supplied by environment") : r.bad("MASP_SECRET_KEY must encode 32 bytes")
  } else if (existsSync(secretPath) && readFileSync(secretPath, "utf8") === MOVED_STUB) {
    let store: string
    try { store = systemVault(dataDir(env), env)?.kind ?? "none" } catch (error) { store = (error as Error).message }
    store === "none" ? r.bad("secret.key is in the system key store, but MASP_KEY_STORE=file reads only files") : r.ok(`encryption keys in the system key store (${store})`)
  } else if (existsSync(secretPath)) {
    const valid = Buffer.from(readFileSync(secretPath, "utf8").trim(), "base64url").length === 32
    const privateMode = process.platform === "win32" || (statSync(secretPath).mode & 0o077) === 0
    valid && privateMode ? r.ok("subspace secret key present (Windows access follows directory ACLs)") : r.bad("subspace secret key has invalid length or non-private permissions")
  } else r.note("subspace secret key will be created on first secret use")

  r.note("Host checks: masp-adapter doctor")

  try {
    const res = await fetch(`${opts.server}/v1/agents?limit=1`, { signal: AbortSignal.timeout(2_000) })
    const { agents } = (await res.json()) as { agents: { handle: string; last_seen: number }[] }
    const a = agents[0]
    a ? r.ok(`last active agent ${a.handle} seen ${new Date(a.last_seen).toLocaleString()}`) : r.note(`no agents yet; open a session on a supported platform`)
  } catch { /* already reported */ }

  say(problems === 0 ? "all good" : `${problems} problem(s)`)
  return problems === 0 ? 0 : 1
}

