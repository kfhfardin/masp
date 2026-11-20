import { describe, expect, it } from "vitest"
import { parseConfig, patchHostConfig } from "../src/hosts/config.js"
import { parse as parseToml } from "smol-toml"

const options = { data: "/user/custom-masp", server: "http://127.0.0.1:8787", plugin: "/runtime/adapter/opencode", launcher: "/user/custom-masp/runtime/adapter-launcher.cjs", node: "/bin/node", transport: "relay" as const }

describe("patchHostConfig", () => {
  it("preserves differently cased foreign paths on case-sensitive hosts", () => {
    const foreignPlugin = options.plugin.replace("runtime", "Runtime")
    const foreignHook = options.launcher.replace("custom-masp", "Custom-masp")
    const plugin = patchHostConfig("opencode", JSON.stringify({ plugins: [foreignPlugin] }), options)
    const hooks = patchHostConfig("claude-code", JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: options.node, args: [foreignHook] }] }] } }), options)
    expect(plugin.includes(foreignPlugin)).toBe(process.platform !== "win32")
    expect(hooks.includes(foreignHook)).toBe(process.platform !== "win32")
  })
  it("preserves Codex TOML, explicit disable and foreign hooks without duplicating owned handlers", () => {
    const opts = { ...options, codex: { id: "01900000-0000-7000-8000-000000000003", home: "/user/.codex", sqlite: "/user/.codex", server: options.server, binary: "/bin/codex", hostVersion: "0.165.0-alpha.1.2" } }
    const source = '# keep comment\nmodel = "chosen"\n[mcp_servers.foreign]\ncommand = "foreign"\n'
    const configured = patchHostConfig("codex", source, opts)
    expect(configured.startsWith(source)).toBe(true)
    expect(patchHostConfig("codex", configured, opts)).toBe(configured)
    const disabled = configured.replace('[mcp_servers.masp]', '[mcp_servers.masp]\nenabled = false')
    expect(patchHostConfig("codex", disabled, opts)).toContain("enabled = false")
    const hooks = '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"foreign","statusMessage":"MASP thread context"}]}]}}'
    const configuredHooks = patchHostConfig("codex", hooks, opts, "hooks")
    expect(patchHostConfig("codex", configuredHooks, opts, "hooks")).toBe(configuredHooks)
    expect(patchHostConfig("codex", configuredHooks, { ...opts, remove: true }, "hooks")).toContain('"command": "foreign"')
    expect(() => patchHostConfig("codex", '[mcp_servers.masp]\ncommand="elsewhere"', opts)).toThrow("another installation")
  })
  // LLD 13 §7.2: Codex's post-turn compaction share, a top-level key in its own block at the head of the file.
  it("sets Codex's post-turn compaction share once, at the head of the file, and never over the user's own value", () => {
    const opts = { ...options, codexCompact: 50, codex: { id: "01900000-0000-7000-8000-000000000003", home: "/user/.codex", sqlite: "/user/.codex", server: options.server, binary: "/bin/codex", hostVersion: "0.167.0" } }
    const source = '# keep comment\nmodel = "chosen"\n[mcp_servers.foreign]\ncommand = "foreign"\n'
    const configured = patchHostConfig("codex", source, opts)
    expect(configured.startsWith("# BEGIN MASP MANAGED SETTINGS\nmodel_post_turn_compact_threshold_percent = 50\n# END MASP MANAGED SETTINGS\n" + source)).toBe(true)
    expect(parseToml(configured)).toMatchObject({ model: "chosen", model_post_turn_compact_threshold_percent: 50, mcp_servers: { foreign: { command: "foreign" }, masp: {} } })
    expect(patchHostConfig("codex", configured, opts)).toBe(configured)
    // Another share replaces it; off and uninstall take the block away and leave the rest as it was.
    expect(patchHostConfig("codex", configured, { ...opts, codexCompact: 35 })).toContain("model_post_turn_compact_threshold_percent = 35\n")
    expect(patchHostConfig("codex", configured, { ...opts, codexCompact: 0 })).not.toContain("MASP MANAGED SETTINGS")
    expect(patchHostConfig("codex", configured, { ...opts, remove: true })).toBe(source)
    // The user's own value stands and nothing is written beside it.
    const own = "model_post_turn_compact_threshold_percent = 80\n" + source
    const kept = patchHostConfig("codex", own, opts)
    expect(kept.startsWith(own)).toBe(true)
    expect(kept).not.toContain("MASP MANAGED SETTINGS")
  })
  it("does not change colon spacing on a repeated fresh installation", () => {
    for (const platform of ["opencode", "claude-code"] as const) {
      const source = platform === "opencode" ? '{\n// keep me\n"plugins":[]\n}\n' : '{"env":{"FOREIGN":"keep me"},"hooks":{}}\n'
      const configured = patchHostConfig(platform, source, options)
      expect(patchHostConfig(platform, configured, options)).toBe(configured)
    }
  })
  it("consolidates owned plugin duplicates without discarding user options or foreign configuration", () => {
    const before = '{\n// user comment\n"plugins":[{"package":"@kfhfardin/opencode-masp","options":{"roster":{"enabled":false}}},"/user/custom-masp/opencode","foreign-plugin"],"theme":"dark"}'
    const result = patchHostConfig("opencode", before, options)
    expect(result).toContain("// user comment")
    expect(parseConfig(result)).toEqual({ plugins: ["foreign-plugin", { package: options.plugin, options: { roster: { enabled: false }, server: options.server, dataDir: options.data } }], theme: "dark" })
    expect(patchHostConfig("opencode", result, options)).toBe(result)
  })
  it("preserves foreign hooks, removes only owned hooks, and remains idempotent", () => {
    const before = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "foreign" }, { type: "command", command: "/bin/node", args: ["/user/custom-masp/claude-code/hook.js"] }] }] }, permissions: { allow: ["Read"] } })
    const configured = patchHostConfig("claude-code", before, options)
    expect(configured).toContain("foreign")
    expect(configured).not.toContain("claude-code/hook.js")
    expect(patchHostConfig("claude-code", configured, options)).toBe(configured)
    const removed = patchHostConfig("claude-code", configured, { ...options, remove: true })
    expect(removed).toContain("foreign")
    expect(removed).not.toContain("adapter-launcher")
    expect(parseConfig(removed).permissions).toEqual({ allow: ["Read"] })
  })
  it("migrates the same-origin MCP entry but refuses an unrelated endpoint", () => {
    const before = JSON.stringify({ mcpServers: { masp: { type: "http", url: options.server + "/mcp" }, other: { command: "other" } } })
    const result = patchHostConfig("claude-code", before, options, "mcp")
    expect(result).toContain("stdio")
    expect(result).toContain('"other"')
    expect(() => patchHostConfig("claude-code", before.replace("8787", "9999"), options, "mcp")).toThrow("elsewhere")
    expect(() => patchHostConfig("opencode", "{broken", options)).toThrow("Invalid")
  })
})
