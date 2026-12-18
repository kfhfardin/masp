import { isLoopbackUrl } from "@masp/shared"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { home } from "../install/state.js"
import { findExecutable, run } from "../install/process.js"
import { edit, parseConfig, type HostConfigOptions } from "./config.js"
import type { HostEvidence } from "../install/policy.js"

export const openCodeConfig = () => join(process.env.XDG_CONFIG_HOME ?? join(home(), ".config"), "opencode", "opencode.jsonc")
const normalize = (value: string) => {
  const path = value.replace(/\\/g, "/").replace(/\/+$/, "")
  return process.platform === "win32" ? path.toLowerCase() : path
}
export function patchOpenCode(text: string, options: HostConfigOptions): string {
  const doc = parseConfig(text)
  if (doc.plugins !== undefined && !Array.isArray(doc.plugins)) throw new Error("Invalid OpenCode plugins configuration")
  const entries = (doc.plugins ?? []) as unknown[]
  const owned = (entry: unknown) => {
    const path = typeof entry === "string" ? entry : entry && typeof entry === "object" && "package" in entry ? entry.package : undefined
    if (typeof path !== "string") return false
    const p = normalize(path)
    return [options.plugin, options.previousPlugin ?? "", join(options.data, "opencode"), join(options.data, "plugin")].filter(Boolean).some(v => normalize(v) === p) || /^(@kfhfardin\/)?opencode-masp(@.*)?$/.test(p)
  }
  const indexes = entries.flatMap((v, i) => owned(v) ? [i] : [])
  const previous = entries[indexes[0] ?? -1]
  const previousOptions = previous && typeof previous === "object" && "options" in previous && previous.options && typeof previous.options === "object" ? previous.options : {}
  const entry = { package: options.plugin.replace(/\\/g, "/"), options: { ...previousOptions, server: options.server, dataDir: options.data } }
  if (!options.remove && indexes.length === 1 && JSON.stringify(previous) === JSON.stringify(entry)) return text
  let out = text
  for (const index of [...indexes].reverse()) out = edit(out, ["plugins", index], undefined)
  if (options.remove) return out
  const rest = (parseConfig(out).plugins ?? []) as unknown[]
  return edit(out, ["plugins"], [...rest, entry])
}
// The OpenCode command line: `OPENCODE_BIN` or PATH, else the one the desktop app ships (on Windows the newest version
// folder under %APPDATA%i.opencode.desktop\cli, on macOS inside the app). Setup and the Port worker both use it.
export function openCodeBinary(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, explicit?: string): string | undefined {
  let bin = findExecutable("opencode", explicit ?? env.OPENCODE_BIN)
  if (!bin && platform === "win32") {
    const root = join(env.APPDATA ?? "", "ai.opencode.desktop", "cli")
    if (env.APPDATA && existsSync(root)) for (const dir of readdirSync(root).sort((a, b) => b.localeCompare(a, "en", { numeric: true }))) {
      const candidate = join(root, dir, "opencode-cli.exe")
      if (existsSync(candidate)) { bin = candidate; break }
    }
  }
  if (!bin && platform === "darwin") {
    const candidate = "/Applications/OpenCode.app/Contents/Resources/opencode-cli"
    if (existsSync(candidate)) bin = candidate
  }
  return bin
}
export async function detectOpenCode(): Promise<HostEvidence> {
  const bin = openCodeBinary()
  const registration = join(process.env.XDG_STATE_HOME ?? join(home(), ".local", "state"), "opencode", "service.json")
  if (existsSync(registration)) try {
    const reg = JSON.parse(readFileSync(registration, "utf8")) as { url: string; password: string }
    const url = new URL(reg.url)
    if (!isLoopbackUrl(url)) throw new Error("Nonlocal service registration")
    const response = await fetch(new URL("/api/info", url), { headers: { authorization: "Basic " + Buffer.from(`opencode:${reg.password}`).toString("base64") }, signal: AbortSignal.timeout(2000), redirect: "error" })
    const info = await response.json() as { version?: string }
    if (response.ok && info.version) return { detected: true, version: info.version, active: true }
  } catch { /* An offline registration is not active-host evidence. */ }
  let version: string | undefined
  if (bin) try { version = /\d+\.\d+\.\d+/.exec(run(bin, ["--version"]))?.[0] } catch { /* Report unknown compatibility. */ }
  return { detected: Boolean(bin) || existsSync(openCodeConfig()), active: false, ...(version ? { version } : {}) }
}
