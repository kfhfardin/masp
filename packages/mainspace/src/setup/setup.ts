import { execFile } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { upsertOpenCodeConfig } from "./config.js"
import { findOpenCode, openCodeVersion, restartOpenCode, supportsBackfill } from "./opencode.js"
import { openCodeConfigFile } from "./paths.js"
import { installPlugin } from "./plugin.js"
import { installService, startDetached } from "./service.js"

export interface SetupOptions {
  server: string
  port: number
  service: boolean
  restart: boolean
  open: boolean
  env?: NodeJS.ProcessEnv
  log?: (line: string) => void
}

export async function setup(opts: SetupOptions): Promise<number> {
  const env = opts.env ?? process.env
  const say = opts.log ?? ((l: string) => console.log(l))
  const local = /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(opts.server)

  // 1. plugin to a stable path
  const pluginDir = installPlugin(env)
  say(`✓ plugin installed        ${pluginDir}`)

  // 2. opencode.jsonc, preserving everything else
  const file = openCodeConfigFile(env)
  const before = existsSync(file) ? readFileSync(file, "utf8") : undefined
  const after = upsertOpenCodeConfig(before, { pluginPath: pluginDir, server: opts.server })
  if (after !== before) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, after)
    say(`✓ OpenCode configured     ${file}${before ? " (existing settings kept)" : " (created)"}`)
  } else {
    say(`✓ OpenCode configured     ${file} (already up to date)`)
  }

  // 3. MainSpace itself, only when it is meant to run on this machine
  if (local) {
    if (await healthy(opts.server)) {
      say(`✓ MainSpace already running at ${opts.server}`)
    } else if (opts.service) {
      const r = installService({ port: opts.port, env })
      if (r.ok) say(`✓ MainSpace service       ${r.detail}`)
      else {
        say(`! could not install a login service (${r.detail}); starting MainSpace for this session instead`)
        startDetached(opts.port, env)
      }
      if (await waitHealthy(opts.server, 15_000)) say(`✓ MainSpace running       ${opts.server}`)
      else say(`! MainSpace did not answer at ${opts.server} within 15 s; run "masp serve" in a terminal to see why`)
    } else {
      say(`• MainSpace not started (--no-service); run "masp serve" yourself`)
    }
  } else {
    say(`• using remote MainSpace  ${opts.server}${(await healthy(opts.server)) ? " (reachable)" : " (not reachable from here right now)"}`)
  }

  // 4. OpenCode
  const bin = findOpenCode(env)
  if (!bin) {
    say(`! OpenCode CLI not found; restart OpenCode yourself so it loads the plugin`)
  } else {
    const version = openCodeVersion(bin)
    if (!supportsBackfill(version, env)) {
      say(`• OpenCode ${version ?? "?"} registers new threads live; existing history is backfilled once its background service is running (or on OpenCode 2.2.0+)`)
    }
    if (opts.restart) {
      const r = restartOpenCode(bin)
      say(r.ok ? `✓ OpenCode restarted      plugin loads on the next thread` : `! OpenCode restart failed (${r.output}); restart it yourself`)
    }
  }

  // 5. the dashboard
  if (opts.open && local) {
    openBrowser(opts.server)
    say(`✓ opening ${opts.server}/`)
  } else {
    say(`→ dashboard: ${opts.server}/`)
  }
  return 0
}

async function healthy(base: string): Promise<boolean> {
  try {
    const r = await fetch(`${base}/healthz`, { signal: AbortSignal.timeout(1_500) })
    return r.ok
  } catch {
    return false
  }
}

async function waitHealthy(base: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await healthy(base)) return true
    await new Promise((r) => setTimeout(r, 300))
  }
  return false
}

function openBrowser(url: string): void {
  const [cmd, args] =
    process.platform === "win32" ? ["cmd", ["/c", "start", "", url]]
    : process.platform === "darwin" ? ["open", [url]]
    : ["xdg-open", [url]]
  execFile(cmd, args, () => {})
}
