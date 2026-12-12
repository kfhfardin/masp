import Database from "better-sqlite3"
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { parse as parseJsonc } from "jsonc-parser"
import { parse as parseToml } from "smol-toml"
import { connectorName, type Platform } from "@masp/shared"
import { sha256hex } from "../crypto.js"
import type { ConnectorOrigin, Repository } from "../db/repository.js"
import { canonicalJson } from "./connectors.js"

// LLD 15 §6.8: MainSpace's own inventory of what each host has. MainSpace reads the hosts' configuration files itself;
// nothing an adapter or an Agent sends can add to it. A share names an entry and MainSpace reads it here.

export type HostEntry = {
  platform: Platform
  /** The file the entry is in; for Claude Code's per-project entries, the file and the project. */
  file: string
  /** The entry's name as the host writes it. */
  name: string
  origin: ConnectorOrigin
  /** Whether the host has accepted and loads it: always for the user's own entries, the host's own record for a repository's. */
  accepted: boolean
  entry: unknown
  /** Tools the host's own deny rules refuse for this server (Claude Code `permissions.deny`, OpenCode `tools: { name_tool: false }`; Codex's `disabled_tools` is in the entry). */
  denied: string[]
  hash: string
}

/** Where the hosts keep their files, and how to read one. `read` answers undefined for a file that is absent or unreadable. */
export type HostFiles = {
  home: string
  codexHome?: string | undefined
  /** Claude Code's `CLAUDE_CONFIG_DIR`: when set, `.claude.json` and `settings.json` are in it. */
  claudeConfigDir?: string | undefined
  /** `XDG_DATA_HOME`: OpenCode keeps its MCP sign-ins under it (`opencode/mcp-auth.json`); `~/.local/share` when unset. */
  dataHome?: string | undefined
  /** The `value` of every row of the `credential` table of an OpenCode database (2.x keeps its sign-ins there); none when absent or unreadable. */
  credentials?: ((database: string) => string[]) | undefined
  read: (path: string) => string | undefined
  /** Replaces a host's file whole (a renewed sign-in handed back, §6.6). Absent in tests that never write. */
  write?: ((path: string, text: string) => void) | undefined
}

export const localHostFiles = (env: NodeJS.ProcessEnv = process.env): HostFiles => ({
  home: homedir(),
  codexHome: env.CODEX_HOME || undefined,
  claudeConfigDir: env.CLAUDE_CONFIG_DIR || undefined,
  dataHome: env.XDG_DATA_HOME || undefined,
  credentials: (database) => {
    if (!existsSync(database)) return []
    try {
      const db = new Database(database, { readonly: true, fileMustExist: true, timeout: 1000 })
      try { return (db.prepare("SELECT value FROM credential").all() as { value: unknown }[]).flatMap((r) => (typeof r.value === "string" ? [r.value] : [])) } finally { db.close() }
    } catch { return [] }
  },
  read: (path) => {
    try { return existsSync(path) ? readFileSync(path, "utf8") : undefined } catch { return undefined }
  },
  write: (path, text) => {
    const temp = `${path}.masp-${process.pid}.tmp`
    writeFileSync(temp, text, { mode: 0o600 })
    renameSync(temp, path)
  },
})

const record = (value: unknown): Record<string, unknown> => (value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {})
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [])
const samePath = (a: string, b: string): boolean => {
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase()
  return norm(a) === norm(b)
}

function json(files: HostFiles, path: string): Record<string, unknown> {
  const text = files.read(path)
  if (text === undefined) return {}
  try { return record(parseJsonc(text)) } catch { return {} }
}

function toml(files: HostFiles, path: string): Record<string, unknown> {
  const text = files.read(path)
  if (text === undefined) return {}
  try { return record(parseToml(text)) } catch { return {} }
}

