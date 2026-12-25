import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { parse, stringify, type TomlTable } from "smol-toml"
import { home } from "../install/state.js"
import { findExecutable, run } from "../install/process.js"
import { edit, parseConfig, type HostConfigOptions } from "./config.js"
import type { HostEvidence } from "../install/policy.js"
import { CODEX_LATEST_TESTED, codexAccepted } from "@masp/shared"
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
  const files = [...(existsSync(root) ? readdirSync(root).map(name => join(root, name, "codex.exe")).filter(existsSync) : []), ...windowsAppEngines()]
  return newestCodexEngine(files.map(file => ({ file, version: engineVersion(file) })))
}
const engineVersion = (file: string): string | undefined => { try { return /codex-cli\s+(\S+)/.exec(run(file, ["--version"], process.env, 5_000))?.[1] } catch { return undefined } }

// The Codex desktop app installed from the Microsoft Store keeps its engine in its package (observed 2026-11-24: the app's
// 0.171 engine in `<package root>\app\resources\codex.exe`, while `%LOCALAPPDATA%\OpenAI\Codex\bin` still held a 0.146 engine
// from an older app, so setup recorded that and doctor reported Codex incompatible). The packages' folders cannot be listed;
// their roots are in the user's package repository in the registry, read with the system's own reg.exe by absolute path.
const PACKAGES = String.raw`HKCU\Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\Repository\Packages`
function windowsAppEngines(): string[] {
  const reg = join(process.env.SystemRoot ?? String.raw`C:\Windows`, "System32", "reg.exe")
  if (!existsSync(reg)) return []
  try {
    const keys = run(reg, ["query", PACKAGES, "/f", "OpenAI.Codex", "/k"], process.env, 5_000).split(/\r?\n/).map(l => l.trim()).filter(l => /\\OpenAI\.Codex(Beta)?_[^\\]+$/.test(l))
    return keys.flatMap(key => {
      const folder = /PackageRootFolder\s+REG_SZ\s+(.+)$/m.exec(run(reg, ["query", key, "/v", "PackageRootFolder"], process.env, 5_000))?.[1]?.trim()
      const file = folder ? join(folder, "app", "resources", "codex.exe") : undefined
      return file && existsSync(file) ? [file] : []
    })
  } catch { return [] }
}

