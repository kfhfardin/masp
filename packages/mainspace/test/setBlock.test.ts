import { randomBytes } from "node:crypto"
import { join } from "node:path"
import { expect, it } from "vitest"
import { LOCAL_PRINCIPAL_ID, type Platform } from "@masp/shared"
import { SqliteRepository } from "../src/db/sqlite.js"
import { ConnectorService } from "../src/services/catalog.js"
import { HostConfigReader } from "../src/services/hostConfig.js"
import { Ledger } from "../src/services/ledger.js"
import { RegistryService } from "../src/services/registry.js"

// ConnectorService.setBlock and the owner's other controls (LLD 15 §6.7, §8.1): each holds against every later share.
const home = join("/", "home", "u")
const entry = (version: string, token: string) => ({ command: "npx", args: ["-y", `@acme/notes@${version}`], env: { NOTES_KEY: token } })

function setup() {
  const t = { now: 1_800_000_000_000 }
  const content: Record<string, string> = {}
  const write = (servers: Record<string, unknown>) => { content[join(home, ".claude.json")] = JSON.stringify({ mcpServers: servers }) }
  write({ notes: entry("1.0.0", "key-1") })
  const repo = SqliteRepository.open(":memory:")
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "ana", 0)
  const ledger = new Ledger(repo)
  const registry = new RegistryService(repo, ledger, () => t.now, 600_000)
  const reader = new HostConfigReader(repo, { home, read: (path) => content[path] }, () => t.now)
  const keys = { seal: randomBytes(32), fingerprint: randomBytes(32) }
  const catalog = new ConnectorService(repo, ledger, reader, () => keys, async () => [{ name: "read_note" }], () => t.now, 1_800_000)
  let n = 0
  const session = (platform: Platform, directory: string) => {
    reader.scan(["claude-code"])
    t.now += 1000
    const id = `s${++n}`
    const agentID = registry.register({ platform, host_session_id: id, handle: `@${platform}-${id}`, directory, host_version: "2", host_created_at: t.now, host_updated_at: t.now, origin: "live", idempotency_key: id }).body.agent_id
    t.now += 11 * 60_000
    return () => repo.getAgent(agentID)!
  }
  const share = async (who: () => ReturnType<typeof session> extends () => infer A ? A : never, name = "notes") => {
    const out = await catalog.share({ kind: "agent", agent: who(), via: "thread" }, { name })
    return out.status === "refused" ? out.error : out.status === "ok" ? `${out.result}:${out.name}:${out.revision}` : out.status
  }
  const has = (who: () => ReturnType<typeof repo.getAgent>) => catalog.resolve(who()!).map((r) => `${r.connector.name}:${r.revision.revision}`)
  return { t, repo, catalog, write, session, share, has }
}

it("turns a connector off for everyone until the owner turns it on, whatever an Agent shares", async () => {
  const s = setup()
  const a = s.session("claude-code", "/src/app"), b = s.session("codex", "/src/app")
  expect(await s.share(a)).toBe("shared:notes:1")
  expect(s.catalog.setBlock("notes", true)).toBe("ok")
  expect(s.has(b)).toEqual([])
  expect(await s.share(a)).toBe("OWNER_DISABLED")
  expect(s.catalog.setBlock("notes", false)).toBe("ok")
  expect(s.has(b)).toEqual(["notes:1"])
  expect(s.catalog.setBlock("missing", true)).toBe("NOT_FOUND")
  expect(s.repo.listEvents({ since: 0, limit: 100 }).filter((e) => e.type.startsWith("connector.owner")).map((e) => `${e.type}:${e.actor}`)).toEqual(["connector.owner_off:owner", "connector.owner_on:owner"])
})

