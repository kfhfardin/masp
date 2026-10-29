import { describe, expect, it } from "vitest"
import { LOCAL_PRINCIPAL_ID, type RegisterRequest } from "@masp/shared"
import { SqliteRepository } from "../src/db/sqlite.js"
import { DiscoveryService } from "../src/services/discovery.js"
import { Ledger } from "../src/services/ledger.js"
import { RegistryService } from "../src/services/registry.js"

const MIN = 60_000
let now = 100 * MIN

function setup() {
  const repo = SqliteRepository.open(":memory:")
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "t", 0)
  const ledger = new Ledger(repo)
  const registry = new RegistryService(repo, ledger, () => now, 10 * MIN)
  const discovery = new DiscoveryService(repo, ledger, registry, () => now, 10 * MIN, 200)
  const add = (id: string, over: Partial<RegisterRequest> = {}) =>
    registry.register({
      platform: "opencode", host_session_id: id, handle: `@opencode-${id}`, directory: "C:\\src\\App", host_version: "2",
      host_created_at: now, host_updated_at: now, origin: "live", idempotency_key: id, ...over,
    }).body.agent_id
  return { registry, discovery, add }
}

describe("DiscoveryService.active", () => {
  it("lists only agents inside the window, newest first, with space, parent handle, work line and ages; the directory lists everyone", () => {
    const { registry, discovery, add } = setup()
    const old = add("old", { origin: "backfill", host_updated_at: now - 30 * MIN })
    const parent = add("pppp")
    now += 2 * MIN
    const child = add("cccc", { host_parent_session_id: "pppp", platform: "opencode" })
    registry.touch(child, now, undefined, "find where timeouts are configured")
    now += 1 * MIN
    registry.touch(parent, now)

    const view = discovery.active()
    expect(view.window_min).toBe(10)
    expect(view.total_agents).toBe(3)
    expect(view.active.map((e) => e.agent_id)).toEqual([parent, child])           // old is outside the window
    expect(view.active[1]).toMatchObject({
      parent_handle: "@opencode-pppp",
      space: { key: "c:/src/app", name: "App" },
      working_on: "find where timeouts are configured",
      working_on_ago_s: 60,
      seen_ago_s: 60,
      presence: "online",
    })
    expect(view.active[0]!.seen_ago_s).toBe(0)

    const all = discovery.directory({ active_only: false, limit: 50, agent_id: child })
    expect(all.agents.map((e) => e.agent_id)).toEqual([parent, child, old])
    expect(all.agents[2]!.presence).toBe("offline")
    expect(all.agents.find((e) => e.agent_id === child)!.self).toBe(true)
    expect(all.total).toBe(3)
    expect(all.total_active).toBe(2)
    expect(discovery.directory({ active_only: true, limit: 50 }).agents.map((e) => e.agent_id)).toEqual([parent, child])
    expect(discovery.directory({ active_only: false, limit: 50, query: "timeouts" }).agents.map((e) => e.agent_id)).toEqual([child])
    expect(discovery.directory({ active_only: false, limit: 50, space: "c:/elsewhere" }).agents).toEqual([])
  })

  it("the etag changes when something visible changes and not when only time passes; window_min can narrow, not widen", () => {
    const { registry, discovery, add } = setup()
    const a = add("aaaa")
    const e1 = discovery.active().etag
    now += 1 * MIN
    expect(discovery.active().etag).toBe(e1)                                    // ages moved, nothing visible did
    discovery.describe(a, { summary: "reviewing the spec" })
    const e2 = discovery.active().etag
    expect(e2).not.toBe(e1)
    registry.touch(a, now, "Fix login redirect")
    expect(discovery.active().etag).not.toBe(e2)

    now += 5 * MIN
    expect(discovery.active({ windowMin: 1 }).active).toEqual([])               // narrowed: a is 5 min quiet
    expect(discovery.active({ windowMin: 60 }).window_min).toBe(10)             // never wider than the server's
    expect(discovery.whoami(a)).toMatchObject({ agent_id: a, self: true, origin: "live", summary: "reviewing the spec" })
  })
})
