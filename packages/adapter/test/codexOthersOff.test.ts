import { expect, it } from "vitest"
import { codexOthersOff } from "../src/port/worker.js"

// LLD 16 §7.2: a Codex Port turns off the user's other MCP servers and plugins. A server is named bare: Codex keeps the
// quotes of `mcp_servers."x"` as part of the name, adds a server with no command and refuses the configuration.
it("codexOthersOff: turns off every other server by its bare name, every plugin, and never masp", () => {
  const config = [
    "[mcp_servers.node_repl]", 'command = "node"', "[mcp_servers.node_repl.env]", 'A = "1"',
    '[mcp_servers."tilion"]', 'url = "https://example.invalid"',
    "[mcp_servers.masp]", 'command = "node"',
    '[mcp_servers."has.dot"]', 'command = "x"',
    '[plugins."visualize@openai-bundled"]', "enabled = true",
  ].join("\n")
  expect(codexOthersOff(config)).toEqual([
    "-c", "mcp_servers.node_repl.enabled=false",
    "-c", "mcp_servers.tilion.enabled=false",
    "-c", 'plugins."visualize@openai-bundled".enabled=false',
  ])
  expect(codexOthersOff("")).toEqual([])
})
