import { execFile } from "node:child_process"
import { safeBrowserUrl } from "./safe.js"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import type { Platform } from "@masp/shared"
import { claudeConfigDir, claudeDetected, claudeSettingsFile, claudeVersion, ensureClaudeMcp, findClaude, installClaudeHook, runClaudeBackfill, upsertClaudeSettings, writeClaudeMeta } from "./claude.js"
import { upsertOpenCodeConfig } from "./config.js"
import { findOpenCode, openCodeVersion, restartOpenCode, supportsBackfill } from "./opencode.js"
import { openCodeConfigDir, openCodeConfigFile, dataDir, adapterInstallDir } from "./paths.js"
import { installPlugin } from "./plugin.js"
import { installService, startDetached } from "./service.js"

export interface SetupOptions {
  server: string
  port: number
  // One platform, or every platform detected on this machine.
  only?: Platform | undefined
  service: boolean
  restart: boolean
  open: boolean
  // Run the Claude Code transcript backfill to completion instead of in the background (tests).
  waitForBackfill?: boolean | undefined
  env?: NodeJS.ProcessEnv
  log?: (line: string) => void
}

type Say = (line: string) => void

// Which platforms are present here. A platform counts as detected when its CLI or its config directory exists;
// --platform forces one regardless (so a fresh machine can be prepared before the platform is installed).
export function detectPlatforms(env: NodeJS.ProcessEnv = process.env): Platform[] {
  const out: Platform[] = []
  if (findOpenCode(env) || existsSync(openCodeConfigDir(env))) out.push("opencode")
  if (claudeDetected(env)) out.push("claude-code")
  return out
}

export async function setup(opts: SetupOptions): Promise<number> {
  const env = opts.env ?? process.env
  const say: Say = opts.log ?? ((l) => console.log(l))
  const local = /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(opts.server)
  const platforms = opts.only ? [opts.only] : detectPlatforms(env)

  // 1. MainSpace itself, only when it is meant to run on this machine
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

  // 2. one adapter per platform
  if (platforms.length === 0) say(`! no supported agent platform found on this machine (OpenCode, Claude Code); nothing to configure`)
  for (const p of platforms) {
    if (local) {
      const credential = join(dataDir(env), `adapter-${p}.key`)
      if (existsSync(credential)) {
        const dir = adapterInstallDir(p, env)
        mkdirSync(dir, { recursive: true, mode: 0o700 })
        writeFileSync(join(dir, "auth.json"), JSON.stringify({ server: opts.server, token: readFileSync(credential, "utf8").trim() }), { mode: 0o600 })
      }
    }
    if (p === "opencode") setupOpenCode(opts, env, say)
    if (p === "claude-code") setupClaudeCode(opts, env, say)
  }

  // 3. the dashboard
  if (opts.open && local) {
    openBrowser(opts.server)
    say(`✓ opening ${opts.server}/`)
  } else {
    say(`→ dashboard: ${opts.server}/`)
  }
  return 0
}

function setupOpenCode(opts: SetupOptions, env: NodeJS.ProcessEnv, say: Say): void {
  const pluginDir = installPlugin(env)
  say(`✓ OpenCode plugin         ${pluginDir}`)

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

  const bin = findOpenCode(env)
  if (!bin) {
    say(`! OpenCode CLI not found; restart OpenCode yourself so it loads the plugin`)
    return
  }
  const version = openCodeVersion(bin)
  if (!supportsBackfill(version, env)) {
    say(`• OpenCode ${version ?? "?"} registers new threads live; existing history is backfilled once its background service is running (or on OpenCode 2.2.0+)`)
  }
  if (opts.restart) {
    const r = restartOpenCode(bin)
    say(r.ok ? `✓ OpenCode restarted      plugin loads on the next thread` : `! OpenCode restart failed (${r.output}); restart it yourself`)
  }
}

function setupClaudeCode(opts: SetupOptions, env: NodeJS.ProcessEnv, say: Say): void {
  const hookPath = installClaudeHook(env)
  say(`✓ Claude Code hook        ${hookPath}`)

  const bin = findClaude(env)
  const version = bin ? claudeVersion(bin) : undefined
  writeClaudeMeta(env, { server: opts.server, hostVersion: version })

  const file = claudeSettingsFile(env)
  const before = existsSync(file) ? readFileSync(file, "utf8") : undefined
  const after = upsertClaudeSettings(before, { hookPath, nodePath: process.execPath })
  if (after !== before) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, after)
    say(`✓ Claude Code configured  ${file}${before ? " (existing settings kept)" : " (created)"}; hooks load with each new session`)
  } else {
    say(`✓ Claude Code configured  ${file} (already up to date)`)
  }
  if (!bin) say(`• Claude Code CLI not found on PATH; hooks are in place for when it is`)
  else {
    say(`✓ Claude Code ${version ?? "?"}`)
    const mcp = ensureClaudeMcp(bin, opts.server, env)
    say(mcp.ok ? `✓ Claude Code MCP         ${mcp.detail}` : `! Claude Code MCP entry could not be written (${mcp.detail}); run: claude mcp add --transport http --scope user masp ${opts.server}/mcp`)
  }

  // History: scanned in the background so setup returns at once; `masp doctor` shows the result.
  try {
    runClaudeBackfill(env, { wait: opts.waitForBackfill === true })
    say(`✓ Claude Code history     ${opts.waitForBackfill ? "backfilled" : "backfilling in the background"} from ${claudeConfigDir(env)}`)
  } catch (e) {
    say(`! Claude Code backfill could not start (${e instanceof Error ? e.message : String(e)}); it runs again at the next session start`)
  }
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
  if (process.platform === "win32" && !safeBrowserUrl(url)) return
  const [cmd, args] =
    process.platform === "win32" ? ["cmd", ["/c", "start", "", url]]
    : process.platform === "darwin" ? ["open", [url]]
    : ["xdg-open", [url]]
  execFile(cmd, args, () => {})
}
