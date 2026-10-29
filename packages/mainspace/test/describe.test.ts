import { describe, expect, it } from "vitest"
import { LOCAL_PRINCIPAL_ID, type RegisterRequest } from "@masp/shared"
import { SqliteRepository } from "../src/db/sqlite.js"
import { DiscoveryService, HandleTaken } from "../src/services/discovery.js"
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
  const discovery = new DiscoveryService(repo, ledger, registry, () => now, 10 * MIN)
  const add = (id: string, over: Partial<RegisterRequest> = {}) =>
    registry.register({
      platform: "opencode", host_session_id: id, handle: `@opencode-${id}`, directory: "C:/src/app", host_version: "2",
      host_created_at: now, host_updated_at: now, origin: "live", idempotency_key: id, ...over,
    }).body.agent_id
  const described = () => repo.listEvents({ since: 0, limit: 100 }).filter((e) => e.type === "agent.described")
  return { repo, registry, discovery, add, described }
}

describe("DiscoveryService.describe", () => {
  it("sets handle and summary, logs agent.described with the agent as actor, and a no-op writes nothing", () => {
    const { discovery, add, described } = setup()
    const a = add("aaaa")
    const out = discovery.describe(a, { handle: "@ana-auth", summary: "  moving the OAuth callback;\n tests next  " })!
    expect(out.handle).toBe("@ana-auth")
    expect(out.summary).toBe("moving the OAuth callback; tests next")   // one line, trimmed
    expect(described()).toHaveLength(1)
    expect(described()[0]!.actor).toBe(a)
    expect(described()[0]!.payload).toEqual({ handle: { from: "@opencode-aaaa", to: "@ana-auth" }, summary: { from: null, to: "moving the OAuth callback; tests next" } })

    discovery.describe(a, { handle: "@ana-auth", summary: "moving the OAuth callback; tests next" })   // same values
    expect(described()).toHaveLength(1)
    expect(discovery.describe(a, { summary: "" })!.summary).toBeNull()                                 // empty clears
    expect(described()[1]!.payload).toEqual({ summary: { from: "moving the OAuth callback; tests next", to: null } })
    expect(discovery.describe("agt_missing", { summary: "x" })).toBeUndefined()
  })

  it("refuses a handle held by another active agent, allows a stale agent's handle, and never touches last_seen", () => {
    const { registry, discovery, add } = setup()
    const a = add("aaaa")
    const b = add("bbbb")
    discovery.describe(a, { handle: "@shared" })
    expect(() => discovery.describe(b, { handle: "@shared" })).toThrow(HandleTaken)
    try { discovery.describe(b, { handle: "@shared" }) } catch (e) { expect((e as HandleTaken).by).toBe(a) }
    expect(discovery.describe(a, { handle: "@shared" })!.handle).toBe("@shared")   // your own handle is never "taken"

    now += 11 * MIN                                                               // a goes quiet
    registry.touch(b, now)
    expect(discovery.describe(b, { handle: "@shared" })!.handle).toBe("@shared")   // stale holder: taken over
    expect(registry.get(a)!.last_seen).toBe(now - 11 * MIN)                        // describe is not activity
  })
})
