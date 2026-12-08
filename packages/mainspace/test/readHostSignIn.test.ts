import { join } from "node:path"
import { expect, it } from "vitest"
import { readHostSignIn, type HostFiles } from "../src/services/hostConfig.js"

const home = join("/", "home", "u")
// LLD 15 §6.6: a sign-in is read from each host's own store, only for exactly the URL asked, never by entry name.
it("reads the sign-in each host holds for exactly one URL", () => {
  const url = "https://mcp.example.com/mcp"
  const f: HostFiles = {
    home,
    read: (path) => ({
      [join(home, ".claude", ".credentials.json")]: JSON.stringify({ mcpOAuth: { "x|1": { serverUrl: url, accessToken: "cc", expiresAt: 2_000 }, "y|2": { serverUrl: url + "/other", accessToken: "no" } } }),
      [join(home, ".codex", ".credentials.json")]: JSON.stringify({ "x|abc": { server_name: "x", server_url: url, access_token: "cx", expires_at: 3_000 } }),
      [join(home, ".local", "share", "opencode", "mcp-auth.json")]: JSON.stringify({ x: { serverUrl: url, tokens: { accessToken: "oc-old", expiresAt: 4 } } }),
    } as Record<string, string>)[path],
    credentials: () => [JSON.stringify({ type: "oauth", access: "oc", expires: 5_000, metadata: { serverUrl: url } }), JSON.stringify({ type: "api", key: "never" })],
  }
  expect(readHostSignIn("claude-code", f, url)).toEqual({ accessToken: "cc", expiresAt: 2_000 })
  expect(readHostSignIn("codex", f, url)).toEqual({ accessToken: "cx", expiresAt: 3_000 })
  // OpenCode 2.x keeps it in its database (ms); an older mcp-auth.json gives seconds. The longest-lived wins.
  expect(readHostSignIn("opencode", f, url)).toEqual({ accessToken: "oc", expiresAt: 5_000 })
  expect(readHostSignIn("claude-code", f, url + "/x")).toBeUndefined()
  // Plain HTTP to another machine is never given a token.
  expect(readHostSignIn("claude-code", { home, read: () => JSON.stringify({ mcpOAuth: { a: { serverUrl: "http://example.com/mcp", accessToken: "t" } } }) }, "http://example.com/mcp")).toBeUndefined()
})
