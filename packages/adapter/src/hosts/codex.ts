import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs"
import { join, resolve } from "node:path"
import { randomUUID } from "node:crypto"
import { parse, stringify, type TomlTable } from "smol-toml"
import { home } from "../install/state.js"
import { findExecutable, run } from "../install/process.js"
import { edit, parseConfig, type HostConfigOptions } from "./config.js"
import type { HostEvidence } from "../install/policy.js"
import { CODEX_LATEST_TESTED } from "@masp/shared"

export const codexHome = () => process.env.CODEX_HOME ?? join(home(), ".codex")
export const codexConfig = () => join(codexHome(), "config.toml")
export const codexHooks = () => join(codexHome(), "hooks.json")
const canonical = (path: string) => {
  const result = existsSync(path) ? realpathSync.native(path) : resolve(path)
  return process.platform === "win32" ? result.toLowerCase() : result
}
export interface CodexEnrollment { id: string; home: string; sqlite: string; server: string; binary: string; hostVersion: string }
export function codexBinary(): string | undefined {
  const explicit = findExecutable("codex", process.env.CODEX_BIN)
  if (explicit) return explicit
  if (process.platform !== "win32") {
    const candidates = [
      join(home(), ".local/bin/codex"),
      ...(process.platform === "darwin" ? [join(home(), "Applications/Codex.app/Contents/Resources/codex"), "/Applications/Codex.app/Contents/Resources/codex"] : []),
    ]
    return candidates.find(file => existsSync(file) && statSync(file).isFile())
  }
  const root = join(process.env.LOCALAPPDATA ?? join(home(), "AppData/Local"), "OpenAI/Codex/bin")
  if (!existsSync(root)) return undefined
  const files = readdirSync(root).map(name => join(root, name, "codex.exe")).filter(existsSync)
  files.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
  return files[0]
}
export async function detectCodex(): Promise<HostEvidence> {
  const binary = codexBinary()
  let version: string | undefined
  if (binary) try { version = /codex-cli\s+(\S+)/.exec(run(binary, ["--version"]))?.[1] } catch { /* Report unverified version. */ }
  return { detected: Boolean(binary) || existsSync(codexHome()), active: false, ...(version ? { version } : {}) }
}
export function prepareCodex(data: string, server: string): CodexEnrollment {
  const settings = existsSync(codexConfig()) ? parse(readFileSync(codexConfig(), "utf8")) : {}
  const configuredSqlite = typeof settings.sqlite_home === "string" ? settings.sqlite_home : undefined
  const directory = canonical(codexHome()), sqlite = canonical(configuredSqlite ?? process.env.CODEX_SQLITE_HOME ?? codexHome())
  const registry = join(data, "codex/stores")
  if (existsSync(registry)) for (const name of readdirSync(registry).filter(n => /^[0-9a-f-]{36}\.json$/.test(n))) {
    const entry = JSON.parse(readFileSync(join(registry, name), "utf8")) as CodexEnrollment
    if (entry.home === directory && entry.sqlite === sqlite && entry.server === server) return { ...entry, binary: codexBinary() ?? entry.binary }
  }
  if (table(table(table(settings.mcp_servers).masp).env).MASP_CODEX_STORE) throw new Error("CODEX_STORE_ENROLLMENT_REQUIRED: recover or explicitly adopt the existing store mapping")
  const binary = codexBinary()
  if (!binary) throw new Error("Codex executable unavailable")
  // Record the engine that is installed, whatever supported version it is; the per-call metadata check is the gate.
  let hostVersion = CODEX_LATEST_TESTED
  try { hostVersion = /codex-cli\s+(\S+)/.exec(run(binary, ["--version"]))?.[1] ?? hostVersion } catch { /* keep the newest verified engine */ }
  return { id: randomUUID(), home: directory, sqlite, server, binary, hostVersion }
}

