import { join } from "node:path"
import { expect, it } from "vitest"
import { readHostSignIns, type HostFiles } from "../src/services/hostConfig.js"

const home = join("/", "home", "u")
// LLD 15 §6.6: a whole sign-in (tokens, client and where it is kept) is read from each host's own store, only for exactly
// the URL asked, never by entry name, whether or not its access token has run out.
it("reads the sign-in each host holds for exactly one URL", () => {
  const url = "https://mcp.example.com/mcp"
  const f: HostFiles = {
    home,
    read: (path) => ({
      [join(home, ".claude", ".credentials.json")]: JSON.stringify({ mcpOAuth: { "x|1": { serverUrl: url, accessToken: "cc", refreshToken: "rc", clientId: "client-c", expiresAt: 2_000 }, "y|2": { serverUrl: url + "/other", accessToken: "no" } } }),
      [join(home, ".codex", ".credentials.json")]: JSON.stringify({ "x|abc": { server_name: "x", server_url: url, client_id: "client-x", access_token: "cx", refresh_token: "rx", expires_at: 3_000 } }),
      [join(home, ".local", "share", "opencode", "mcp-auth.json")]: JSON.stringify({ x: { serverUrl: url, tokens: { accessToken: "oc-old", expiresAt: 4 } } }),
    } as Record<string, string>)[path],
    credentials: () => [JSON.stringify({ type: "oauth", access: "oc", refresh: "ro", expires: 5_000, metadata: { serverUrl: url, client: { clientId: "client-o" } } }), JSON.stringify({ type: "api", key: "never" })],
  }
  const short = (p: "claude-code" | "codex" | "opencode", u = url) => readHostSignIns(p, f, u).map((s) => [s.accessToken, s.expiresAt, s.refreshToken ?? null, s.clientId ?? null, s.from.key])
  expect(short("claude-code")).toEqual([["cc", 2_000, "rc", "client-c", "x|1"]])
  expect(short("codex")).toEqual([["cx", 3_000, "rx", "client-x", "x|abc"]])
  // OpenCode 2.x keeps it in its database (ms); an older mcp-auth.json gives seconds. A provider's API key is not a sign-in.
  expect(short("opencode")).toEqual([["oc", 5_000, "ro", "client-o", ""], ["oc-old", 4_000, null, null, "x"]])
  expect(short("claude-code", url + "/x")).toEqual([])
  // Plain HTTP to another machine is never given a token.
  expect(readHostSignIns("claude-code", { home, read: () => JSON.stringify({ mcpOAuth: { a: { serverUrl: "http://example.com/mcp", accessToken: "t" } } }) }, "http://example.com/mcp")).toEqual([])
})
