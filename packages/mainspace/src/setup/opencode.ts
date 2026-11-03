import { execFileSync } from "node:child_process"
import { assertSafeWindowsCommand } from "./safe.js"
import { existsSync } from "node:fs"
import { join } from "node:path"

// Locates an OpenCode CLI: on PATH, or the desktop app's bundled CLI on Windows and macOS.
export function findOpenCode(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const candidates: string[] = []
  if (env.OPENCODE_BIN) candidates.push(env.OPENCODE_BIN)
  const pathEntries = (env.PATH ?? "").split(process.platform === "win32" ? ";" : ":")
  const names = process.platform === "win32" ? ["opencode.exe", "opencode.cmd", "opencode"] : ["opencode"]
  for (const dir of pathEntries) for (const n of names) candidates.push(join(dir, n))
  if (process.platform === "win32" && env.LOCALAPPDATA) {
    candidates.push(join(env.LOCALAPPDATA, "Programs", "@opencodedesktop", "resources", "opencode-cli.exe"))
  }
  if (process.platform === "darwin") {
    candidates.push("/Applications/OpenCode.app/Contents/Resources/opencode-cli")
  }
  return candidates.find((c) => c && existsSync(c))
}

// .cmd/.bat shims (npm-installed CLIs on Windows) only run through a shell.
function exec(bin: string, args: string[], timeout: number): string {
  assertSafeWindowsCommand(bin, args)
  const shim = /\.(cmd|bat)$/i.test(bin)
  return execFileSync(shim ? `"${bin}"` : bin, args, {
    encoding: "utf8",
    timeout,
    windowsHide: true,
    shell: shim,
    stdio: ["ignore", "pipe", "ignore"],
  })
}

export function openCodeVersion(bin: string): string | undefined {
  try {
    return /(\d+\.\d+\.\d+)/.exec(exec(bin, ["--version"], 15_000))?.[1]
  } catch {
    return undefined
  }
}

export function restartOpenCode(bin: string): { ok: boolean; output: string } {
  try {
    return { ok: true, output: exec(bin, ["service", "restart"], 60_000).trim() }
  } catch (e) {
    return { ok: false, output: e instanceof Error ? e.message : String(e) }
  }
}

// Backfill of existing sessions works with ctx.session.list (OpenCode 2.2.0+) or, on older runtimes, through the
// background service's HTTP API, which needs the service registration file to exist.
export function supportsBackfill(version: string | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  if (version) {
    const [maj = 0, min = 0] = version.split(".").map(Number)
    if (maj > 2 || (maj === 2 && min >= 2)) return true
  }
  return existsSync(serviceRegistrationPath(env))
}

export function serviceRegistrationPath(env: NodeJS.ProcessEnv = process.env): string {
  const state = env.XDG_STATE_HOME ?? join(env.HOME ?? env.USERPROFILE ?? "", ".local", "state")
  return join(state, "opencode", "service.json")
}