const begin = "# BEGIN MASP MANAGED MCP\n", end = "# END MASP MANAGED MCP\n"
const table = (v: unknown): TomlTable => v && typeof v === "object" && !Array.isArray(v) ? v as TomlTable : {}
export function patchCodex(text: string, options: HostConfigOptions, hooks: boolean): string {
  const store = options.codex
  if (!store) throw new Error("Codex store enrollment required")
  if (hooks) {
    let result = text.trim() ? text : "{}\n"
    const quote = (s: string) => "'" + s.replace(/'/g, "''") + "'"
    const posix = (s: string) => "'" + s.replace(/'/g, "'\\''") + "'"
    const args = [options.node, options.launcher, "codex-hook", store.id]
    const command = args.map(posix).join(" "), commandWindows = "& " + args.map(quote).join(" ")
    for (const event of ["SessionStart", "SubagentStart", "UserPromptSubmit", "Stop", "SubagentStop", "SessionEnd", "Interrupt"]) {
      const value = table(parseConfig(result).hooks)[event]
      if (value !== undefined && !Array.isArray(value)) throw new Error("Invalid Codex hook group")
      const groups = ((value ?? []) as unknown[]).flatMap(raw => {
        const group = table(raw)
        if (!Array.isArray(group.hooks)) throw new Error("Invalid Codex hook handlers")
        const kept = group.hooks.filter(h => table(h).command !== command && table(h).commandWindows !== commandWindows)
        return kept.length ? [{ ...group, hooks: kept }] : []
      })
      if (!options.remove) groups.push({ hooks: [{ type: "command", command, commandWindows, statusMessage: "MASP thread context", timeout: ["SessionEnd", "Interrupt"].includes(event) ? 3 : 15 }] })
      result = edit(result, ["hooks", event], groups.length ? groups : undefined)
    }
    return result
  }
  const doc = parse(text)
  if (Object.keys(table(doc.hooks)).some(key => key !== "state")) throw new Error("Codex inline hooks present; select one hook representation before setup")
  const old = table(table(doc.mcp_servers).masp)
  const start = text.indexOf(begin), finish = text.indexOf(end)
  if ((start < 0) !== (finish < 0) || (start >= 0 && finish < start)) throw new Error("Invalid MASP managed block")
  if (Object.keys(old).length && (start < 0 || !Array.isArray(old.args) || !old.args.includes(options.launcher))) throw new Error("Existing Codex masp entry belongs to another installation; adopt its enrollment explicitly")
  if (options.remove && start < 0) return text
  const env = { ...table(old.env) }
  delete env.CODEX_HOME; delete env.CODEX_SQLITE_HOME
  const entry = { ...old, command: options.node, args: [options.launcher, "codex-relay", store.id], startup_timeout_sec: 15, tool_timeout_sec: 600,
    env_vars: [...new Set([...(Array.isArray(old.env_vars) ? old.env_vars as string[] : []), "HOME", "USERPROFILE", "CODEX_HOME", "CODEX_SQLITE_HOME"])],
    env: { ...env, MASP_DATA_DIR: options.data, MASP_SERVER: options.server, MASP_CODEX_STORE: store.id } }
  const block = options.remove ? "" : begin + stringify({ mcp_servers: { masp: entry } }) + end
  const result = start < 0 ? text + (text.endsWith("\n") || !text ? "" : "\n") + block : text.slice(0, start) + block + text.slice(finish + end.length)
  const after = parse(result)
  // A managed marker must never swallow an unrelated table or setting.
  const without = (d: TomlTable) => { const copy = structuredClone(d); const servers = table(copy.mcp_servers); delete servers.masp; if (!Object.keys(servers).length) delete copy.mcp_servers; return copy }
  if (JSON.stringify(without(doc)) !== JSON.stringify(without(after))) throw new Error("Codex config contains unrelated data in the managed block")
  return JSON.stringify(doc) === JSON.stringify(after) ? text : result
}
