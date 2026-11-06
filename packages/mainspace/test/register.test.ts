import { describe, expect, it } from "vitest"
import { LOCAL_PRINCIPAL_ID, type RegisterRequest } from "@masp/shared"
import { SqliteRepository } from "../src/db/sqlite.js"
import { Ledger } from "../src/services/ledger.js"
import { RegistryService } from "../src/services/registry.js"

function setup(now = 1_000_000) {
  const repo = SqliteRepository.open(":memory:")
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "test", now)
  const registry = new RegistryService(repo, new Ledger(repo), () => now)
  return { repo, registry }
}

function req(over: Partial<RegisterRequest> = {}): RegisterRequest {
  return {
    platform: "opencode",
    host_session_id: "ses_a",
    handle: "@opencode-aaaa",
    title: "Fix login",
    directory: "C:/src/app",
    project_id: "prj_1",
    model: { providerID: "anthropic", id: "claude" },
    host_version: "2.3.1",
    host_created_at: 900_000,
    host_updated_at: 950_000,
    origin: "live",
    idempotency_key: "ses_a",
    ...over,
  }
}

describe("RegistryService.register", () => {
  it("live: creates online, returns the key once, writes registered then online with the agent as actor", () => {
    const { repo, registry } = setup()
    const r = registry.register(req())
    expect(r.created).toBe(true)
    if (!r.body.created) throw new Error("expected created")
    expect(r.body.agent_key).toMatch(/^mk_/)
    expect(r.body.kind).toBe("thread")
    expect(r.body.parent_agent_id).toBeNull()

    const row = repo.getAgent(r.body.agent_id)!
    expect(row.presence).toBe("online")
    expect(row.last_seen).toBe(1_000_000)
    expect(row.first_online_at).toBe(1_000_000)
    expect(row.agent_key_hash).toHaveLength(64)
    expect(row.agent_key_hash).not.toContain(r.body.agent_key)

    const events = repo.listEvents({ since: 0, limit: 10 })
    expect(events.map((e) => e.type)).toEqual(["agent.registered", "agent.online"])
    expect(events[0]!.actor).toBe(LOCAL_PRINCIPAL_ID)
    expect(events[1]!.actor).toBe(r.body.agent_id)
    expect(JSON.stringify(events)).not.toContain(r.body.agent_key)
    expect(JSON.stringify(events)).not.toContain(row.agent_key_hash)
  })

  it("never puts the host session title into the ledger: events are owner-visible history (privacy P1)", () => {
    const { repo, registry } = setup()
    registry.register(req({ title: "Ask about my medical results", origin: "backfill" }))
    const id = registry.register(req({ host_session_id: "ses_b", idempotency_key: "ses_b", title: "Ask about my medical results" })).body.agent_id
    registry.touch(id, 2_000_000, "Renamed private question")
    const events = repo.listEvents({ since: 0, limit: 50 })
    expect(events.map((e) => e.type)).toEqual(["agent.registered", "agent.registered", "agent.online"])
    for (const e of events) expect(e.payload).not.toHaveProperty("title")
    expect(JSON.stringify(events)).not.toMatch(/medical|private question/)
  })

  it("backfill: creates offline with last_seen from the host, registered only, no online event", () => {
    const { repo, registry } = setup()
    const r = registry.register(req({ origin: "backfill" }))
    const row = repo.getAgent(r.body.agent_id)!
    expect(row.presence).toBe("offline")
    expect(row.last_seen).toBe(950_000)
    expect(row.first_online_at).toBeNull()
    const events = repo.listEvents({ since: 0, limit: 10 })
    expect(events.map((e) => e.type)).toEqual(["agent.registered"])
    expect(events[0]!.payload).toMatchObject({ origin: "backfill", alive_from: 900_000, last_seen: 950_000 })
  })

  it("is idempotent: a second call returns 200 shape without a key and writes no event", () => {
    const { repo, registry } = setup()
    const first = registry.register(req())
    const second = registry.register(req())
    expect(second.created).toBe(false)
    expect(second.body.agent_id).toBe(first.body.agent_id)
    expect("agent_key" in second.body).toBe(false)
    expect(repo.listEvents({ since: 0, limit: 10 })).toHaveLength(2)
  })

  it("subagent with parent present: links immediately and has its own key", () => {
    const { registry } = setup()
    const parent = registry.register(req())
    const child = registry.register(req({ host_session_id: "ses_b", host_parent_session_id: "ses_a", idempotency_key: "ses_b" }))
    if (!parent.body.created || !child.body.created) throw new Error("expected created")
    expect(child.body.kind).toBe("subagent")
    expect(child.body.parent_agent_id).toBe(parent.body.agent_id)
    expect(child.body.agent_key).not.toBe(parent.body.agent_key)
  })

  it("subagent before parent: parent_agent_id is null, then backfilled with agent.parent_linked when the parent registers", () => {
    const { repo, registry } = setup()
    const child = registry.register(req({ host_session_id: "ses_b", host_parent_session_id: "ses_a", idempotency_key: "ses_b" }))
    expect(child.body.parent_agent_id).toBeNull()

    const parent = registry.register(req())
    expect(repo.getAgent(child.body.agent_id)!.parent_agent_id).toBe(parent.body.agent_id)
    const linked = repo.listEvents({ since: 0, limit: 10 }).filter((e) => e.type === "agent.parent_linked")
    expect(linked).toHaveLength(1)
    expect(linked[0]!.subject_id).toBe(child.body.agent_id)
    expect(linked[0]!.payload).toEqual({ parent_agent_id: parent.body.agent_id })
  })
})
