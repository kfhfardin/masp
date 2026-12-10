import { randomBytes } from "node:crypto"
import { join } from "node:path"
import { expect, it } from "vitest"
import { LOCAL_PRINCIPAL_ID, type Platform } from "@masp/shared"
import { SqliteRepository } from "../src/db/sqlite.js"
import { ConnectorService } from "../src/services/catalog.js"
import type { ToolInfo } from "../src/services/connectors.js"
import { ConnectorFind, type FindAnswer } from "../src/services/find.js"
import { HostConfigReader, type HostFiles } from "../src/services/hostConfig.js"
import { Ledger } from "../src/services/ledger.js"
import { RegistryService } from "../src/services/registry.js"

// ConnectorFind.find (LLD 15 §6.1, §6.9, §6.13): the catalog as a tree and a keyword search, from MainSpace's own records.
const home = join("/", "home", "u")
const app = join("/", "src", "app")
const schema = { type: "object", properties: { q: { type: "string" } } }
const named = (...names: string[]): ToolInfo[] => names.map((name) => ({ name, description: `Does ${name.replace(/_/g, " ")}`, inputSchema: schema }))
const GITHUB = named("create_issue", "list_issues", "get_issue", "update_issue", "create_pull_request", "list_pull_requests", "merge_pull_request", "get_commit", "list_commits", "search_code", "fork_repository", "get_me", "list_branches")

function setup(count = 0) {
  const t = { now: 1_800_000_000_000 }
  const servers: Record<string, unknown> = { github: { command: "npx", args: ["-y", "@acme/github@1.0.0"] }, pg: { command: "npx", args: ["-y", "@acme/pg@2.0.0"] } }
  for (let i = 0; i < count; i++) servers[`extra${i}`] = { command: "npx", args: ["-y", `@acme/extra${i}@1.0.0`] }
  const content: Record<string, string> = { [join(home, ".claude.json")]: JSON.stringify({ mcpServers: servers }), [join(home, ".codex", "config.toml")]: "" }
  const files: HostFiles = { home, read: (path) => content[path] }
  const repo = SqliteRepository.open(":memory:")
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "ana", 0)
  const ledger = new Ledger(repo)
  const registry = new RegistryService(repo, ledger, () => t.now, 1_800_000)
  const reader = new HostConfigReader(repo, files, () => t.now)
  const toolsOf: Record<string, ToolInfo[]> = { github: GITHUB, pg: named("query", "list_tables") }
  const catalog = new ConnectorService(repo, ledger, reader, () => ({ seal: randomBytes(32), fingerprint: randomBytes(32) }), async (d) => {
    const name = d.kind === "stdio" ? d.args[1]!.replace(/^@acme\/|@.*$/g, "") : ""
    return toolsOf[name] ?? named(`${name}_read`, `${name}_write`)
  }, () => t.now, 1_800_000)
  reader.scan(["claude-code", "codex"])
  t.now += 1000
  let n = 0
  const agent = (platform: Platform) => {
    const id = `s${++n}`
    const agentID = registry.register({ platform, host_session_id: id, handle: `@${platform}-${id}`, directory: app, host_version: "2", host_created_at: t.now, host_updated_at: t.now, origin: "live", idempotency_key: id }).body.agent_id
    return () => repo.getAgent(agentID)!
  }
  const sharer = agent("claude-code")
  t.now += 11 * 60_000
  const find = new ConnectorFind(repo, catalog, files, () => t.now)
  return { t, repo, catalog, find, agent, sharer, share: (name: string) => catalog.share({ kind: "agent", agent: sharer(), via: "thread" }, { name }) }
}
const ok = (a: FindAnswer | { error: string }) => { if ("error" in a) throw new Error(a.error); return a }