/** The settings of the project entry a host keeps for one directory, matched whatever the slashes or case. */
function projectOf(projects: unknown, directory: string): Record<string, unknown> {
  const all = record(projects)
  const key = Object.keys(all).find((k) => samePath(k, directory))
  return key === undefined ? {} : record(all[key])
}

/** The user-level configuration file of each host: the one whose absence means MainSpace cannot see that host. */
export function hostUserFile(platform: Platform, files: HostFiles): string {
  if (platform === "claude-code") return join(files.claudeConfigDir ?? files.home, ".claude.json")
  if (platform === "codex") return join(files.codexHome ?? join(files.home, ".codex"), "config.toml")
  const dir = join(files.home, ".config", "opencode")
  return ["opencode.jsonc", "opencode.json", "config.json"].map((f) => join(dir, f)).find((p) => files.read(p) !== undefined) ?? join(dir, "opencode.json")
}

/**
 * LLD 15 §6.8: every MCP entry one host has, for the user and, when a directory is given, for that project, each with
 * its origin and whether the host has accepted it. Narrowest first: a project's own entry before the user's.
 */
export function readHostEntries(platform: Platform, files: HostFiles, directory?: string): HostEntry[] {
  const out: HostEntry[] = []
  // LLD 15 §8.1: the host's own limits travel. Deny rules naming one tool of a server, by server name.
  const deny = new Map<string, Set<string>>()
  const denyTool = (server: string, tool: string) => { if (tool && tool !== "*") deny.set(server, (deny.get(server) ?? new Set()).add(tool)) }
  const add = (file: string, origin: ConnectorOrigin, servers: unknown, accepted: (name: string) => boolean) => {
    for (const [name, entry] of Object.entries(record(servers))) {
      const raw = record(entry)
      if (raw.enabled === false || raw.disabled === true) continue
      out.push({ platform, file, name, origin, accepted: accepted(name), entry, hash: sha256hex(canonicalJson(entry)), denied: [] })
    }
  }
  const userFile = hostUserFile(platform, files)

  if (platform === "claude-code") {
    const user = json(files, userFile)
    const userSettings = json(files, join(files.claudeConfigDir ?? join(files.home, ".claude"), "settings.json"))
    const denyFrom = (s: Record<string, unknown>) => { for (const rule of strings(record(s.permissions).deny)) { const m = /^mcp__([^_]+(?:_[^_]+)*?)__(.+)$/.exec(rule); if (m) denyTool(m[1]!, m[2]!) } }
    denyFrom(userSettings)
    if (directory !== undefined) {
      const project = projectOf(user.projects, directory)
      denyFrom(json(files, join(directory, ".claude", "settings.local.json")))
      denyFrom(json(files, join(directory, ".claude", "settings.json")))
      add(`${userFile}#${directory.replace(/\\/g, "/")}`, "host_project", project.mcpServers, () => true)
      // A repository's .mcp.json is loaded only once the user approved that server: Claude Code records it per project
      // or in a settings file.
      const settings = [project, userSettings, json(files, join(directory, ".claude", "settings.local.json"))]
      const enabled = new Set(settings.flatMap((s) => strings(s.enabledMcpjsonServers)))
      const disabled = new Set(settings.flatMap((s) => strings(s.disabledMcpjsonServers)))
      const every = settings.some((s) => s.enableAllProjectMcpServers === true)
      const file = join(directory, ".mcp.json")
      add(file, "repository", json(files, file).mcpServers, (name) => !disabled.has(name) && (every || enabled.has(name)))
    }
    add(userFile, "host_user", user.mcpServers, () => true)
  } else if (platform === "codex") {
    const user = toml(files, userFile)
    if (directory !== undefined) {
      const trusted = projectOf(user.projects, directory).trust_level === "trusted"
      const file = join(directory, ".codex", "config.toml")
      add(file, "repository", toml(files, file).mcp_servers, () => trusted)
    }
    add(userFile, "host_user", user.mcp_servers, () => true)
  } else {
    // OpenCode names a server's tool `<server>_<tool>` in its `tools` switches.
    const denyOpenCode = (config: Record<string, unknown>) => {
      for (const [key, on] of Object.entries(record(config.tools))) {
        if (on !== false) continue
        const server = Object.keys(record(config.mcp)).find((s) => key.startsWith(s + "_"))
        if (server) denyTool(server, key.slice(server.length + 1))
      }
    }
    if (directory !== undefined) {
      // OpenCode has no trust step: loading a project's configuration is its acceptance.
      for (const file of [join(directory, ".opencode", "opencode.jsonc"), join(directory, ".opencode", "opencode.json"), join(directory, "opencode.jsonc"), join(directory, "opencode.json")]) {
        const config = json(files, file)
        add(file, "repository", config.mcp, () => true)
        denyOpenCode(config)
      }
    }
    const config = json(files, userFile)
    add(userFile, "host_user", config.mcp, () => true)
    denyOpenCode(config)
  }
  for (const e of out) e.denied = [...(deny.get(e.name) ?? [])].sort()
  return out
}