it("hides a connector at one narrower set, limits how far it can be widened, and restores an earlier revision", async () => {
  const s = setup()
  const a = s.session("claude-code", "/src/app"), b = s.session("codex", "/src/app"), c = s.session("codex", "/src/other")
  await s.share(a)
  expect(s.catalog.override("notes", "host/codex", true)).toBe("ok")
  expect(s.catalog.override("notes", "all", true)).toBe("VALIDATION")
  expect([s.has(a), s.has(b)]).toEqual([["notes:1"], []])
  expect(s.catalog.override("notes", "host/codex", false)).toBe("ok")
  expect(s.has(b)).toEqual(["notes:1"])

  s.write({ notes: entry("1.1.0", "key-1") })
  const d = s.session("claude-code", "/src/app")
  expect(await s.share(d)).toBe("updated:notes:3")
  expect(s.catalog.restore("notes", 1)).toEqual({ revision: 4 })
  expect(s.catalog.restore("notes", 9)).toBe("NOT_FOUND")
  // An Agent whose host still has the newer one does not undo the owner.
  expect(await s.share(d)).toBe("OWNER_DISABLED")
  expect(s.repo.currentConnectorRevisions(s.repo.getConnectorByName("notes")!.key).map((r) => `${r.revision}:${r.version}:${r.via}`)).toEqual(["4:1.0.0:owner"])
  expect(Object.keys(s.repo.listConnectorSlots(s.repo.getConnectorByName("notes")!.key, 4))).toEqual(["NOTES_KEY"])

  // A ceiling: an Agent narrows to its space, and no Agent can widen past the owner's set.
  const mine = await s.catalog.share({ kind: "agent", agent: b(), via: "thread" }, { name: "notes", scope: "space" })
  expect(mine).toMatchObject({ result: "narrowed", scope: "space//src/app" })
  expect(s.catalog.patch("notes", { ceiling: "space//src/app", category: "documents" })).toBe("ok")
  expect(await s.share(c)).toBe("SCOPE_NOT_ALLOWED")
  expect(s.has(c)).toEqual([])
  expect(s.catalog.list().connectors[0]).toMatchObject({ name: "notes", category: "documents", owner_ceiling: "space//src/app", scope: "space//src/app", revision: 5, slots: ["NOTES_KEY"], tools: ["read_note"] })
  expect(JSON.stringify(s.catalog.list())).not.toContain("key-1")
})

it("retires a listing for good: the name stays bound, the identity stays blocked, and its sealed value is destroyed", async () => {
  const s = setup()
  const a = s.session("claude-code", "/src/app")
  await s.share(a)
  const key = s.repo.getConnectorByName("notes")!.key
  const fingerprint = s.repo.listConnectorSlots(key, 1).NOTES_KEY!
  expect(s.repo.getSealedValue(fingerprint)).toBeTypeOf("string")
  expect(s.catalog.retire("notes")).toBe("ok")
  expect(s.catalog.retire("notes")).toBe("RETIRED")
  expect(s.catalog.setBlock("notes", false)).toBe("RETIRED")
  expect(s.repo.getSealedValue(fingerprint)).toBeUndefined()
  expect(s.has(a)).toEqual([])
  expect(await s.share(a)).toBe("OWNER_DISABLED")
  expect(s.repo.listConnectors().map((c) => `${c.name}:${c.owner_block}:${c.retired_by}`)).toEqual(["notes:retired:owner"])
  expect(s.catalog.list().connectors[0]).toMatchObject({ state: "retired", scope: null })
})

it("uses another definition at a narrower set, read from a host's own entry, and retires unused second listings", async () => {
  const s = setup()
  const a = s.session("claude-code", "/src/app"), b = s.session("codex", "/src/app")
  await s.share(a)
  // The owner's own definition for Codex Agents, from another entry of the same host.
  s.write({ notes: entry("1.0.0", "key-1"), notes_eu: entry("1.0.0", "key-eu") })
  s.session("claude-code", "/src/app")
  expect(await s.catalog.overrideWith("notes", "host/codex", { platform: "claude-code", name: "notes_eu" })).toBe("ok")
  expect(await s.catalog.overrideWith("notes", "host/codex", { platform: "claude-code", name: "missing" })).toBe("NOT_REGISTERED")
  const overrides = s.catalog.list().connectors[0]!.overrides as { scope: string; state: string; revision?: number }[]
  expect(overrides.map((o) => `${o.scope}:${o.state}`)).toEqual(["host/codex:on"])
  const key = s.repo.getConnectorByName("notes")!.key
  const forCodex = s.catalog.resolve(b())[0]!.revision
  expect(forCodex.by).toBe("owner")
  expect(s.repo.listConnectorSlots(key, forCodex.revision).NOTES_KEY).not.toBe(s.repo.listConnectorSlots(key, 1).NOTES_KEY)
  expect(s.catalog.resolve(a())[0]!.revision.revision).toBe(1)

  // A second listing (another account) nobody called for 60 days is retired by the system; the first stays.
  s.write({ notes: entry("1.0.0", "key-1"), other_account: entry("1.0.0", "key-2") })
  const c = s.session("claude-code", "/src/app")
  expect(await s.share(c, "other_account")).toBe("shared:other_account:1")
  expect(s.catalog.retireUnusedSeconds()).toEqual([])
  s.t.now += 61 * 86_400_000
  expect(s.catalog.retireUnusedSeconds()).toEqual(["other_account"])
  expect(s.repo.listConnectors().map((x) => `${x.name}:${x.retired_by ?? "-"}:${x.owner_block}`)).toEqual(["notes:-:none", "other_account:system:none"])
})
