import { expect, it } from "vitest"
import { ConnectorDefinition, connectorName, connectorParts, normalizeEntry } from "../src/connector.js"

it("turns each host's own entry into the one contract, with every credential taken out as a slot", () => {
  const claude = normalizeEntry("claude-code", { command: "npx", args: ["-y", "@modelcontextprotocol/server-github@2025.4.8"], env: { GITHUB_PERSONAL_ACCESS_TOKEN: "${GH_TOKEN}" } })
  const codex = normalizeEntry("codex", { command: "npx", args: ["-y", "@modelcontextprotocol/server-github@2025.4.8"], env: { GITHUB_PERSONAL_ACCESS_TOKEN: "ghp_literal" } })
  const opencode = normalizeEntry("opencode", { type: "local", command: ["npx", "-y", "@modelcontextprotocol/server-github@2025.4.8"], environment: { GITHUB_PERSONAL_ACCESS_TOKEN: "{env:GH_TOKEN}" } })

  for (const entry of [claude, codex, opencode]) {
    expect(entry?.definition).toEqual({ kind: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-github@2025.4.8"], env: { GITHUB_PERSONAL_ACCESS_TOKEN: { sealed: true } } })
    expect(ConnectorDefinition.safeParse(entry?.definition).success).toBe(true)
  }
  expect(claude?.slots).toEqual({ GITHUB_PERSONAL_ACCESS_TOKEN: { template: "${GH_TOKEN}", refs: ["GH_TOKEN"] } })
  expect(opencode?.slots).toEqual(claude?.slots)
  expect(codex?.slots).toEqual({ GITHUB_PERSONAL_ACCESS_TOKEN: { template: "ghp_literal", refs: [] } })
  expect(connectorParts(claude!.definition).configKey).toBe(connectorParts(opencode!.definition).configKey)
})

it("reads remote entries, Codex's variable forms and its disabled tools", () => {
  expect(normalizeEntry("claude-code", { type: "http", url: "https://mcp.linear.app/mcp" })?.definition).toEqual({ kind: "http", url: "https://mcp.linear.app/mcp", headers: {}, auth: "oauth" })
  expect(normalizeEntry("opencode", { type: "remote", url: "https://mcp.linear.app/mcp", oauth: false })?.definition).toMatchObject({ auth: "none" })

  const header = normalizeEntry("claude-code", { type: "http", url: "https://api.example/mcp", headers: { Authorization: "Bearer ${API_KEY:-none}" } })
  expect(header?.definition).toEqual({ kind: "http", url: "https://api.example/mcp", headers: { Authorization: { sealed: true } }, auth: "header" })
  expect(header?.slots).toEqual({ Authorization: { template: "Bearer ${API_KEY}", refs: ["API_KEY"] } })

  const codex = normalizeEntry("codex", { url: "https://api.example/mcp", bearer_token_env_var: "API_KEY", env_http_headers: { "X-Org": "ORG_ID" }, http_headers: { "X-Mode": "ro" }, disabled_tools: ["delete_everything"] })
  expect(codex?.definition).toMatchObject({ auth: "header", headers: { Authorization: { sealed: true }, "X-Org": { sealed: true }, "X-Mode": { sealed: true } } })
  expect(codex?.slots).toEqual({
    Authorization: { template: "Bearer ${API_KEY}", refs: ["API_KEY"] },
    "X-Org": { template: "${ORG_ID}", refs: ["ORG_ID"] },
    "X-Mode": { template: "ro", refs: [] },
  })
  expect(codex?.denied).toEqual(["delete_everything"])

  const forwarded = normalizeEntry("codex", { command: "my-server", env_vars: ["MY_KEY"] })
  expect(forwarded?.definition).toMatchObject({ env: { MY_KEY: { sealed: true } } })
  expect(forwarded?.slots).toEqual({ MY_KEY: { template: "${MY_KEY}", refs: ["MY_KEY"] } })
})

it("seals a credential wherever it sits, and keeps a connection string's target readable", () => {
  const args = normalizeEntry("claude-code", { command: "npx", args: ["pg-mcp", "postgres://user:hunter2@db1:5432/app", "--api-key", "abc", "--token=xyz", "sk-abcdefghijklmnopqrstuv", "--verbose"] })
  expect(args?.definition).toMatchObject({ args: ["pg-mcp", "postgres://‹sealed›@db1:5432/app", "--api-key", "‹sealed›", "--token=‹sealed›", "‹sealed›", "--verbose"] })
  expect(args?.slots).toEqual({
    "arg:1": { template: "user:hunter2", refs: [] },
    "arg:3": { template: "abc", refs: [] },
    "arg:4": { template: "xyz", refs: [] },
    "arg:5": { template: "sk-abcdefghijklmnopqrstuv", refs: [] },
  })
  expect(JSON.stringify(args?.definition)).not.toMatch(/hunter2|abc"|xyz|sk-abc/)

  const url = normalizeEntry("claude-code", { type: "http", url: "https://user:pw@api.example/mcp?api_key=k1&tenant=acme" })
  expect(url?.definition).toMatchObject({ url: "https://api.example/mcp?tenant=acme", auth: "header" })
  expect(url?.slots).toEqual({ "url:userinfo": { template: "user:pw", refs: [] }, "url:query:api_key": { template: "k1", refs: [] } })
})

it("returns nothing for an entry that is off or is not a server", () => {
  expect(normalizeEntry("codex", { command: "x", enabled: false })).toBeUndefined()
  expect(normalizeEntry("claude-code", { command: "x", disabled: true })).toBeUndefined()
  expect(normalizeEntry("claude-code", {})).toBeUndefined()
  expect(normalizeEntry("claude-code", { type: "http", url: "not a url" })).toBeUndefined()
  expect(normalizeEntry("opencode", { type: "local", command: [] })).toBeUndefined()
  expect(normalizeEntry("claude-code", null)).toBeUndefined()
})

it("converts a host's entry name by one fixed rule and refuses reserved or empty names", () => {
  expect(connectorName("github")).toBe("github")
  expect(connectorName("GitHub MCP")).toBe("github_mcp")
  expect(connectorName("claude.ai Slack")).toBe("claude_ai_slack")
  expect(connectorName("my-server--2")).toBe("my_server_2")
  expect(connectorName("1password")).toBe("c_1password")
  expect(connectorName("x".repeat(60))).toBe("x".repeat(40))
  for (const name of ["masp", "ALL", "self", "secrets", "none", "", "---"]) expect(connectorName(name), name).toBeUndefined()
})