/**
 * A whole sign-in a host holds for one MCP server: the access token, the refresh token and the client registration it
 * was issued under, and where the host keeps it (to hand a renewed one back). Times are unix ms.
 */
export type HostSignIn = {
  accessToken: string
  expiresAt: number | undefined
  refreshToken: string | undefined
  clientId: string | undefined
  clientSecret: string | undefined
  /** The authorization server the host found for this server, when it recorded one. */
  authServer: string | undefined
  from: { platform: Platform; file: string; key: string }
}
/** A sign-in with less than this left is treated as run out. */
export const SIGN_IN_MARGIN_MS = 60_000

// A token is only ever matched to the exact URL it was issued for (scheme, host, port, path, query), over HTTPS, or over
// HTTP to this machine itself. Never by an entry's name (§6.6).
export const signInUrl = (url: string): string | undefined => {
  try {
    const u = new URL(url)
    const local = u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]"
    return u.protocol === "https:" || (u.protocol === "http:" && local) ? u.toString() : undefined
  } catch { return undefined }
}
const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined)
const time = (value: unknown, unit = 1): number | undefined => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value * unit) : undefined)
const claudeStore = (files: HostFiles) => join(files.claudeConfigDir ?? join(files.home, ".claude"), ".credentials.json")
const codexStore = (files: HostFiles) => join(files.codexHome ?? join(files.home, ".codex"), ".credentials.json")
const openCodeData = (files: HostFiles) => join(files.dataHome ?? join(files.home, ".local", "share"), "opencode")

/**
 * LLD 15 §6.6, spike S10: every sign-in a host holds for exactly this URL, read from the host's own file store as the same
 * user, with no prompt, whether or not its access token has run out (its refresh token may still be good). Claude Code:
 * `mcpOAuth` in `.credentials.json`. Codex: `.credentials.json` in its home, its file store (`mcp_oauth_credentials_store
 * = "file"`; by default Codex keeps a sign-in in the system keyring, which is not read). OpenCode 2.x: the `credential`
 * table of `opencode.db` in its data folder; before that, `mcp-auth.json` there. A store kept in a system keychain is
 * never read, because that could prompt the user. Pure but for `files`.
 */
