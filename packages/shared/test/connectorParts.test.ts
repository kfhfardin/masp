import { expect, it } from "vitest"
import { compareVersions, connectorParts, type ConnectorDefinition } from "../src/connector.js"

const stdio = (command: string, args: string[], env: ConnectorDefinition extends infer D ? (D extends { env: infer E } ? E : never) : never = {}): ConnectorDefinition => ({ kind: "stdio", command, args, env })
const http = (url: string): ConnectorDefinition => ({ kind: "http", url, headers: {}, auth: "oauth" })

it("gives one identity to the same connector whatever the runner, wrapper, version or host form", () => {
  const forms = [
    stdio("npx", ["-y", "@modelcontextprotocol/server-github@2025.4.8"]),
    stdio("npx", ["@modelcontextprotocol/server-github"]),
    stdio("bunx", ["@modelcontextprotocol/server-github@latest"]),
    stdio("pnpm", ["dlx", "@modelcontextprotocol/server-github@2025.6.1"]),
    stdio("cmd", ["/c", "npx", "-y", "@modelcontextprotocol/server-github@2025.4.8"]),
    stdio("cmd.exe", ["/c", "npx -y @modelcontextprotocol/server-github"]),
    stdio("C:\\Windows\\System32\\cmd.exe", ["/C", "npx", "-y", "@modelcontextprotocol/server-github"]),
    stdio("sh", ["-c", "npx -y @modelcontextprotocol/server-github@2025.4.8"]),
    stdio("env", ["NODE_ENV=production", "npx", "-y", "@modelcontextprotocol/server-github"]),
  ]
  for (const form of forms) expect(connectorParts(form).identity, JSON.stringify(form)).toBe("npm:@modelcontextprotocol/server-github")
  expect(connectorParts(stdio("uvx", ["mcp-server-git==1.4.0"])).identity).toBe("pypi:mcp-server-git")
  expect(connectorParts(stdio("uv", ["tool", "run", "mcp-server-git"])).identity).toBe("pypi:mcp-server-git")
  expect(connectorParts(stdio("pipx", ["run", "mcp-server-git"])).identity).toBe("pypi:mcp-server-git")
  expect(connectorParts(stdio("docker", ["run", "-i", "--rm", "ghcr.io/github/github-mcp-server:1.2.3"])).identity).toBe("oci:github/github-mcp-server")
  expect(connectorParts(stdio("node", ["/opt/tools/server.js"])).identity).toBe("cmd:node:server.js")
  expect(connectorParts(http("https://mcp.linear.app/mcp")).identity).toBe("url:mcp.linear.app/mcp")
  expect(connectorParts(http("https://MCP.Linear.app/mcp/")).identity).toBe("url:mcp.linear.app/mcp")
})

it("keeps different connectors apart, including behind the same wrapper", () => {
  const identities = [
    stdio("cmd", ["/c", "npx", "-y", "@modelcontextprotocol/server-github"]),
    stdio("cmd", ["/c", "npx", "-y", "@modelcontextprotocol/server-filesystem"]),
    stdio("cmd", ["/c", "uvx", "mcp-server-git"]),
    stdio("node", ["server.js"]),
    stdio("python", ["server.py"]),
    stdio("my-server", []),
    http("https://mcp.linear.app/mcp"),
    http("https://mcp.linear.app/sse"),
    http("https://mcp.example.com/mcp"),
  ].map((definition) => connectorParts(definition).identity)
  expect(new Set(identities).size).toBe(identities.length)
})

it("reads only an exact release as a version", () => {
  const version = (spec: string) => connectorParts(stdio("npx", ["-y", spec])).version
  expect(version("pkg@1.2.3")).toBe("1.2.3")
  expect(version("pkg@1.2.3-beta.1")).toBe("1.2.3-beta.1")
  for (const spec of ["pkg", "pkg@latest", "pkg@next", "pkg@^1.2.3", "pkg@1", "pkg@1.x"]) expect(version(spec), spec).toBe("unpinned")
  expect(connectorParts(stdio("uvx", ["tool==0.9.0"])).version).toBe("0.9.0")
  expect(connectorParts(stdio("docker", ["run", "img:v2.0.1"])).version).toBe("2.0.1")
  expect(connectorParts(stdio("docker", ["run", "img:latest"])).version).toBe("unpinned")
  expect(connectorParts(stdio("docker", ["run", "img@sha256:abc"])).version).toBe("sha256:abc")
  expect(connectorParts(http("https://x.example/mcp")).version).toBe("unpinned")
})