// The engine to record: the newest version MASP accepts; with none accepted, the newest readable one, so doctor reports what
// is installed (an update leaves the older engine where it was, so a file's date says nothing). Pure.
export function newestCodexEngine(candidates: readonly { file: string; version?: string | undefined }[]): string | undefined {
  const parts = (v: string) => { const m = /^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/.exec(v.trim()); return m ? { n: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] } : undefined }
  const newer = (a: string, b: string): number => {
    const x = parts(a), y = parts(b)
    if (!x || !y) return x ? -1 : y ? 1 : 0
    for (let i = 0; i < 3; i++) if (x.n[i] !== y.n[i]) return y.n[i]! - x.n[i]!
    if (x.pre === y.pre) return 0
    if (x.pre === undefined) return -1
    if (y.pre === undefined) return 1
    return y.pre.localeCompare(x.pre, "en", { numeric: true })
  }
  const readable = candidates.filter((c): c is { file: string; version: string } => c.version !== undefined && parts(c.version) !== undefined)
  const pool = readable.some(c => codexAccepted(c.version)) ? readable.filter(c => codexAccepted(c.version)) : readable
  return [...pool].sort((a, b) => newer(a.version, b.version))[0]?.file ?? candidates[0]?.file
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
// LLD 14 §4.3: inside MASP's own `[mcp_servers.masp]` entry only, never a host-wide setting.
export const CODEX_APPROVAL_KEY = "default_tools_approval_mode"
// Codex rewrites `config.toml` itself (a setting changed in the app, a project trusted) and re-serializes it: tables move and
// comments are dropped (observed 2026-11-19: the MCP block's BEGIN marker gone, its END marker left at the end of the file, and
// the installer refusing every upgrade). So a marker is a convenience, never the proof of what is MASP's. For this key the
// proof is the value MASP last wrote (`previous`, from the install state): a key with that value is MASP's and may be replaced
// or removed; any other value is the user's.
const withoutLines = (text: string, drop: (line: string) => boolean) => text.split("\n").filter(line => !drop(line.trim())).join("\n")
const isCompactKey = (line: string) => new RegExp("^" + CODEX_COMPACT_KEY + "\\s*=").test(line.trim())
export function patchCodexSettings(text: string, percent: number, previous?: number): string {
  const a = text.indexOf(settingsBegin), b = text.indexOf(settingsEnd)
  let bare: string
  if (a >= 0 && b > a) {
    // Only MASP's own key line leaves with the markers. Codex re-serializes the file and may put the user's own settings, or
    // whole tables, between them (a key the user set in the app lands after the last top-level key): those stay where they are.
    const mine = (line: string) => isCompactKey(line) && (previous === undefined || parse(line.trim())[CODEX_COMPACT_KEY] === previous)
    const inner = text.slice(a + settingsBegin.length, b).split("\n").filter(line => !mine(line)).join("\n")
    bare = text.slice(0, a) + inner + text.slice(b + settingsEnd.length)
  } else bare = withoutLines(text, l => l === settingsBegin.trim() || l === settingsEnd.trim())
  const own = parse(bare)[CODEX_COMPACT_KEY]
  if (own !== undefined && own !== previous) return bare
  // Left bare by a Codex rewrite: the first such line is the top-level key (a table could not hold it before any header).
  if (own !== undefined) { let done = false; bare = withoutLines(bare, l => !done && new RegExp("^" + CODEX_COMPACT_KEY + "\\s*=").test(l) && (done = true)) }
  return percent <= 0 ? bare : settingsBegin + CODEX_COMPACT_KEY + " = " + percent + "\n" + settingsEnd + bare
}
// The `[mcp_servers.masp]` tables taken out by their headers, with any stray marker line: used when the markers no longer
// enclose the entry. The caller checks that nothing else changed.
function withoutMaspEntry(text: string): string {
  let inside = false
  return text.split("\n").filter(line => {
    const t = line.trim()
    if (t === begin.trim() || t === end.trim()) return false
    const header = /^\[\[?\s*([^\]]+?)\s*\]\]?\s*(#.*)?$/.exec(t)?.[1]
    if (header !== undefined) inside = header === "mcp_servers.masp" || header.startsWith("mcp_servers.masp.")
    return !inside
  }).join("\n")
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
    // LLD 16 §19: PostToolUse is the hook inside a turn. Codex waits for it on every tool call, and it does one thing: asks
    // whether the thread is owed a hand-in. It runs only once its user has trusted it, like the others.
    // LLD 17 §10: PreToolUse is the check of rules and skills before a tool call. It is a new MASP command, so it joins the
    // one approval group (`masp-adapter approve-hooks`); until its user says yes the check runs in PostToolUse instead.
    for (const event of ["SessionStart", "SubagentStart", "UserPromptSubmit", "Stop", "SubagentStop", "SessionEnd", "Interrupt", "PostToolUse", "PreToolUse"]) {
      const value = table(parseConfig(result).hooks)[event]
      if (value !== undefined && !Array.isArray(value)) throw new Error("Invalid Codex hook group")
      const groups = ((value ?? []) as unknown[]).flatMap(raw => {
        const group = table(raw)
        if (!Array.isArray(group.hooks)) throw new Error("Invalid Codex hook handlers")
        const kept = group.hooks.filter(h => table(h).command !== command && table(h).commandWindows !== commandWindows)
        return kept.length ? [{ ...group, hooks: kept }] : []
      })
      if (!options.remove) groups.push({ hooks: [{ type: "command", command, commandWindows, statusMessage: event === "PostToolUse" ? "MASP hand-in" : event === "PreToolUse" ? "MASP rules and skills" : "MASP thread context", timeout: ["SessionEnd", "Interrupt"].includes(event) ? 3 : event === "PostToolUse" || event === "PreToolUse" ? 5 : 15 }] })
      result = edit(result, ["hooks", event], groups.length ? groups : undefined)
    }
    return result
  }
  text = patchCodexSettings(text, options.remove ? 0 : options.codexCompact ?? 0, options.codexCompactPrevious)
  // The settings step may change MASP's one key and nothing else; checked against the file as it was read, not as patched.
  const withoutKey = (d: TomlTable) => { const copy = structuredClone(d); delete copy[CODEX_COMPACT_KEY]; return copy }
  if (JSON.stringify(withoutKey(parse(source))) !== JSON.stringify(withoutKey(parse(text)))) throw new Error("Codex config contains unrelated data in the managed settings block")
  const doc = parse(text)
  if (Object.keys(table(doc.hooks)).some(key => key !== "state")) throw new Error("Codex inline hooks present; select one hook representation before setup")
  const old = table(table(doc.mcp_servers).masp)
  // The entry is this installation's when it runs this installation's launcher; the markers do not decide it (Codex drops them).
  const ours = Array.isArray(old.args) && old.args.includes(options.launcher)
  if (Object.keys(old).length && !ours) throw new Error("Existing Codex masp entry belongs to another installation; adopt its enrollment explicitly")
  let start = text.indexOf(begin), finish = text.indexOf(end)
  // Enclosed only when every table of the entry is inside the markers: a `[mcp_servers.masp.tools.*]` table the user (or Codex,
  // re-serializing) placed outside would otherwise be written a second time inside them.
  const outside = start >= 0 && finish > start ? text.slice(0, start) + text.slice(finish + end.length) : text
  const enclosed = start >= 0 && finish > start && (!Object.keys(old).length || text.slice(start, finish).includes("[mcp_servers.masp]")) && !/^\s*\[\s*mcp_servers\.masp[.\]]/m.test(outside)
  if (!enclosed && (start >= 0 || finish >= 0 || Object.keys(old).length)) { text = withoutMaspEntry(text); start = finish = -1 }
  if (options.remove && start < 0) {
    if (JSON.stringify(withoutMasp(doc)) !== JSON.stringify(withoutMasp(parse(text)))) throw new Error("Codex config could not be separated from the MASP entry")
    return text
  }
  const env = { ...table(old.env) }
  delete env.CODEX_HOME; delete env.CODEX_SQLITE_HOME
  const entry: TomlTable = { ...old, command: options.node, args: [options.launcher, "codex-relay", store.id], startup_timeout_sec: 15, tool_timeout_sec: 600,
    env_vars: [...new Set([...(Array.isArray(old.env_vars) ? old.env_vars as string[] : []), "HOME", "USERPROFILE", "CODEX_HOME", "CODEX_SQLITE_HOME"])],
    env: { ...env, MASP_DATA_DIR: options.data, MASP_SERVER: options.server, MASP_CODEX_STORE: store.id } }
  // LLD 14 §4.3 (spike S2, engines 0.166 and 0.171): "approve" lets every MASP tool run with no Codex tool prompt under each
  // approval policy, `never` included; MASP's own form for joining and secrets still appears. Other values change nothing.
  // A value the user set is theirs and stays; a per-tool `approval_mode` (the user's refusal) still wins over it.
  if (options.permissions === "standing" && entry[CODEX_APPROVAL_KEY] === undefined) entry[CODEX_APPROVAL_KEY] = "approve"
  if (options.permissions !== "standing" && options.codexApprovalPrevious && entry[CODEX_APPROVAL_KEY] === "approve") delete entry[CODEX_APPROVAL_KEY]
  const block = options.remove ? "" : begin + stringify({ mcp_servers: { masp: entry } }) + end
  const result = start < 0 ? text + (text.endsWith("\n") || !text ? "" : "\n") + block : text.slice(0, start) + block + text.slice(finish + end.length)
  const after = parse(result)
  // Neither a managed marker nor taking the entry out by its headers may swallow or change an unrelated table or setting.
  if (JSON.stringify(withoutMasp(doc)) !== JSON.stringify(withoutMasp(after))) throw new Error("Codex config contains unrelated data in the managed block")
  return JSON.stringify(doc) === JSON.stringify(after) && enclosed ? text : result
}
const withoutMasp = (d: TomlTable) => { const copy = structuredClone(d); const servers = table(copy.mcp_servers); delete servers.masp; if (!Object.keys(servers).length) delete copy.mcp_servers; return copy }