it("lists connectors, then a large connector's groups, a group's tools and one tool with its schema", async () => {
  const s = setup()
  await s.share("github")
  await s.share("pg")
  const codex = s.agent("codex")
  const top = ok(s.find.find(codex(), {}))
  expect(top.children.map((c) => `${c.kind}:${c.path}:${c.tools ?? "-"}`)).toEqual(["connector:github:13", "connector:pg:2", "secrets:secrets:-"])
  expect(top.children[0]!.card).toMatchObject({ category: "code", shared_by: "@claude-code-s1", tools: 13, agents_30d: 0, pinned: true })
  expect(top.children[0]!.card!.on_your_host).toBeUndefined()
  // The sharer's own host has both: they are marked, not hidden.
  expect(ok(s.find.find(s.sharer(), {})).children[0]!.card!.on_your_host).toBe("use your own")

  const github = ok(s.find.find(codex(), { path: "github" }))
  expect(github.children.map((c) => c.path)).toEqual(["github/commits", "github/issues", "github/requests", "github/other"])
  expect(ok(s.find.find(codex(), { path: "github/issues" })).tools.map((x) => `${x.path}:${x.input_schema ? "schema" : "-"}`)).toEqual(["github/issues/create_issue:-", "github/issues/get_issue:-", "github/issues/list_issues:-", "github/issues/update_issue:-"])
  expect(ok(s.find.find(codex(), { path: "github/issues/create_issue" })).tools).toEqual([{ path: "github/issues/create_issue", connector: "github", tool: "create_issue", description: "Does create issue", input_schema: schema }])
  expect(ok(s.find.find(codex(), { path: "pg" })).tools.map((x) => x.path)).toEqual(["pg/list_tables", "pg/query"])
  expect(s.find.find(codex(), { path: "nothing" })).toMatchObject({ error: "NOT_FOUND" })
  expect(ok(s.find.find(codex(), { path: "secrets" })).note).toContain("No global secrets yet")
})

it("searches what the Agent can reach, with schemas for the best three only, in a fixed order", async () => {
  const s = setup()
  await s.share("github")
  await s.share("pg")
  const codex = s.agent("codex")
  const hits = ok(s.find.find(codex(), { query: "list issues", limit: 5 })).tools
  expect(hits[0]).toMatchObject({ connector: "github", tool: "list_issues", input_schema: schema })
  expect(hits.filter((h) => h.input_schema).length).toBe(3)
  expect(hits.length).toBe(5)
  expect(ok(s.find.find(codex(), { query: "list issues", limit: 5 }))).toEqual(ok(s.find.find(codex(), { query: "list issues", limit: 5 })))
  expect(ok(s.find.find(codex(), { path: "pg", query: "issues" })).tools).toEqual([])
  expect(ok(s.find.find(codex(), { query: "tables" })).tools.map((h) => h.tool)).toEqual(["list_tables"])
})

it("puts categories at the top above twenty connectors, and pages a long answer with a cursor", async () => {
  const s = setup(20)
  for (const name of ["github", "pg", ...Array.from({ length: 20 }, (_, i) => `extra${i}`)]) {
    // Ten shares an hour per Agent (§8.1).
    expect((await s.share(name)).status).toBe("ok")
    s.t.now += 7 * 60_000
  }
  const codex = s.agent("codex")
  const top = ok(s.find.find(codex(), {}))
  expect(top.children.map((c) => c.path)).toEqual(["code", "data", "files", "secrets"])
  expect(ok(s.find.find(codex(), { path: "files" })).children.length).toBe(20)
  // The context line: ten names, by use in the Agent's space; with no use yet, by name.
  expect(s.find.contextNames(codex())).toEqual({ names: ["extra0", "extra1", "extra10", "extra11", "extra12", "extra13", "extra14", "extra15", "extra16", "extra17"], more: 12, categories: 3 })
  s.repo.addConnectorUse(s.repo.getConnectorByName("pg")!.key, "query", codex().id, Math.floor(s.t.now / 86_400_000), { calls: 5 })
  // Counts move with calls; the cached catalog is read again after a minute.
  s.t.now += 61_000
  expect(s.find.contextNames(codex()).names[0]).toBe("pg")

  // A long description list is cut into pages of at most 12,000 characters.
  s.repo.putConnectorTools({ ...s.repo.getConnectorTools(s.repo.getConnectorByName("pg")!.key)!, tools: JSON.stringify(Array.from({ length: 120 }, (_, i) => ({ name: `tool_${String(i).padStart(3, "0")}`, description: "x".repeat(400), inputSchema: schema }))), groups: null })
  s.t.now += 61_000
  const first = ok(s.find.find(codex(), { path: "pg" }))
  expect(JSON.stringify(first).length).toBeLessThanOrEqual(12_000)
  expect(first.tools[0]!.description.length).toBe(300)
  const second = ok(s.find.find(codex(), { path: "pg", cursor: first.next_cursor! }))
  expect(second.tools[0]!.tool).toBe(`tool_${String(first.tools.length).padStart(3, "0")}`)
})
