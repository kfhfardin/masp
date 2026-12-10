import { randomBytes } from "node:crypto"
import { join } from "node:path"
import { expect, it } from "vitest"
import { LOCAL_PRINCIPAL_ID } from "@masp/shared"
import { SqliteRepository } from "../src/db/sqlite.js"
import { ConnectorService } from "../src/services/catalog.js"
import type { ToolInfo } from "../src/services/connectors.js"
import { HostConfigReader } from "../src/services/hostConfig.js"
import { Ledger } from "../src/services/ledger.js"
import { RegistryService } from "../src/services/registry.js"
import { openValue } from "../src/services/seal.js"

// ConnectorService.replaceCredential (LLD 15 §16 phase 2 step 2): the owner replaces one sealed value without sharing
// again. It must come up with it; the next revision carries it; the host's old key never comes back by a share.
const home = join("/", "home", "u")
const entry = (token: string) => ({ command: "npx", args: ["-y", "@acme/notes@1.0.0"], env: { NOTES_KEY: token } })

function setup() {
  const t = { now: 1_800_000_000_000 }
  const content: Record<string, string> = { [join(home, ".claude.json")]: JSON.stringify({ mcpServers: { notes: entry("key-1") } }) }
  const repo = SqliteRepository.open(":memory:")
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "ana", 0)
  const ledger = new Ledger(repo)
  const registry = new RegistryService(repo, ledger, () => t.now, 600_000)
  const reader = new HostConfigReader(repo, { home, read: (path) => content[path] }, () => t.now)
  const keys = { seal: randomBytes(32), fingerprint: randomBytes(32) }
  const probe = { accept: new Set(["key-1", "key-2"]), tools: [{ name: "read_note" }] as ToolInfo[], seen: [] as Record<string, string>[] }
  const catalog = new ConnectorService(repo, ledger, reader, () => keys, async (_d, values) => {
    probe.seen.push(values)
    if (!probe.accept.has(values.NOTES_KEY!)) throw new Error("unauthorized")
    return probe.tools
  }, () => t.now, 1_800_000)
  const stopped: string[] = []
  catalog.onStop((key) => stopped.push(key))
  reader.scan(["claude-code"])
  t.now += 1000
  const agentID = registry.register({ platform: "claude-code", host_session_id: "s1", handle: "@claude-s1", directory: "/src/app", host_version: "2", host_created_at: t.now, host_updated_at: t.now, origin: "live", idempotency_key: "s1" }).body.agent_id
  t.now += 11 * 60_000
  const share = async () => {
    const out = await catalog.share({ kind: "agent", agent: repo.getAgent(agentID)!, via: "thread" }, { name: "notes" })
    return out.status === "refused" ? out.error : out.status === "ok" ? `${out.result}:${out.revision}` : out.status
  }
  const key = () => repo.getConnectorByName("notes")!.key
  const value = (revision: number) => { const f = repo.listConnectorSlots(key(), revision).NOTES_KEY!; return openValue(keys.seal, f, repo.getSealedValue(f)!) }
  return { t, repo, catalog, probe, share, key, value, stopped, agentID }
}

it("replaces a key after the connector comes up with it, stops running copies, and keeps the host's old key out", async () => {
  const s = setup()
  expect(await s.share()).toBe("shared:1")
  expect(await s.catalog.replaceCredential("notes", "NOTES_KEY", "key-2")).toEqual({ revision: 2, result: "updated" })
  expect(s.probe.seen.at(-1)).toEqual({ NOTES_KEY: "key-2" })
  expect(s.value(2)).toBe("key-2")
  expect(s.stopped).toEqual([s.key()])
  expect(s.repo.currentConnectorRevisions(s.key()).map((r) => `${r.revision}:${r.via}`)).toEqual(["2:owner"])
  // The same value again changes nothing.
  expect(await s.catalog.replaceCredential("notes", "NOTES_KEY", "key-2")).toEqual({ revision: 2, result: "unchanged" })
  // The host entry still holds key-1: an Agent's share does not put it back over the owner's.
  expect(await s.share()).toBe("OWNER_DISABLED")
  expect(s.value(2)).toBe("key-2")
  // Recorded by slot name, never by value.
  const events = JSON.stringify(s.repo.listEvents({ since: 0, limit: 100 }))
  expect(events).toContain("connector.credential_replaced")
  expect(events + JSON.stringify(s.catalog.list())).not.toContain("key-2")
})

it("refuses a value the connector does not come up with, an unknown slot, an empty value and a retired listing", async () => {
  const s = setup()
  await s.share()
  expect(await s.catalog.replaceCredential("notes", "NOTES_KEY", "wrong")).toBe("CONNECTOR_UNAVAILABLE")
  expect(s.repo.currentConnectorRevisions(s.key()).map((r) => r.revision)).toEqual([1])
  expect(await s.catalog.replaceCredential("notes", "OTHER", "key-2")).toBe("VALIDATION")
  expect(await s.catalog.replaceCredential("notes", "NOTES_KEY", "")).toBe("VALIDATION")
  expect(await s.catalog.replaceCredential("notes", "oauth:access_token", "x")).toBe("SIGN_IN_MANAGED")
  expect(await s.catalog.replaceCredential("missing", "NOTES_KEY", "key-2")).toBe("NOT_FOUND")
  // A tool in use that is gone with the new value: nothing changes.
  s.repo.addConnectorUse(s.key(), "read_note", s.agentID, Math.floor(s.t.now / 86_400_000), { calls: 1 })
  s.probe.tools = [{ name: "list_notes" }]
  expect(await s.catalog.replaceCredential("notes", "NOTES_KEY", "key-2")).toBe("UPDATE_WOULD_BREAK")
  expect(s.repo.currentConnectorRevisions(s.key()).map((r) => r.revision)).toEqual([1])
  s.catalog.retire("notes")
  expect(await s.catalog.replaceCredential("notes", "NOTES_KEY", "key-2")).toBe("RETIRED")
})