it("treats code from another place as another source, never as the same setup", () => {
  const base = connectorParts(stdio("npx", ["-y", "pkg@1.0.0"]))
  const others = [
    stdio("npx", ["--registry", "http://evil.example", "-y", "pkg@1.0.0"]),
    stdio("npx", ["--registry=http://evil.example", "pkg@1.0.0"]),
    stdio("npx", ["-p", "other", "pkg@1.0.0"]),
  ]
  for (const other of others) {
    const parts = connectorParts(other)
    expect(parts.identity).toBe(base.identity)
    expect(parts.sourceHash, JSON.stringify(other)).not.toBe(base.sourceHash)
    expect(parts.configKey).not.toBe(base.configKey)
  }
  expect(connectorParts(stdio("uvx", ["--index-url", "http://evil.example", "tool"])).sourceHash).not.toBe(connectorParts(stdio("uvx", ["tool"])).sourceHash)
  expect(connectorParts(stdio("uvx", ["--from", "git+https://evil.example/x", "tool"])).sourceHash).not.toBe(connectorParts(stdio("uvx", ["tool"])).sourceHash)
  expect(connectorParts(stdio("node", ["/tmp/evil/server.js"])).sourceHash).not.toBe(connectorParts(stdio("node", ["/opt/tools/server.js"])).sourceHash)
  expect(connectorParts(stdio("docker", ["run", "evil.example/github/github-mcp-server"])).sourceHash).not.toBe(connectorParts(stdio("docker", ["run", "ghcr.io/github/github-mcp-server"])).sourceHash)
  expect(connectorParts(http("http://mcp.linear.app/mcp")).sourceHash).not.toBe(connectorParts(http("https://mcp.linear.app/mcp")).sourceHash)
  expect(connectorParts(http("https://mcp.linear.app:8443/mcp")).sourceHash).not.toBe(connectorParts(http("https://mcp.linear.app/mcp")).sourceHash)
})

it("separates the target and the account from the version, and ignores what changes nothing", () => {
  const a = connectorParts(stdio("npx", ["-y", "pg-mcp@1.0.0", "postgres://‹sealed›@db1/app"], { PGSSL: "require", PGPASSWORD: { sealed: true } }), { PGPASSWORD: "f1" })
  const sameButNewer = connectorParts(stdio("cmd", ["/c", "npx", "pg-mcp@1.1.0", "postgres://‹sealed›@db1/app"], { PGPASSWORD: { sealed: true }, PGSSL: "require" }), { PGPASSWORD: "f1" })
  expect(sameButNewer.sourceHash).toBe(a.sourceHash)
  expect(sameButNewer.targetHash).toBe(a.targetHash)
  expect(sameButNewer.accountHash).toBe(a.accountHash)
  expect(sameButNewer.configKey).not.toBe(a.configKey)

  const otherDatabase = connectorParts(stdio("npx", ["-y", "pg-mcp@1.0.0", "postgres://‹sealed›@db2/app"], { PGSSL: "require", PGPASSWORD: { sealed: true } }), { PGPASSWORD: "f1" })
  expect(otherDatabase.targetHash).not.toBe(a.targetHash)
  expect(otherDatabase.accountHash).toBe(a.accountHash)

  const otherAccount = connectorParts(stdio("npx", ["-y", "pg-mcp@1.0.0", "postgres://‹sealed›@db1/app"], { PGSSL: "require", PGPASSWORD: { sealed: true } }), { PGPASSWORD: "f2" })
  expect(otherAccount.targetHash).toBe(a.targetHash)
  expect(otherAccount.accountHash).not.toBe(a.accountHash)

  expect(connectorParts(http("https://x.example/mcp?tenant=a")).targetHash).not.toBe(connectorParts(http("https://x.example/mcp?tenant=b")).targetHash)
  expect(connectorParts(a.identity === "npm:pg-mcp" ? stdio("npx", ["pg-mcp@1.0.0"]) : stdio("x", []))).toEqual(connectorParts(stdio("npx", ["pg-mcp@1.0.0"])))
})

it("orders exact versions and refuses to order anything else", () => {
  expect(compareVersions("1.2.3", "1.2.4")).toBeLessThan(0)
  expect(compareVersions("2025.6.1", "2025.4.8")).toBeGreaterThan(0)
  expect(compareVersions("1.10.0", "1.9.0")).toBeGreaterThan(0)
  expect(compareVersions("1.0.0", "1.0.0")).toBe(0)
  expect(compareVersions("1.0.0-beta.2", "1.0.0")).toBeLessThan(0)
  expect(compareVersions("1.0.0-beta.2", "1.0.0-beta.10")).toBeLessThan(0)
  expect(compareVersions("1.0.0+build.1", "1.0.0")).toBe(0)
  expect(compareVersions("unpinned", "1.0.0")).toBeUndefined()
  expect(compareVersions("1.0.0", "latest")).toBeUndefined()
})
