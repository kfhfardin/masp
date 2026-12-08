import { join } from "node:path"
import { expect, it } from "vitest"
import { listable, readHostEntries, type HostFiles } from "../src/services/hostConfig.js"

const home = join("/", "home", "u")
const dir = join("/", "src", "app")
const files = (content: Record<string, string>): HostFiles => ({ home, read: (path) => content[path] })
const names = (entries: { name: string; origin: string; accepted: boolean }[]) => entries.map((e) => `${e.name}:${e.origin}:${e.accepted}`)

// LLD 15 §6.8: MainSpace reads each host's own files; an entry's origin and the host's acceptance come from there.
it("reads Claude Code's user, per-project and repository entries, the last accepted only when the host recorded it", () => {
  const f = files({
    [join(home, ".claude.json")]: JSON.stringify({
      mcpServers: { github: { command: "npx", args: ["-y", "server-github@1.0.0"] } },
      projects: { "/SRC/app/": { mcpServers: { local_db: { command: "db" } }, enabledMcpjsonServers: ["approved"] } },
    }),
    [join(dir, ".mcp.json")]: JSON.stringify({ mcpServers: { approved: { command: "a" }, pending: { command: "p" } } }),
  })
  expect(names(readHostEntries("claude-code", f, dir))).toEqual(["local_db:host_project:true", "approved:repository:true", "pending:repository:false", "github:host_user:true"])
  expect(names(readHostEntries("claude-code", f))).toEqual(["github:host_user:true"])
  // With CLAUDE_CONFIG_DIR set, Claude Code keeps .claude.json and settings.json in that directory.
  const cfg = join("/", "cfg")
  const moved: HostFiles = { home, claudeConfigDir: cfg, read: (path) => ({ [join(cfg, ".claude.json")]: JSON.stringify({ mcpServers: { moved: { command: "m" } } }) } as Record<string, string>)[path] }
  expect(names(readHostEntries("claude-code", moved))).toEqual(["moved:host_user:true"])
  // A server the user turned off is not accepted even where every project server is enabled.
  const all = files({
    [join(home, ".claude.json")]: "{}",
    [join(home, ".claude", "settings.json")]: JSON.stringify({ enableAllProjectMcpServers: true, disabledMcpjsonServers: ["pending"] }),
    [join(dir, ".mcp.json")]: JSON.stringify({ mcpServers: { approved: { command: "a" }, pending: { command: "p" } } }),
  })
  expect(names(readHostEntries("claude-code", all, dir))).toEqual(["approved:repository:true", "pending:repository:false"])
})

it("reads Codex's TOML, with a repository's entries accepted only in a trusted project", () => {
  const user = (trust: string) => `[mcp_servers.linear]\nurl = "https://mcp.linear.app/mcp"\n[mcp_servers.off]\ncommand = "x"\nenabled = false\n[projects.'${dir}']\ntrust_level = "${trust}"\n`
  const project = `[mcp_servers.repo_tool]\ncommand = "node"\nargs = ["tool.js"]\n`
  const at = (trust: string, codexHome?: string): HostFiles => ({ ...files({ [join(codexHome ?? join(home, ".codex"), "config.toml")]: user(trust), [join(dir, ".codex", "config.toml")]: project }), codexHome })
  expect(names(readHostEntries("codex", at("trusted"), dir))).toEqual(["repo_tool:repository:true", "linear:host_user:true"])
  expect(names(readHostEntries("codex", at("untrusted"), dir))).toEqual(["repo_tool:repository:false", "linear:host_user:true"])
  expect(names(readHostEntries("codex", at("trusted", join("/", "elsewhere"))))).toEqual(["linear:host_user:true"])
})

it("reads OpenCode's JSON with comments, and gives one definition one hash whatever the key order", () => {
  const f = files({
    [join(home, ".config", "opencode", "opencode.jsonc")]: `{ // user\n "mcp": { "pg": { "type": "local", "command": ["pg-mcp"], "environment": { "A": "1" } }, "gone": { "type": "local", "command": ["x"], "enabled": false } } }`,
    [join(dir, "opencode.json")]: JSON.stringify({ mcp: { pg: { environment: { A: "1" }, command: ["pg-mcp"], type: "local" } } }),
  })
  const entries = readHostEntries("opencode", f, dir)
  expect(names(entries)).toEqual(["pg:repository:true", "pg:host_user:true"])
  expect(entries[0]!.hash).toBe(entries[1]!.hash)
  expect(entries[0]!.hash).toMatch(/^[0-9a-f]{64}$/)
})

it("carries the host's own deny rules for a server's tools", () => {
  const f = files({
    [join(home, ".claude.json")]: JSON.stringify({ mcpServers: { github: { command: "gh-mcp" } } }),
    [join(home, ".claude", "settings.json")]: JSON.stringify({ permissions: { deny: ["mcp__github__delete_repository", "Bash(rm:*)"] } }),
    [join(home, ".config", "opencode", "opencode.json")]: JSON.stringify({ mcp: { pg: { type: "local", command: ["pg"] } }, tools: { pg_drop_table: false, pg_query: true } }),
  })
  expect(readHostEntries("claude-code", f).map((e) => e.denied)).toEqual([["delete_repository"]])
  expect(readHostEntries("opencode", f).map((e) => e.denied)).toEqual([["drop_table"]])
})

it("answers nothing for files that are absent or broken", () => {
  expect(readHostEntries("claude-code", files({}), dir)).toEqual([])
  expect(readHostEntries("codex", files({ [join(home, ".codex", "config.toml")]: "not = [toml" }), dir)).toEqual([])
  expect(readHostEntries("opencode", files({ [join(home, ".config", "opencode", "opencode.json")]: "[1, 2]" }))).toEqual([])
})

// The inventory lists only what could be shared: not MASP's own relay, and not a block that names no command or URL.
it("tells which entries the inventory lists", () => {
  const f = files({
    [join(home, ".claude.json")]: JSON.stringify({ mcpServers: { masp: { command: "node", args: ["relay.js"] }, github: { command: "npx" }, linear: { type: "http", url: "https://mcp.linear.app/mcp" } } }),
    [join(home, ".config", "opencode", "opencode.json")]: JSON.stringify({ mcp: { servers: { tilion: { type: "remote", url: "https://x.example/mcp" } }, pg: { type: "local", command: ["pg"] }, empty: { type: "local", command: [] } } }),
  })
  expect(readHostEntries("claude-code", f).filter(listable).map((e) => e.name)).toEqual(["github", "linear"])
  expect(readHostEntries("opencode", f).filter(listable).map((e) => e.name)).toEqual(["pg"])
})