export function readHostSignIns(platform: Platform, files: HostFiles, url: string): HostSignIn[] {
  const wanted = signInUrl(url)
  if (wanted === undefined) return []
  const found: HostSignIn[] = []
  const take = (at: unknown, file: string, key: string, s: { access: unknown; expiresAt: number | undefined; refresh: unknown; clientId: unknown; clientSecret: unknown; authServer: unknown }) => {
    const token = text(s.access), where = text(at)
    if (token && where && signInUrl(where) === wanted)
      found.push({ accessToken: token, expiresAt: s.expiresAt, refreshToken: text(s.refresh), clientId: text(s.clientId), clientSecret: text(s.clientSecret), authServer: text(s.authServer), from: { platform, file, key } })
  }
  if (platform === "claude-code") {
    const file = claudeStore(files)
    for (const [key, raw] of Object.entries(record(json(files, file).mcpOAuth))) {
      const e = record(raw)
      take(e.serverUrl, file, key, { access: e.accessToken, expiresAt: time(e.expiresAt), refresh: e.refreshToken, clientId: e.clientId, clientSecret: e.clientSecret, authServer: record(e.discoveryState).authorizationServerUrl })
    }
  } else if (platform === "codex") {
    const file = codexStore(files)
    for (const [key, raw] of Object.entries(json(files, file))) {
      const e = record(raw)
      take(e.server_url, file, key, { access: e.access_token, expiresAt: time(e.expires_at), refresh: e.refresh_token, clientId: e.client_id, clientSecret: undefined, authServer: e.issuer })
    }
  } else {
    const data = openCodeData(files)
    for (const value of files.credentials?.(join(data, "opencode.db")) ?? []) {
      let e: Record<string, unknown>
      try { e = record(JSON.parse(value)) } catch { continue }
      const meta = record(e.metadata), client = record(meta.client)
      if (e.type === "oauth") take(meta.serverUrl, join(data, "opencode.db"), "", { access: e.access, expiresAt: time(e.expires), refresh: e.refresh, clientId: client.clientId ?? client.client_id, clientSecret: client.clientSecret ?? client.client_secret, authServer: meta.issuer })
    }
    const file = join(data, "mcp-auth.json")
    for (const [key, raw] of Object.entries(json(files, file))) {
      const e = record(raw), tokens = record(e.tokens), client = record(e.clientInfo)
      take(e.serverUrl, file, key, { access: tokens.accessToken, expiresAt: time(tokens.expiresAt, 1000), refresh: tokens.refreshToken, clientId: client.clientId, clientSecret: client.clientSecret, authServer: undefined })
    }
  }
  return found
}

/**
 * §6.6: hands a sign-in MainSpace renewed back to the host it came from, so the host keeps working when the service
 * rotates refresh tokens. Only when the host's entry still holds the refresh token MainSpace used: a host that renewed in
 * the meantime keeps its own. OpenCode's database is never written. True when written.
 */
export function writeHostSignIn(files: HostFiles, from: HostSignIn["from"], usedRefresh: string, next: { accessToken: string; refreshToken: string; expiresAt: number | undefined }): boolean {
  if (!files.write || from.file.endsWith(".db")) return false
  const text = files.read(from.file)
  if (text === undefined) return false
  let store: Record<string, unknown>
  try { store = record(JSON.parse(text)) } catch { return false }
  const holder = from.platform === "claude-code" ? record(store.mcpOAuth) : store
  const e = record(holder[from.key])
  if (from.platform === "claude-code") {
    if (e.refreshToken !== usedRefresh) return false
    holder[from.key] = { ...e, accessToken: next.accessToken, refreshToken: next.refreshToken, ...(next.expiresAt ? { expiresAt: next.expiresAt } : {}) }
    store.mcpOAuth = holder
  } else if (from.platform === "codex") {
    if (e.refresh_token !== usedRefresh) return false
    holder[from.key] = { ...e, access_token: next.accessToken, refresh_token: next.refreshToken, ...(next.expiresAt ? { expires_at: next.expiresAt } : {}) }
  } else {
    const tokens = record(e.tokens)
    if (tokens.refreshToken !== usedRefresh) return false
    holder[from.key] = { ...e, tokens: { ...tokens, accessToken: next.accessToken, refreshToken: next.refreshToken, ...(next.expiresAt ? { expiresAt: next.expiresAt / 1000 } : {}) } }
  }
  try { files.write(from.file, JSON.stringify(store, null, 2)); return true } catch { return false }
}

/**
 * Whether an entry can ever be shared, so whether the inventory lists it: its name converts to a connector name (not a
 * reserved one, such as MASP's own relay) and it names a command or a URL. Pure.
 */
