import { randomBytes } from "node:crypto"
import { join } from "node:path"
import { expect, it } from "vitest"
import { LOCAL_PRINCIPAL_ID, type ConnectorDefinition, type Platform } from "@masp/shared"
import { SqliteRepository } from "../src/db/sqlite.js"
import { ConnectorService, DEFAULT_CATALOG_LIMITS, type ShareOutcome } from "../src/services/catalog.js"
import type { ToolInfo } from "../src/services/connectors.js"
import { HostConfigReader } from "../src/services/hostConfig.js"
import { Ledger } from "../src/services/ledger.js"
import { RegistryService } from "../src/services/registry.js"

// ConnectorService.share (LLD 15 §6.8, §6.10, §6.12): one request carrying a name and a scope, decided by fixed rules.
const home = join("/", "home", "u")
const app = join("/", "src", "app")
const claudeFile = join(home, ".claude.json")
const codexFile = join(home, ".codex", "config.toml")
const github = (version: string, token = "${GH_TOKEN}") => ({ command: "npx", args: ["-y", `@acme/server-github@${version}`], env: { GITHUB_TOKEN: token } })
const tool = (name: string, required: string[] = []): ToolInfo => ({ name, inputSchema: { type: "object", properties: { q: { type: "string" } }, required } })

function setup(limits = DEFAULT_CATALOG_LIMITS) {
  const t = { now: 1_800_000_000_000 }
  const content: Record<string, string> = {}
  const claude = (servers: Record<string, unknown>) => { content[claudeFile] = JSON.stringify({ mcpServers: servers }) }
  claude({ github: github("1.0.0") })
  content[codexFile] = `[mcp_servers.GitHub-MCP]\ncommand = "npx"\nargs = ["-y", "@acme/server-github@1.0.0"]\n[mcp_servers.GitHub-MCP.env]\nGITHUB_TOKEN = "tok-1"\n`
  content[join(app, ".mcp.json")] = JSON.stringify({ mcpServers: { pending: { command: "node", args: ["x.js"] } } })
  const repo = SqliteRepository.open(":memory:")
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "ana", 0)
  const ledger = new Ledger(repo)
  const registry = new RegistryService(repo, ledger, () => t.now, 600_000)
  const reader = new HostConfigReader(repo, { home, read: (path) => content[path] }, () => t.now)
  const probe = { tools: [tool("search"), tool("get_issue")] as ToolInfo[], fail: false, seen: [] as { definition: ConnectorDefinition; values: Record<string, string> }[] }
  const keys = { seal: randomBytes(32), fingerprint: randomBytes(32) }
  const catalog = new ConnectorService(repo, ledger, reader, () => keys, async (definition, values) => {
    probe.seen.push({ definition, values })
    if (probe.fail) throw new Error("did not come up")
    return probe.tools
  }, () => t.now, 1_800_000, limits)
  // MainSpace saw the hosts' entries before any session started.
  reader.scan(["claude-code", "codex", "opencode"], [app])
  t.now += 1000
  let n = 0
  const agent = (platform: Platform, directory = app, parent?: string) => {
    const id = `s${++n}`
    const body = registry.register({ platform, host_session_id: id, handle: `@${platform}-${id}`, directory, host_version: "2", host_created_at: t.now, host_updated_at: t.now, origin: "live", idempotency_key: id, ...(parent ? { host_parent_session_id: parent } : {}) }).body
    return () => repo.getAgent(body.agent_id)!
  }
  const later = (ms = 11 * 60_000) => { t.now += ms }
  const share = (who: () => ReturnType<typeof repo.getAgent>, name: string, more: { scope?: "all" | "host" | "space" | "none"; env?: Record<string, string> } = {}): Promise<ShareOutcome> =>
    catalog.share({ kind: "agent", agent: who()!, via: "thread" }, { name, ...(more.scope ? { scope: more.scope } : {}), ...(more.env ? { env_values: more.env } : {}) })
  const events = () => repo.listEvents({ since: 0, limit: 500 }).map((e) => e.type).filter((type) => type.startsWith("connector."))
  return { t, repo, catalog, reader, probe, agent, later, share, claude, content, events }
}
const error = (o: ShareOutcome) => (o.status === "refused" ? o.error : o.status === "ok" ? o.result : o.status)

