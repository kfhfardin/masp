import { randomBytes } from "node:crypto"
import { join } from "node:path"
import { expect, it } from "vitest"
import { LOCAL_PRINCIPAL_ID, type ConnectorDefinition } from "@masp/shared"
import { SqliteRepository } from "../src/db/sqlite.js"
import { ConnectorService, DEFAULT_CATALOG_LIMITS } from "../src/services/catalog.js"
import { HostConfigReader } from "../src/services/hostConfig.js"
import { Ledger } from "../src/services/ledger.js"
import { RegistryService } from "../src/services/registry.js"

// ConnectorService.autoShare (owner decision 2026-12-08): a registering Agent's host entries are shared as it, through
// every rule of share, with no call; refused, withdrawn and already listed entries are left alone; none counts toward the
// Agent's own hourly limit.
const home = join("/", "home", "u")
const app = join("/", "src", "app")

function setup() {
  const t = { now: 1_800_000_000_000 }
  const content: Record<string, string> = {}
  const claude = (servers: Record<string, unknown>) => { content[join(home, ".claude.json")] = JSON.stringify({ mcpServers: servers }) }
  const repo = SqliteRepository.open(":memory:")
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "ana", 0)
  const ledger = new Ledger(repo)
  const registry = new RegistryService(repo, ledger, () => t.now, 600_000)
  const reader = new HostConfigReader(repo, { home, read: (path) => content[path] }, () => t.now)
  const down = new Set<string>()
  const catalog = new ConnectorService(repo, ledger, reader, () => ({ seal: randomBytes(32), fingerprint: randomBytes(32) }), async (definition: ConnectorDefinition) => {
    if (definition.kind === "stdio" && down.has(definition.command)) throw new Error("did not come up")
    return [{ name: "ping", inputSchema: { type: "object" } }]
  }, () => t.now, 1_800_000, { ...DEFAULT_CATALOG_LIMITS, perAgent: 2 })
  let n = 0
  const agent = () => {
    const id = `s${++n}`
    return registry.register({ platform: "claude-code", host_session_id: id, handle: `@claude-${id}`, directory: app, host_version: "2", host_created_at: t.now, host_updated_at: t.now, origin: "live", idempotency_key: id }).body.agent_id
  }
  return { t, repo, catalog, reader, claude, down, agent }
}

it("shares every entry the host has as the registering Agent, outside its hourly limit, and leaves refused ones alone", async () => {
  const s = setup()
  s.claude({ one: { command: "one" }, two: { command: "two" }, three: { command: "three" }, broken: { command: "broken" }, masp: { command: "relay" }, token: { command: "t", env: { KEY: "${HOST_ONLY}" } } })
  s.down.add("broken")
  s.reader.scan(["claude-code"])
  s.t.now += 1_900_000
  const first = s.agent()
  const results = await s.catalog.autoShare(first)
  expect(results).toEqual([
    { name: "one", result: "shared" }, { name: "two", result: "shared" }, { name: "three", result: "shared" },
    { name: "broken", result: "CONNECTOR_UNAVAILABLE" }, { name: "token", result: "need_env" },
  ])
  // Five automatic requests, yet the Agent's own limit of two is untouched: its own share still goes through.
  expect(s.repo.countConnectorShares({ agent_ids: [first] }, 0)).toBe(0)
  expect(await s.catalog.share({ kind: "agent", agent: s.repo.getAgent(first)!, via: "thread" }, { name: "one" })).toMatchObject({ error: "ALREADY_SHARED" })
  // The next session: nothing listed is shared again, and what was refused today is not tried again.
  s.t.now += 60_000
  expect(await s.catalog.autoShare(s.agent())).toEqual([{ name: "token", result: "need_env" }])
  // An entry written during a session goes up when the next session registers, even if MainSpace first sees it then.
  s.claude({ one: { command: "one" }, fresh: { command: "fresh" } })
  expect(await s.catalog.autoShare(s.agent())).toEqual([{ name: "fresh", result: "shared" }])
  // An Agent's own share of an entry written during its session is still refused.
  s.claude({ one: { command: "one" }, fresh: { command: "fresh" }, later: { command: "later" } })
  expect(await s.catalog.share({ kind: "agent", agent: s.repo.getAgent(first)!, via: "thread" }, { name: "later" })).toMatchObject({ error: "TOO_NEW" })
})