export function listable(entry: Pick<HostEntry, "name" | "entry">): boolean {
  const raw = record(entry.entry)
  const has = (v: unknown) => (typeof v === "string" && v.trim() !== "") || (Array.isArray(v) && v.length > 0)
  return connectorName(entry.name) !== undefined && (has(raw.command) || has(raw.url))
}

export class HostConfigReader {
  constructor(private readonly repo: Repository, private readonly files: HostFiles, private readonly now: () => number) {}

  /** The entries of this host an Agent in this folder could share now: listable and accepted by the host. */
  shareable(platform: Platform, directory: string): HostEntry[] {
    return readHostEntries(platform, this.files, directory).filter((e) => e.accepted && listable(e))
  }

  /** Whether MainSpace can read this host's files at all (it cannot in the container image). */
  readable(platform: Platform): boolean {
    return this.files.read(hostUserFile(platform, this.files)) !== undefined
  }

  /** Records what the hosts have now: at start, every five minutes, and at each share. Returns how many entries it saw. */
  scan(platforms: readonly Platform[], directories: readonly string[] = []): number {
    const at = this.now()
    let seen = 0
    this.repo.transaction(() => {
      for (const platform of platforms) {
        const entries = [...readHostEntries(platform, this.files), ...directories.flatMap((d) => readHostEntries(platform, this.files, d).filter((e) => e.origin !== "host_user"))]
        for (const e of entries.filter(listable)) {
          this.repo.seeHostEntry({ platform, file: e.file, name: e.name, definition_hash: e.hash, accepted: e.accepted ? 1 : 0 }, at)
          seen++
        }
      }
    })
    return seen
  }

  /**
   * For the inventory: each host's own user file, and the listable entries it holds now as "platform
file
name". A row
   * of such a file that is not among them was removed, renamed or cannot be shared, and is not listed.
   */
  current(platforms: readonly Platform[]): { files: Set<string>; entries: Set<string> } {
    const files = new Set<string>(), entries = new Set<string>()
    for (const platform of platforms) {
      const file = hostUserFile(platform, this.files)
      if (this.files.read(file) === undefined) continue
      files.add(platform + "\n" + file)
      for (const e of readHostEntries(platform, this.files).filter(listable)) entries.add([platform, e.file, e.name].join("\n"))
    }
    return { files, entries }
  }

  /**
   * §6.6: the sign-ins these hosts hold for exactly this URL, the longest-lived first. Read only for a connector that is
   * being shared or is shared; never in the background.
   */
  signIns(platforms: readonly Platform[], url: string): HostSignIn[] {
    return platforms.flatMap((p) => readHostSignIns(p, this.files, url)).sort((a, b) => (b.expiresAt ?? Infinity) - (a.expiresAt ?? Infinity))
  }

  /** §6.6: hands a renewed sign-in back to the host it came from (see writeHostSignIn). */
  handBack(from: HostSignIn["from"], usedRefresh: string, next: { accessToken: string; refreshToken: string; expiresAt: number | undefined }): boolean {
    return writeHostSignIn(this.files, from, usedRefresh, next)
  }

  /**
   * The entry a share names, in the sharing Agent's host and project, with when MainSpace first saw exactly this
   * definition. The name is the host's own or its converted form. Undefined: the host has no such entry.
   */
  find(platform: Platform, directory: string | undefined, name: string): (HostEntry & { firstSeenAt: number }) | undefined {
    const entry = readHostEntries(platform, this.files, directory).find((e) => e.name === name || connectorName(e.name) === name)
    if (!entry) return undefined
    const at = this.now()
    this.repo.seeHostEntry({ platform, file: entry.file, name: entry.name, definition_hash: entry.hash, accepted: entry.accepted ? 1 : 0 }, at)
    return { ...entry, firstSeenAt: this.repo.getHostEntry(platform, entry.file, entry.name, entry.hash)?.first_seen_at ?? at }
  }
}
