import { expect, it } from "vitest"
import { normalizeEntry } from "@masp/shared"
import { materialize, minimalEnv } from "../src/services/runtime.js"

// LLD 15 §6.3: a launch is the definition with each sealed value back in the place it was taken from.
const round = (platform: "claude-code" | "codex" | "opencode", entry: unknown, env: Record<string, string> = {}) => {
  const normal = normalizeEntry(platform, entry)!
  const values = Object.fromEntries(Object.entries(normal.slots).map(([slot, { template }]) => [slot, template.replace(/\$\{(\w+)\}/g, (_, name: string) => env[name]!)]))
  return { text: JSON.stringify(normal.definition), launch: materialize(normal.definition, values) }
}

it("puts an env value, a flag's value, a separate argument and a connection string's userinfo back", () => {
  const { text, launch } = round("claude-code", { command: "npx", args: ["-y", "pg-mcp@1.2.0", "--api-key=k-123", "--token", "t-456", "postgres://ana:pw@db.local:5432/app"], env: { PGSSL: "require", KEY: "${MY_KEY}" } }, { MY_KEY: "from-env" })
  for (const secret of ["k-123", "t-456", "ana:pw", "from-env"]) expect(text).not.toContain(secret)
  expect(launch).toEqual({ kind: "stdio", command: "npx", args: ["-y", "pg-mcp@1.2.0", "--api-key=k-123", "--token", "t-456", "postgres://ana:pw@db.local:5432/app"], env: { PGSSL: "require", KEY: "from-env" } })
})

it("puts a header, the URL's userinfo and a query key back, and never starts with an empty credential", () => {
  const { text, launch } = round("codex", { url: "https://u:p%40ss@mcp.example.com/mcp?team=7&api_key=q-1", bearer_token_env_var: "TOKEN" }, { TOKEN: "b-9" })
  for (const secret of ["q-1", "b-9", "p%40ss"]) expect(text).not.toContain(secret)
  expect(launch).toEqual({ kind: "http", url: "https://u:p%40ss@mcp.example.com/mcp?team=7&api_key=q-1", headers: { Authorization: "Bearer b-9" } })
  const normal = normalizeEntry("opencode", { type: "local", command: ["srv"], environment: { A: "1" } })!
  expect(() => materialize(normal.definition, {})).toThrow("no value for sealed slot A")
})

it("gives a connector a minimal environment, not MainSpace's own", () => {
  expect(minimalEnv({ PATH: "/bin", HOME: "/home/u", MASP_SECRET_KEY: "x", GITHUB_TOKEN: "y", HTTPS_PROXY: "http://proxy" })).toEqual({ PATH: "/bin", HOME: "/home/u", HTTPS_PROXY: "http://proxy" })
})