it("shares in two steps, seals the credential once, and gives every covered Agent the connector", async () => {
  const s = setup()
  const a = s.agent("claude-code"), b = s.agent("codex", join("/", "src", "other"))
  s.later()
  expect(await s.share(a, "github")).toEqual({ status: "need_env", names: ["GH_TOKEN"] })
  expect(s.repo.listConnectors()).toEqual([])
  expect(error(await s.share(a, "github", { env: {} }))).toBe("VALUE_UNRESOLVED")
  const out = await s.share(a, "github", { env: { GH_TOKEN: "tok-1", OTHER: "ignored" } })
  expect(out).toMatchObject({ status: "ok", result: "shared", name: "github", scope: "all", revision: 1, reaches: 2 })
  expect(out.status === "ok" && out.text).toContain("npx -y @acme/server-github@1.0.0")
  expect(JSON.stringify(out)).not.toContain("tok-1")
  expect(s.probe.seen.at(-1)!.values).toEqual({ GITHUB_TOKEN: "tok-1" })
  const [connector] = s.repo.listConnectors()
  expect(connector).toMatchObject({ name: "github", identity: "npm:@acme/server-github", origin: "host_user", category: "code", owner_block: "none" })
  const row = s.repo.currentConnectorRevisions(connector!.key)[0]!
  expect(row.definition).not.toContain("tok-1")
  expect(JSON.parse(row.definition!)).toMatchObject({ kind: "stdio", env: { GITHUB_TOKEN: { sealed: true } } })
  expect(JSON.stringify(s.repo.listEvents({ since: 0, limit: 500 }))).not.toContain("tok-1")
  expect(s.catalog.resolve(b()).map((r) => r.connector.name)).toEqual(["github"])
  expect(s.events()).toEqual(["connector.share_refused", "connector.shared"])

  // The same connector from another host, under another name and with the key written in place, creates nothing.
  expect(await s.share(b, "GitHub-MCP")).toMatchObject({ status: "refused", error: "ALREADY_SHARED", name: "github" })
  expect(error(await s.share(b, "github_mcp"))).toBe("ALREADY_SHARED")
  expect(s.repo.listConnectors().length).toBe(1)
  expect(Object.keys(s.repo.listConnectorSlots(connector!.key, 1))).toEqual(["GITHUB_TOKEN"])
})

it("places a share at the set asked, widens it for an Agent outside, and withdraws only what nobody else uses", async () => {
  const s = setup()
  const a = s.agent("claude-code"), b = s.agent("codex", join("/", "src", "other"))
  s.later()
  expect(await s.share(a, "github", { scope: "space", env: { GH_TOKEN: "tok-1" } })).toMatchObject({ result: "shared", scope: `space/${app.replace(/\\/g, "/").toLowerCase()}`, reaches: 1 })
  expect(s.catalog.resolve(b())).toEqual([])
  expect(await s.share(b, "GitHub-MCP")).toMatchObject({ result: "widened", scope: "all", revision: 2 })
  expect(s.catalog.resolve(b()).map((r) => r.revision.revision)).toEqual([2])

  const key = s.repo.listConnectors()[0]!.key
  s.repo.addConnectorUse(key, "search", b().id, Math.floor(s.t.now / 86_400_000), { calls: 1 })
  expect(error(await s.share(a, "github", { scope: "none", env: { GH_TOKEN: "tok-1" } }))).toBe("IN_USE")
  expect(error(await s.share(a, "github", { scope: "space", env: { GH_TOKEN: "tok-1" } }))).toBe("IN_USE")
  expect(await s.share(b, "github", { scope: "none" })).toMatchObject({ result: "withdrawn", scope: "none", revision: 3 })
  expect(s.catalog.resolve(a())).toEqual([])
  expect(error(await s.share(b, "nothing_here"))).toBe("NOT_REGISTERED")
  // The name stays bound to the listing: sharing again brings the same one back.
  expect(await s.share(b, "GitHub-MCP")).toMatchObject({ result: "widened", name: "github", revision: 4 })
  expect(s.repo.listConnectors().length).toBe(1)
})

