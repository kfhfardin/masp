import { describe, expect, it } from "vitest"
import { parseConfig, patchHostConfig } from "../src/hosts/config.js"

const options = { data: "/user/custom-masp", server: "http://127.0.0.1:8787", plugin: "/runtime/adapter/opencode", launcher: "/user/custom-masp/runtime/adapter-launcher.cjs", node: "/bin/node", transport: "relay" as const }

describe("patchHostConfig", () => {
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
