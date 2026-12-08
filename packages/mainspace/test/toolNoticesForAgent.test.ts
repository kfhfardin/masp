import { randomBytes } from "node:crypto"
import { join } from "node:path"
import { expect, it } from "vitest"
import { LOCAL_PRINCIPAL_ID, TOOLS_CONTRACT } from "@masp/shared"
import { SqliteRepository } from "../src/db/sqlite.js"
import { ConnectorService } from "../src/services/catalog.js"
import { HostConfigReader } from "../src/services/hostConfig.js"
import { Ledger } from "../src/services/ledger.js"
import { RegistryService } from "../src/services/registry.js"
import { ToolNotices } from "../src/services/toolNotices.js"

// ToolNotices.forAgent (LLD 15 §6.11): each Agent is owed one line for what changed since it was last told, once.
const home = join("/", "home", "u")

function setup() {
  const t = { now: 1_800_000_000_000 }
  const content: Record<string, string> = { [join(home, ".claude.json")]: JSON.stringify({ mcpServers: { github: { command: "npx", args: ["-y", "@acme/github@1.0.0"] }, linear: { url: "https://mcp.linear.app/mcp", oauth: false } } }) }
  const repo = SqliteRepository.open(":memory:")
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "ana", 0)
  const ledger = new Ledger(repo)
  const registry = new RegistryService(repo, ledger, () => t.now, 1_800_000)
  const reader = new HostConfigReader(repo, { home, read: (path) => content[path] }, () => t.now)
  const catalog = new ConnectorService(repo, ledger, reader, () => ({ seal: randomBytes(32), fingerprint: randomBytes(32) }), async () => [{ name: "search" }], () => t.now, 1_800_000)
  const sent: { agent: string; text: string; ref: string }[] = []
  const notices = new ToolNotices(repo, catalog, (agent, text, ref) => sent.push({ agent, text, ref }), () => t.now)
  catalog.onChange(() => notices.afterChange())
  reader.scan(["claude-code"])
  t.now += 1000
  let n = 0
  const agent = (contract?: number) => {
    const id = `s${++n}`
    return registry.register({ platform: "claude-code", host_session_id: id, handle: `@claude-code-${id}`, directory: "/src/app", host_version: "2", host_created_at: t.now, host_updated_at: t.now, origin: "live", idempotency_key: id, ...(contract ? { tools_contract: contract } : {}) }).body.agent_id
  }
  return { t, repo, catalog, notices, sent, agent }
}

it("tells an Agent given the three tools of a share once, and an older session nothing", async () => {
  const s = setup()
  const sharer = s.agent(TOOLS_CONTRACT), reader = s.agent(TOOLS_CONTRACT), old = s.agent()
  // Their first sight: the set is remembered without a line (the context line names it).
  for (const id of [sharer, reader, old]) expect(s.notices.forAgent(id)).toBeUndefined()
  s.t.now += 11 * 60_000
  expect((await s.catalog.share({ kind: "agent", agent: s.repo.getAgent(sharer)!, via: "thread" }, { name: "github" })).status).toBe("ok")
  expect(s.sent.map((x) => `${x.agent === reader ? "reader" : x.agent === sharer ? "sharer" : "old"}: ${x.text}`).sort()).toEqual([
    "reader: [MASP] Common tool added: github (shared by @claude-code-s1 for all agents). Find its tools with masp_tool_find.",
    "sharer: [MASP] Common tool added: github (shared by @claude-code-s1 for all agents). Find its tools with masp_tool_find.",
  ])
  // At the next prompt nothing more is owed.
  expect(s.notices.forAgent(reader)).toBeUndefined()
  expect(s.sent.length).toBe(2)
  expect(s.repo.getAgent(old)!.tools_seen ?? null).toBeNull()
})

it("tells of a removal to everyone, and an Agent that was away at its next prompt", async () => {
  const s = setup()
  const sharer = s.agent(TOOLS_CONTRACT), away = s.agent(TOOLS_CONTRACT)
  s.notices.forAgent(sharer)
  s.notices.forAgent(away)
  s.t.now += 11 * 60_000
  await s.catalog.share({ kind: "agent", agent: s.repo.getAgent(sharer)!, via: "thread" }, { name: "github" })
  s.sent.length = 0
  // `away` was not active in the last hour when the owner retired it; it is told at its next prompt.
  s.repo.touchAgent(sharer, s.t.now + 2 * 3_600_000)
  s.t.now += 2 * 3_600_000
  s.catalog.retire("github")
  expect(s.sent.map((x) => x.agent === sharer ? "sharer" : "away")).toEqual(["sharer"])
  expect(s.sent[0]!.text).toBe("[MASP] Removed: github.")
  expect(s.notices.forAgent(away)).toBe("[MASP] Removed: github.")
  // Its second line today: the share was the first.
  expect(s.sent[1]!.ref).toMatch(/^tools_\d+_2$/)
})