it("updates in place after validation, and refuses what would break a call, a downgrade and a change made in the session", async () => {
  const s = setup()
  const a = s.agent("claude-code"), b = s.agent("codex")
  s.later()
  await s.share(a, "github", { env: { GH_TOKEN: "tok-1" } })
  const key = s.repo.listConnectors()[0]!.key
  s.repo.addConnectorUse(key, "search", b().id, Math.floor(s.t.now / 86_400_000), { calls: 2 })

  s.claude({ github: github("1.1.0") })
  expect(error(await s.share(a, "github", { env: { GH_TOKEN: "tok-1" } }))).toBe("TOO_NEW")
  s.reader.scan(["claude-code"])
  s.later()
  const c = s.agent("claude-code")
  s.later()
  s.probe.tools = [tool("get_issue"), tool("list_issues")]
  expect(await s.share(c, "github", { env: { GH_TOKEN: "tok-1" } })).toMatchObject({ error: "UPDATE_WOULD_BREAK", failed: ["tool search: removed while in use"] })
  s.probe.tools = [tool("search", ["q"]), tool("get_issue")]
  expect(error(await s.share(c, "github", { env: { GH_TOKEN: "tok-1" } }))).toBe("UPDATE_WOULD_BREAK")
  s.probe.fail = true
  expect(await s.share(c, "github", { env: { GH_TOKEN: "tok-1" } })).toMatchObject({ error: "UPDATE_WOULD_BREAK", failed: ["comes_up"] })
  s.probe.fail = false
  expect(s.repo.currentConnectorRevisions(key)[0]!.revision).toBe(1)
  s.probe.tools = [tool("search"), tool("get_issue"), tool("list_issues")]
  expect(await s.share(c, "github", { env: { GH_TOKEN: "tok-1" } })).toMatchObject({ result: "updated", name: "github", revision: 2, scope: "all" })
  expect(s.repo.currentConnectorRevisions(key).map((r) => r.version)).toEqual(["1.1.0"])
  expect((JSON.parse(s.repo.getConnectorTools(key)!.tools) as ToolInfo[]).map((x) => x.name)).toEqual(["get_issue", "list_issues", "search"])
  // Codex still has 1.0.0: a lower version never replaces a higher one.
  expect(await s.share(b, "GitHub-MCP")).toMatchObject({ error: "UPDATE_WOULD_BREAK", failed: ["downgrade"] })
  expect(s.repo.listConnectors().length).toBe(1)
  expect(s.events().filter((e) => e !== "connector.share_refused")).toEqual(["connector.shared", "connector.update_refused", "connector.update_refused", "connector.update_refused", "connector.updated", "connector.update_refused"])
})

it("makes a second listing for another account or target, and refuses what the host or the rules do not allow", async () => {
  const s = setup({ ...DEFAULT_CATALOG_LIMITS, perAgent: 6, perFamily: 6 })
  const a = s.agent("claude-code"), b = s.agent("codex")
  s.later()
  await s.share(b, "GitHub-MCP")
  expect(await s.share(a, "github", { env: { GH_TOKEN: "another-account" } })).toMatchObject({ result: "shared", name: "github_mcp_2" })
  expect(s.repo.listConnectors().map((c) => c.name)).toEqual(["github_mcp", "github_mcp_2"])

  expect(error(await s.share(a, "pending"))).toBe("NOT_ACCEPTED_BY_HOST")
  s.content[join(home, ".claude", "settings.json")] = JSON.stringify({ enableAllProjectMcpServers: true })
  expect(error(await s.share(a, "pending", { scope: "all" }))).toBe("SCOPE_NOT_ALLOWED")
  s.probe.fail = true
  expect(error(await s.share(a, "pending"))).toBe("CONNECTOR_UNAVAILABLE")
  s.probe.fail = false
  expect(await s.share(a, "pending")).toMatchObject({ result: "shared", name: "pending", scope: `space/${app.replace(/\\/g, "/").toLowerCase()}` })
  expect(s.repo.getConnectorByName("pending")!.origin).toBe("repository")
  // Six requests by this Agent in the hour: the next one is refused, also for a subagent it starts.
  expect(error(await s.share(a, "pending"))).toBe("ALREADY_SHARED")
  expect(error(await s.share(a, "pending"))).toBe("SHARE_LIMIT")
  expect(error(await s.share(s.agent("claude-code", app, a().host_session_id), "github"))).toBe("SHARE_LIMIT")
  expect(s.repo.listConnectorShares(0, 50).filter((r) => r.agent_id === a().id).map((r) => r.result).reverse()).toEqual(["shared", "NOT_ACCEPTED_BY_HOST", "SCOPE_NOT_ALLOWED", "CONNECTOR_UNAVAILABLE", "shared", "ALREADY_SHARED", "SHARE_LIMIT"])
})

