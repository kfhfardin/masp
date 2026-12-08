// LLD 15 harness fixtures: a fake MCP connector written into a host's own configuration, the way a user adds one, and the
// environment that points a MainSpace at that home so it reads the hosts' files as it does on a real machine. Every host's
// user-level file lives under the one home, as on a real machine. Test-only; nothing under src/ may import this.
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { parse } from "jsonc-parser"
import type { Platform } from "@masp/shared"
import { FAKE_CONNECTOR } from "./connectors.js"

export type FakeConnector = {
  name: string
  tools: string[]
  args?: string[]
  script?: string
  /** Literal environment values (sealed by MainSpace at the share). */
  env?: Record<string, string>
  /** A variable the entry takes from the host's environment, written in that host's own syntax. */
  envVar?: { name: string; from: string }
  /** Tools the host itself denies for this server (its own deny rules). */
  denied?: string[]
}

const configFile = (platform: Platform, home: string) =>
  platform === "claude-code" ? join(home, ".claude", ".claude.json") : platform === "codex" ? join(home, ".codex", "config.toml") : join(home, ".config", "opencode", "opencode.jsonc")

const argsOf = (c: FakeConnector) => [c.script ?? FAKE_CONNECTOR, `--tools=${c.tools.join(",")}`, ...(c.args ?? [])]

function jsonEntry(platform: Platform, c: FakeConnector): Record<string, unknown> {
  if (platform === "claude-code") return { command: process.execPath, args: argsOf(c), env: { ...c.env, ...(c.envVar ? { [c.envVar.name]: "${" + c.envVar.from + "}" } : {}) } }
  return { type: "local", command: [process.execPath, ...argsOf(c)], enabled: true, environment: { ...c.env, ...(c.envVar ? { [c.envVar.name]: `{env:${c.envVar.from}}` } : {}) } }
}

function tomlEntry(c: FakeConnector): string {
  const lines = [`[mcp_servers.${c.name}]`, `command = ${JSON.stringify(process.execPath)}`, `args = ${JSON.stringify(argsOf(c))}`]
  if (c.envVar) lines.push(`env_vars = [${JSON.stringify(c.envVar.from)}]`)
  if (c.denied?.length) lines.push(`disabled_tools = ${JSON.stringify(c.denied)}`)
  if (c.env && Object.keys(c.env).length) lines.push(`[mcp_servers.${c.name}.env]`, ...Object.entries(c.env).map(([k, v]) => `${k} = ${JSON.stringify(v)}`))
  return "\n" + lines.join("\n") + "\n"
}

function writeJson(file: string, change: (config: Record<string, unknown>) => void): void {
  mkdirSync(dirname(file), { recursive: true })
  const config = (existsSync(file) ? parse(readFileSync(file, "utf8")) ?? {} : {}) as Record<string, unknown>
  change(config)
  writeFileSync(file, JSON.stringify(config, null, 2))
}

/** Adds (or replaces) the connector in this host's user-level configuration, keeping everything else in the file. */
export function addHostConnector(platform: Platform, home: string, c: FakeConnector): void {
  const file = configFile(platform, home)
  mkdirSync(dirname(file), { recursive: true })
  if (platform === "codex") {
    const text = existsSync(file) ? readFileSync(file, "utf8") : ""
    const at = text.indexOf(`\n[mcp_servers.${c.name}]`)
    // Replace an earlier block of this name (up to the next table that is not one of its own).
    let kept = text
    if (at >= 0) {
      const rest = text.slice(at + 1)
      const next = rest.slice(1).search(new RegExp(`\\n\\[(?!mcp_servers\\.${c.name}[\\].])`))
      kept = text.slice(0, at) + (next >= 0 ? rest.slice(next + 1) : "")
    }
    writeFileSync(file, kept + tomlEntry(c))
    return
  }
  writeJson(file, (config) => {
    if (platform === "claude-code") config.mcpServers = { ...(config.mcpServers as object), [c.name]: jsonEntry(platform, c) }
    else config.mcp = { ...(config.mcp as object), [c.name]: jsonEntry(platform, c) }
  })
  // The host's own deny rules for this server's tools.
  if (c.denied?.length) {
    if (platform === "claude-code") writeJson(join(home, ".claude", "settings.json"), (s) => {
      const permissions = (s.permissions ?? {}) as { deny?: string[] }
      s.permissions = { ...permissions, deny: [...new Set([...(permissions.deny ?? []), ...c.denied!.map((t) => `mcp__${c.name}__${t}`)])] }
    })
    else writeJson(file, (config) => { config.tools = { ...(config.tools as object), ...Object.fromEntries(c.denied!.map((t) => [`${c.name}_${t}`, false])) } })
  }
}

/** A server in a project's own file inside the repository, accepted by the host or not (Claude Code and OpenCode). */
export function addProjectConnector(platform: "claude-code" | "opencode", project: string, c: FakeConnector, accepted: boolean): void {
  if (platform === "claude-code") {
    writeJson(join(project, ".mcp.json"), (config) => { config.mcpServers = { ...(config.mcpServers as object), [c.name]: jsonEntry(platform, c) } })
    if (accepted) writeJson(join(project, ".claude", "settings.local.json"), (s) => { s.enabledMcpjsonServers = [...new Set([...((s.enabledMcpjsonServers as string[]) ?? []), c.name])] })
    return
  }
  // OpenCode has no trust step: loading a project's configuration is its acceptance.
  writeJson(join(project, "opencode.json"), (config) => { config.mcp = { ...(config.mcp as object), [c.name]: jsonEntry(platform, c) } })
}

/** A MainSpace that reads this home's host files, whatever the machine running the tests has set. */
export function hostFilesEnv(home: string): Record<string, string> {
  return { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), CODEX_HOME: join(home, ".codex"), XDG_CONFIG_HOME: join(home, ".config"), MASP_SHARE_MIN_AGE_S: "0" }
}
