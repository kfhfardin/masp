import { describe, expect, it } from "vitest"
import { LOCAL_PRINCIPAL_ID } from "@masp/shared"
import type { AgentRow } from "../src/db/repository.js"
import { SqliteRepository } from "../src/db/sqlite.js"

function row(id: string, over: Partial<AgentRow> = {}): AgentRow {
  return {
    id,
    principal_id: LOCAL_PRINCIPAL_ID,
    parent_agent_id: null,
    kind: "thread",
    platform: "opencode",
    host_session_id: id,
    host_parent_session_id: null,
    handle: "@opencode-0000",
    title: null,
    directory: "C:/a",
    project_id: null,
    model_provider: null,
    model_id: null,
    host_version: "2",
    agent_key_hash: "0".repeat(64),
    origin: "live",
    presence: "online",
    created_at: 1,
    host_created_at: 1,
    host_updated_at: 1,
    last_seen: 1,
    first_online_at: 1,
    ...over,
  }
}

describe("SqliteRepository.linkWaitingChildren", () => {
  it("links only the waiting children of the given parent and returns them", () => {
    const repo = SqliteRepository.open(":memory:")
    repo.migrate()
    repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "t", 0)
    repo.insertAgent(row("agt_parent"))
    repo.insertAgent(row("agt_other"))
    repo.insertAgent(row("agt_c1", { kind: "subagent", host_parent_session_id: "agt_parent" }))
    repo.insertAgent(row("agt_c2", { kind: "subagent", host_parent_session_id: "agt_parent" }))
    repo.insertAgent(row("agt_c3", { kind: "subagent", host_parent_session_id: "agt_other" }))
    repo.insertAgent(row("agt_c4", { kind: "subagent", host_parent_session_id: "agt_parent", parent_agent_id: "agt_other" }))

    const linked = repo.linkWaitingChildren("opencode", "agt_parent", "agt_parent")

    expect(linked.map((r) => r.id).sort()).toEqual(["agt_c1", "agt_c2"])
    expect(linked.every((r) => r.parent_agent_id === "agt_parent")).toBe(true)
    expect(repo.getAgent("agt_c1")!.parent_agent_id).toBe("agt_parent")
    expect(repo.getAgent("agt_c3")!.parent_agent_id).toBeNull()
    expect(repo.getAgent("agt_c4")!.parent_agent_id).toBe("agt_other")
    expect(repo.linkWaitingChildren("opencode", "agt_parent", "agt_parent")).toEqual([])
  })
})
