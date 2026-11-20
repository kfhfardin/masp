import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { parse, stringify, type TomlTable } from "smol-toml"
import { home } from "../install/state.js"
import { findExecutable, run } from "../install/process.js"
import { edit, parseConfig, type HostConfigOptions } from "./config.js"
import type { HostEvidence } from "../install/policy.js"
import { CODEX_LATEST_TESTED } from "@masp/shared"
import { canonicalPath as canonical, codexHomeDir, type CodexEnrollment } from "@masp/adapter-core"
export type { CodexEnrollment }

export const codexHome = () => codexHomeDir()
export const codexConfig = () => join(codexHome(), "config.toml")
export const codexHooks = () => join(codexHome(), "hooks.json")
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
// LLD 13 §7.2 Codex step 1 (owner decision 2026-11-19, revisiting Q8 for Codex): Codex compacts after a turn has ended once the
// context is over this share of the window, so a thread stops re-reading a nearly full conversation on every step. A top-level
// key, so its block leads the file (TOML keys after a table header belong to that table). It applies to every Codex thread on
// the machine; a value the user set themselves is left alone and nothing is written beside it.
const settingsBegin = "# BEGIN MASP MANAGED SETTINGS\n", settingsEnd = "# END MASP MANAGED SETTINGS\n"
export const CODEX_COMPACT_KEY = "model_post_turn_compact_threshold_percent"
export function patchCodexSettings(text: string, percent: number): string {
  const a = text.indexOf(settingsBegin), b = text.indexOf(settingsEnd)
  if ((a < 0) !== (b < 0) || (a >= 0 && b < a)) throw new Error("Invalid MASP managed settings block")
  const bare = a < 0 ? text : text.slice(0, a) + text.slice(b + settingsEnd.length)
  if (percent <= 0 || parse(bare)[CODEX_COMPACT_KEY] !== undefined) return bare
  return settingsBegin + CODEX_COMPACT_KEY + " = " + percent + "\n" + settingsEnd + bare
}
export function patchCodex(source: string, options: HostConfigOptions, hooks: boolean): string {
  let text = source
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
  text = patchCodexSettings(text, options.remove ? 0 : options.codexCompact ?? 0)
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
