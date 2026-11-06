import { describe, expect, it } from "vitest"
import { AgentsInput, LOCAL_PRINCIPAL_ID, type RegisterRequest } from "@masp/shared"
import { SqliteRepository } from "../src/db/sqlite.js"
import { DiscoveryService } from "../src/services/discovery.js"
import { Ledger } from "../src/services/ledger.js"
import { RegistryService } from "../src/services/registry.js"
import { forViewer, viewerOf } from "../src/services/viewer.js"

const MIN = 60_000
const now = 100 * MIN

function setup() {
  const repo = SqliteRepository.open(":memory:")
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "t", 0)
  const ledger = new Ledger(repo)
  const registry = new RegistryService(repo, ledger, () => now, 10 * MIN)
  const discovery = new DiscoveryService(repo, ledger, registry, () => now, 10 * MIN, 200)
  const add = (id: string, over: Partial<RegisterRequest> = {}) =>
    registry.register({
      platform: "claude-code", host_session_id: id, handle: `@claude-${id}`, directory: "C:\\src\\App", host_version: "2",
      host_created_at: now, host_updated_at: now, origin: "live", idempotency_key: id, ...over,
    }).body.agent_id
  return { registry, discovery, add }
}

describe("forViewer", () => {
  it("gives the title to agent-side callers only: an Agent or a platform adapter, never the owner or an anonymous caller", () => {
    expect(viewerOf({ kind: "agent", principalID: LOCAL_PRINCIPAL_ID, agentID: "agt_1", sessionID: "s" })).toBe("agent")
    expect(viewerOf({ kind: "adapter", platform: "codex" })).toBe("agent")
    expect(viewerOf({ kind: "human", principalID: LOCAL_PRINCIPAL_ID })).toBe("owner")
    expect(viewerOf(undefined)).toBe("owner")
    const view = { handle: "@a", title: "Ask about my medical results", title_source: "host" as const, summary: "Reviewing docs" }
    expect(forViewer(view, "agent")).toBe(view)
    expect(forViewer(view, "owner")).toEqual({ handle: "@a", title: null, title_source: null, summary: "Reviewing docs" })
    expect(view.title).toBe("Ask about my medical results")                          // the stored view is not changed
    // A title the Agent set itself is its own words about its work: everyone sees it.
    const own = { handle: "@a", title: "Lab report schema", title_source: "agent" as const, summary: "Reviewing docs" }
    expect(forViewer(own, "owner")).toBe(own)
  })

  it("an Agent's own title replaces the host's for every viewer, and clearing it brings back the host's for Agents only", () => {
    const { registry, discovery, add } = setup()
    const id = add("bbbb", { title: "Ask about my medical results" })
    const ownerEntry = () => discovery.active({}, "owner").active.find((e) => e.agent_id === id)!
    const agentEntry = () => discovery.active({}, "agent").active.find((e) => e.agent_id === id)!
    discovery.describe(id, { title: "Lab report schema" })
    expect(ownerEntry()).toMatchObject({ title: "Lab report schema", title_source: "agent" })
    expect(agentEntry()).toMatchObject({ title: "Lab report schema", title_source: "agent" })
    expect(registry.get(id)).toMatchObject({ title: "Lab report schema", title_source: "agent" })
    registry.touch(id, now, "Renamed by the host")                                    // a host report never overwrites it
    expect(agentEntry().title).toBe("Lab report schema")
    expect(discovery.directory(AgentsInput.parse({ query: "lab report" }), "owner").agents.map((e) => e.agent_id)).toEqual([id])
    discovery.describe(id, { title: "" })
    expect(ownerEntry()).toMatchObject({ title: null, title_source: null })
    expect(agentEntry()).toMatchObject({ title: "Renamed by the host", title_source: "host" })
  })

  it("applies to the active table and the directory, whose owner search never matches a title", () => {
    const { registry, discovery, add } = setup()
    const id = add("aaaa", { title: "Ask about my medical results" })
    const agent = discovery.active({}, "agent").active.find((e) => e.agent_id === id)!
    const owner = discovery.active({}, "owner").active.find((e) => e.agent_id === id)!
    expect(agent.title).toBe("Ask about my medical results")
    expect(owner.title).toBeNull()
    expect(owner.handle).toBe(agent.handle)
    expect(discovery.active({}, "owner").etag).not.toBe(discovery.active({}, "agent").etag)

    discovery.describe(id, { summary: "Reviewing lab report format" })
    const find = (query: string | undefined, viewer: "agent" | "owner") => discovery.directory(AgentsInput.parse(query ? { query } : {}), viewer).agents
    expect(find("medical", "agent").map((e) => e.agent_id)).toEqual([id])
    expect(find("medical", "owner")).toEqual([])                                     // a query cannot reveal a title
    expect(find("lab report", "owner").map((e) => e.agent_id)).toEqual([id])
    expect(find(undefined, "owner").every((e) => e.title === null)).toBe(true)
    expect(registry.get(id)!.title).toBe("Ask about my medical results")              // stored for Agents, unchanged
  })
})
