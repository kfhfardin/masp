import { describe, expect, it } from "vitest"
import { LOCAL_PRINCIPAL_ID, type RegisterRequest } from "@masp/shared"
import { SqliteRepository } from "../src/db/sqlite.js"
import { Ledger } from "../src/services/ledger.js"
import { RegistryService } from "../src/services/registry.js"

function setup() {
  const repo = SqliteRepository.open(":memory:")
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "test", 0)
  // Clock far ahead of the fixtures' host timestamps, so backfilled rows are stale (offline) and live rows online.
  const registry = new RegistryService(repo, new Ledger(repo), () => 100 * 60_000)
  const base: RegisterRequest = {
    platform: "opencode",
    host_session_id: "",
    handle: "@opencode-0000",
    directory: "C:/a",
    host_version: "2",
    host_created_at: 0,
    host_updated_at: 0,
    origin: "live",
    idempotency_key: "",
  }
  const add = (id: string, createdAt: number, over: Partial<RegisterRequest> = {}) =>
    registry.register({ ...base, host_session_id: id, idempotency_key: id, host_created_at: createdAt, host_updated_at: createdAt, ...over }).body.agent_id
  return { registry, add }
}

describe("RegistryService.list", () => {
  it("orders by last_seen desc (most recently active first), paginates with a cursor, and never exposes the key hash", () => {
    const { registry, add } = setup()
    // Backfilled rows take last_seen from host_updated_at, so the fixture controls the ranking.
    const ids = [add("s1", 100, { origin: "backfill" }), add("s2", 300, { origin: "backfill" }), add("s3", 200, { origin: "backfill" })]

    const page1 = registry.list({ limit: 2 })
    expect(page1.agents.map((a) => a.agent_id)).toEqual([ids[1], ids[2]])
    expect(page1.next_cursor).not.toBeNull()
    expect(JSON.stringify(page1)).not.toContain("agent_key_hash")

    const page2 = registry.list({ limit: 2, cursor: page1.next_cursor! })
    expect(page2.agents.map((a) => a.agent_id)).toEqual([ids[0]])
    expect(page2.next_cursor).toBeNull()

    registry.touch(ids[0]!, 400)   // activity moves the oldest thread to the top
    expect(registry.list({ limit: 3 }).agents.map((a) => a.agent_id)).toEqual([ids[0], ids[1], ids[2]])
  })

  it("filters by kind, origin, presence, directory, and parent_agent_id", () => {
    const { registry, add } = setup()
    const parent = add("p", 100, { directory: "C:/x" })
    const child = add("c", 200, { host_parent_session_id: "p", directory: "C:/x" })
    add("h", 50, { origin: "backfill", directory: "C:/y" })

    expect(registry.list({ limit: 10, kind: "subagent" }).agents.map((a) => a.agent_id)).toEqual([child])
    expect(registry.list({ limit: 10, origin: "backfill" }).agents).toHaveLength(1)
    expect(registry.list({ limit: 10, presence: "offline" }).agents).toHaveLength(1)
    expect(registry.list({ limit: 10, directory: "C:/x" }).agents).toHaveLength(2)
    expect(registry.list({ limit: 10, parent_agent_id: parent }).agents.map((a) => a.agent_id)).toEqual([child])
  })
})
