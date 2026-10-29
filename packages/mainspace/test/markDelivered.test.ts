import { describe, expect, it } from "vitest"
import { LOCAL_PRINCIPAL_ID, type RegisterRequest } from "@masp/shared"
import { SqliteRepository } from "../src/db/sqlite.js"
import { AlreadyAcknowledged, AlreadyDelivered, DispatchNotYours, DispatchService } from "../src/services/dispatch.js"
import { Ledger } from "../src/services/ledger.js"
import { RegistryService } from "../src/services/registry.js"

let now = 1_700_000_000_000

function setup() {
  const repo = SqliteRepository.open(":memory:")
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "ana", 0)
  const ledger = new Ledger(repo)
  const registry = new RegistryService(repo, ledger, () => now, 600_000)
  const dispatch = new DispatchService(repo, ledger, () => now, () => "ana")
  const add = (id: string, over: Partial<RegisterRequest> = {}) =>
    registry.register({
      platform: "opencode", host_session_id: id, handle: `@opencode-${id}`, directory: "C:/src/app", host_version: "2",
      host_created_at: now, host_updated_at: now, origin: "live", idempotency_key: id, ...over,
    }).body.agent_id
  const events = (type: string) => repo.listEvents({ since: 0, limit: 100 }).filter((e) => e.type === type)
  return { dispatch, add, events }
}

describe("DispatchService.markDelivered", () => {
  it("delivers once with the agent as actor; a second delivery is refused with the first channel; another agent is refused", () => {
    const { dispatch, add, events } = setup()
    const a = add("aaaa")
    const b = add("bbbb")
    const d = dispatch.create(a, { text: "do it", mode: "queue" })!.dispatch
    now += 500
    const delivered = dispatch.markDelivered(d.dispatch_id, a, "opencode.synthetic")!
    expect(delivered).toMatchObject({ state: "delivered", delivered_at: now, delivered_via: "opencode.synthetic" })
    expect(events("dispatch.delivered")).toHaveLength(1)
    expect(events("dispatch.delivered")[0]!.actor).toBe(a)

    now += 500
    expect(() => dispatch.markDelivered(d.dispatch_id, a, "tool.inbox")).toThrow(AlreadyDelivered)
    try { dispatch.markDelivered(d.dispatch_id, a, "tool.inbox") } catch (e) { expect((e as AlreadyDelivered).via).toBe("opencode.synthetic") }
    expect(() => dispatch.markDelivered(d.dispatch_id, b, "tool.inbox")).toThrow(DispatchNotYours)
    expect(events("dispatch.delivered")).toHaveLength(1)
    expect(dispatch.markDelivered("dsp_missing", a, "tool.inbox")).toBeUndefined()
  })

  it("acknowledge closes the loop with a note (delivering first when still pending), once, by the right agent; inbox delivers what it shows", () => {
    const { dispatch, add, events } = setup()
    const a = add("aaaa")
    const b = add("bbbb")
    const d = dispatch.create(a, { text: "do it", mode: "queue" })!.dispatch
    expect(() => dispatch.acknowledge(d.dispatch_id, b, "mine?")).toThrow(DispatchNotYours)
    const acked = dispatch.acknowledge(d.dispatch_id, a, "  done;\n tests green  ")!
    expect(acked).toMatchObject({ state: "acknowledged", delivered_via: "tool.ack", ack_note: "done; tests green" })
    expect(events("dispatch.delivered").map((e) => e.payload.via)).toEqual(["tool.ack"])
    expect(events("dispatch.acknowledged")).toHaveLength(1)
    expect(events("dispatch.acknowledged")[0]!).toMatchObject({ actor: a, payload: { note: "done; tests green" } })
    expect(() => dispatch.acknowledge(d.dispatch_id, a)).toThrow(AlreadyAcknowledged)

    const d2 = dispatch.create(a, { text: "and this", mode: "queue" })!.dispatch
    const d3 = dispatch.create(b, { text: "for b", mode: "queue" })!.dispatch
    const inbox = dispatch.inbox(a, "pending", 20)!
    expect(inbox.dispatches.map((x) => x.dispatch_id)).toEqual([d2.dispatch_id])           // only a's, only pending
    expect(inbox.dispatches[0]!).toMatchObject({ state: "delivered", delivered_via: "tool.inbox" })
    expect(inbox.pending).toBe(0)
    expect(dispatch.inbox(a, "all", 20)!.dispatches.map((x) => x.state)).toEqual(["delivered", "acknowledged"])
    expect(dispatch.get(d3.dispatch_id)!.state).toBe("pending")                              // b's untouched
    expect(dispatch.inbox("agt_missing", "all", 5)).toBeUndefined()
  })
})