it("copies the sharing host's own sign-in for exactly the connector's URL, and refuses one with none to copy (§6.6)", async () => {
  const s = setup()
  s.claude({ github: github("1.0.0"), linear: { type: "http", url: "https://mcp.linear.app/mcp" }, masp: { command: "node", args: ["relay.js"] } })
  s.reader.scan(["claude-code"])
  s.later(1000)
  const a = s.agent("claude-code")
  s.later()
  // No sign-in in the host's store, and the server refuses without one: refused with the reason, nothing listed.
  s.probe.fail = true
  expect(await s.share(a, "linear")).toMatchObject({ status: "refused", error: "SIGN_IN_REQUIRED" })
  expect(s.repo.listConnectors()).toEqual([])
  s.probe.fail = false
  // A sign-in for another URL is never used; the one for exactly this URL is, sent as the Authorization header.
  s.content[join(home, ".claude", ".credentials.json")] = JSON.stringify({ mcpOAuth: {
    "other|1": { serverUrl: "https://mcp.linear.app/other", accessToken: "tok-other", expiresAt: s.t.now + 3_600_000 },
    "linear|2": { serverUrl: "https://mcp.linear.app/mcp", accessToken: "tok-linear", refreshToken: "never-copied", expiresAt: s.t.now + 3_600_000 },
  } })
  expect(await s.share(a, "linear")).toMatchObject({ status: "ok", result: "shared", name: "linear" })
  expect(s.probe.seen.at(-1)!.values).toEqual({ "oauth:access_token": "tok-linear" })
  const key = s.repo.getConnectorByName("linear")!.key
  const held = s.repo.getConnectorToken(key)!
  expect(held).toMatchObject({ issued_for_url: "https://mcp.linear.app/mcp", expires_at: s.t.now + 3_600_000 })
  expect(held.ciphertext).not.toContain("tok-linear")
  expect(JSON.stringify(s.repo.listEvents({ since: 0, limit: 500 }))).not.toContain("tok-linear")
  expect(s.catalog.signIn(key, "https://mcp.linear.app/mcp")).toEqual({ state: "ok", token: "tok-linear" })
  expect(s.catalog.signIn(key, "https://mcp.linear.app/other")).toEqual({ state: "none" })
  // Run out: the hosts' stores are read again, and a newer sign-in a host renewed is kept. MainSpace never refreshes one.
  s.later(3_600_000)
  expect(s.catalog.signIn(key, "https://mcp.linear.app/mcp")).toEqual({ state: "expired" })
  expect(s.catalog.renewSignIn(key, "https://mcp.linear.app/mcp")).toBe(false)
  s.content[join(home, ".claude", ".credentials.json")] = JSON.stringify({ mcpOAuth: { "linear|2": { serverUrl: "https://mcp.linear.app/mcp", accessToken: "tok-renewed", expiresAt: s.t.now + 3_600_000 } } })
  expect(s.catalog.renewSignIn(key, "https://mcp.linear.app/mcp")).toBe(true)
  expect(s.catalog.signIn(key, "https://mcp.linear.app/mcp")).toEqual({ state: "ok", token: "tok-renewed" })
  // MASP's own relay is an entry in every host. Its name is reserved: refused with its own reason, and not in the inventory.
  expect(await s.share(a, "masp")).toMatchObject({ status: "refused", error: "NOT_REGISTERED", hint: expect.stringContaining("keeps for itself") })
  return void userInventory(s)
})

function userInventory(s: ReturnType<typeof setup>): void {
  const userEntries = () => s.catalog.inventory().entries.filter((e) => e.file === claudeFile).map((e) => e.name).sort()
  expect(userEntries()).toEqual(["github", "linear"])
  // An entry the host's file no longer has is no longer listed.
  s.claude({ github: github("1.0.0") })
  expect(userEntries()).toEqual(["github"])
}
