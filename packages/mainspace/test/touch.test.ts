import { describe, expect, it } from "vitest"
import { LOCAL_PRINCIPAL_ID, type RegisterRequest } from "@masp/shared"
import { SqliteRepository } from "../src/db/sqlite.js"
import { Ledger } from "../src/services/ledger.js"
import { RegistryService } from "../src/services/registry.js"

const MIN = 60_000
let now = 100 * MIN

function setup() {
  const repo = SqliteRepository.open(":memory:")
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "t", 0)
  const registry = new RegistryService(repo, new Ledger(repo), () => now, 10 * MIN)
  const req = (id: string, over: Partial<RegisterRequest> = {}): RegisterRequest => ({
    platform: "opencode", host_session_id: id, handle: "@opencode-0000", directory: "C:/a", host_version: "2",
    host_created_at: 0, host_updated_at: 0, origin: "live", idempotency_key: id, ...over,
  })
  return { repo, registry, req }
}

describe("RegistryService.touch", () => {
  it("presence is derived from last_seen against the active window, for reads, filters and counts", () => {
    const { registry, req } = setup()
    const live = registry.register(req("live")).body.agent_id
    const recent = registry.register(req("recent", { origin: "backfill", host_updated_at: now - 3 * MIN })).body.agent_id
    const stale = registry.register(req("stale", { origin: "backfill", host_updated_at: now - 30 * MIN })).body.agent_id

    expect(registry.get(live)!.presence).toBe("online")
    expect(registry.get(recent)!.presence).toBe("online")   // backfilled but active 3 minutes ago
    expect(registry.get(stale)!.presence).toBe("offline")
    expect(registry.list({ limit: 10, presence: "online" }).agents.map((a) => a.agent_id).sort()).toEqual([live, recent].sort())
    expect(registry.list({ limit: 10, presence: "offline" }).agents.map((a) => a.agent_id)).toEqual([stale])
    expect(registry.principal()!.agents.online).toBe(2)

    now += 11 * MIN   // nothing happened for 11 minutes
    expect(registry.get(live)!.presence).toBe("offline")
    expect(registry.principal()!.agents.online).toBe(0)
  })

  it("touch moves last_seen forward, never back, and writes agent.online only on the offline-to-online transition", () => {
    const { repo, registry, req } = setup()
    const id = registry.register(req("s", { origin: "backfill", host_updated_at: now - 30 * MIN })).body.agent_id
    const events = () => repo.listEvents({ since: 0, limit: 50 }).filter((e) => e.type === "agent.online")
    expect(events()).toHaveLength(0)
    expect(repo.getAgent(id)!.first_online_at).toBeNull()

    const a = registry.touch(id, now)!
    expect(a.presence).toBe("online")
    expect(a.last_seen).toBe(now)
    expect(a.first_online_at).toBe(now)
    expect(events()).toHaveLength(1)
    expect(events()[0]!.actor).toBe(id)
    expect(events()[0]!.payload).toEqual({ at: now, via: "activity" })

    registry.touch(id, now + MIN)       // still online: no second event
    expect(events()).toHaveLength(1)
    registry.touch(id, now - 5 * MIN)   // an older timestamp never moves last_seen back
    expect(registry.get(id)!.last_seen).toBe(now + MIN)
    expect(registry.touch("agt_missing", now)).toBeUndefined()
  })

  it("mirrors the host's title when one is reported, keeps it otherwise, and writes no event for it", () => {
    const { repo, registry, req } = setup()
    const id = registry.register(req("s")).body.agent_id   // live sessions register before OpenCode names them
    expect(registry.get(id)!.title).toBeNull()
    const events = () => repo.listEvents({ since: 0, limit: 50 }).length

    const n = events()
    expect(registry.touch(id, now, "Greeting exchange")!.title).toBe("Greeting exchange")
    expect(registry.touch(id, now + 1)!.title).toBe("Greeting exchange")
    expect(registry.touch(id, now + 2, "Renamed by hand")!.title).toBe("Renamed by hand")
    expect(events()).toBe(n)
  })

  it("mirrors the work line with its own timestamp, only when it changes, and writes no event for it", () => {
    const { repo, registry, req } = setup()
    const id = registry.register(req("s")).body.agent_id
    const n = repo.listEvents({ since: 0, limit: 50 }).length
    const a = registry.touch(id, now, undefined, "draft the adjudicator test cases")!
    expect(a.working_on).toBe("draft the adjudicator test cases")
    expect(a.working_on_at).toBe(now)
    expect(registry.touch(id, now + MIN, undefined, "draft the adjudicator test cases")!.working_on_at).toBe(now)   // same work: age keeps counting
    const b = registry.touch(id, now + 2 * MIN, undefined, "run the suite")!
    expect(b.working_on_at).toBe(now + 2 * MIN)
    expect(registry.touch(id, now + 3 * MIN)!.working_on).toBe("run the suite")                                  // absent: kept
    expect(repo.listEvents({ since: 0, limit: 50 }).length).toBe(n)
  })
})
