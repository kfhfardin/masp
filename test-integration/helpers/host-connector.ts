// LLD 15 harness fixtures: a fake MCP connector written into one harness's own host configuration, the way a user adds
// one, and the environment that points a MainSpace at that home so it reads the hosts' files as it does on a real
// machine. Test-only; nothing under src/ may import this.
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { parse } from "jsonc-parser"
import type { Platform } from "@masp/shared"
import { FAKE_CONNECTOR } from "./connectors.js"

export type FakeConnector = { name: string; tools: string[]; args?: string[]; script?: string }

const configFile = (platform: Platform, home: string) =>
  platform === "claude-code" ? join(home, ".claude", ".claude.json") : platform === "codex" ? join(home, ".codex", "config.toml") : join(home, ".config", "opencode", "opencode.jsonc")

/** Adds the connector to this host's user-level configuration, keeping everything else in the file. Idempotent. */
export function addHostConnector(platform: Platform, home: string, c: FakeConnector): void {
  const file = configFile(platform, home)
  mkdirSync(dirname(file), { recursive: true })
  const args = [c.script ?? FAKE_CONNECTOR, `--tools=${c.tools.join(",")}`, ...(c.args ?? [])]
  const text = existsSync(file) ? readFileSync(file, "utf8") : ""
  if (platform === "codex") {
    if (text.includes(`[mcp_servers.${c.name}]`)) return
    appendFileSync(file, `\n[mcp_servers.${c.name}]\ncommand = ${JSON.stringify(process.execPath)}\nargs = ${JSON.stringify(args)}\n`)
    return
  }
  const config = (text ? parse(text) : {}) as Record<string, Record<string, unknown> | undefined>
  if (platform === "claude-code") config.mcpServers = { ...config.mcpServers, [c.name]: { command: process.execPath, args, env: {} } }
  else config.mcp = { ...config.mcp, [c.name]: { type: "local", command: [process.execPath, ...args], enabled: true } }
  writeFileSync(file, JSON.stringify(config, null, 2))
}

/** A MainSpace that reads this home's host files, whatever the machine running the tests has set. */
export function hostFilesEnv(home: string): Record<string, string> {
  return { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), CODEX_HOME: join(home, ".codex"), XDG_CONFIG_HOME: join(home, ".config"), MASP_SHARE_MIN_AGE_S: "0" }
}
