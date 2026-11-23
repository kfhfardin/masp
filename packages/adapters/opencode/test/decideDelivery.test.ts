import { describe, expect, it, vi } from "vitest"
import type { Dispatch } from "@masp/shared"
import { silentLogger, type DispatchClient } from "@masp/adapter-core"
import { Coalescer, IDLE_HOLD_MS, SessionStatusMap, WAKE_WINDOW_MS, WakeBudget, decideDelivery, makeBatchDeliverer, makeDeliverer } from "../src/deliver.js"
import type { PluginHost } from "../src/types.js"

describe("decideDelivery", () => {
  it("queue always goes in as synthetic; steer only steers a running session; a gone session holds", () => {
    expect(decideDelivery("idle", "queue", false)).toEqual({ channel: "opencode.synthetic", delivery: "queue" })
    expect(decideDelivery("running", "queue", false)).toEqual({ channel: "opencode.synthetic", delivery: "queue" })
    expect(decideDelivery("unknown", "queue", false)).toEqual({ channel: "opencode.synthetic", delivery: "queue" })
    expect(decideDelivery("running", "steer", false)).toEqual({ channel: "opencode.steer", delivery: "steer" })
    expect(decideDelivery("idle", "steer", false)).toEqual({ channel: "opencode.synthetic", delivery: "queue" })
    expect(decideDelivery("idle", "queue", true)).toBe("hold")

    const m = new SessionStatusMap()
    expect(m.get("s")).toBe("unknown")
    m.note("s", "session.execution.started")
    expect(m.get("s")).toBe("running")
    m.note("s", "session.step.ended")
    expect(m.get("s")).toBe("running")
    m.note("s", "session.idle")
    expect(m.get("s")).toBe("idle")
  })

  it("the deliverer claims then puts the framed text through session.synthetic; unknown agents and gone sessions stay pending", async () => {
    const calls: Record<string, unknown>[] = []
    const claimed: string[] = []
    const d: Dispatch = { dispatch_id: "dsp_1", agent_id: "agt_mine", agent_handle: "@x", sender: "prn_local", sender_name: "ana", text: "do it", mode: "steer", state: "pending", created_at: 0, delivered_at: null, delivered_via: null, acknowledged_at: null, ack_note: null }
    const client: DispatchClient = { pending: async () => [], delivered: async (id, _a, via) => { claimed.push(`${id}:${via}`); return { kind: "ok", value: { ...d, state: "delivered", delivered_via: via } } } }
    const statuses = new SessionStatusMap()
    statuses.note("ses_1", "session.execution.started")
    const host = { session: { get: async ({ sessionID }: { sessionID: string }) => { if (sessionID === "ses_gone") throw new Error("404"); return {} }, synthetic: async (input: Record<string, unknown>) => { calls.push(input); return {} } } }
    const deliver = makeDeliverer({ host: host as never, client, statuses, findSession: async (id) => ({ agt_mine: "ses_1", agt_gone: "ses_gone" })[id], log: silentLogger })

    expect(await deliver(d)).toBe("opencode.steer")
    expect(claimed).toEqual(["dsp_1:opencode.steer"])
    expect(calls[0]).toMatchObject({ sessionID: "ses_1", delivery: "steer", description: "MASP dispatch", metadata: { masp: { dispatch_id: "dsp_1" } } })
    expect(String(calls[0]!.text)).toMatch(/^\[MASP dispatch dsp_1 from the owner \(ana\)/)
    expect(await deliver({ ...d, agent_id: "agt_unknown" })).toBeUndefined()
    expect(await deliver({ ...d, agent_id: "agt_gone" })).toBeUndefined()
    expect(claimed).toHaveLength(1)                                            // nothing claimed for those two
  })

  it("starts idle/busy/child invitation confirmations without blocking batches and claims each only once", async () => {
    const base: Dispatch = { dispatch_id: "dsp_idle", agent_id: "agt_idle", agent_handle: "@idle", sender: "agt_owner", sender_name: "@owner", text: "invite", kind: "invitation", subspace_id: "sub_room", mode: "queue", state: "pending", created_at: 0, delivered_at: null, delivered_via: null, acknowledged_at: null, ack_note: null }
    const claimed = new Set<string>()
    const client: DispatchClient = { pending: async () => [], delivered: async id => {
      if (claimed.has(id)) return { kind: "already", via: "opencode.synthetic" }
      claimed.add(id); return { kind: "ok", value: base }
    } }
    const synthetic = vi.fn(async (_input: Record<string, unknown>) => ({}))
    const host = { session: { get: async () => ({ location: { directory: "mine" } }), synthetic } } as unknown as PluginHost
    const statuses = new SessionStatusMap()
    statuses.note("ses_busy", "session.execution.started")
    let allow!: (value: unknown) => void, refuse!: (error: Error) => void
    const allowed = new Promise<unknown>(resolve => { allow = resolve })
    const denied = new Promise<unknown>((_resolve, reject) => { refuse = reject })
    const confirmInvitation = vi.fn(async (sessionID: string, _agentID: string, _room: string) => sessionID === "ses_child" ? denied : allowed)
    const batch = makeBatchDeliverer({ host, client, statuses, confirmInvitation, findSession: async id => id.replace("agt_", "ses_"), log: silentLogger })
    const list = [base, { ...base, dispatch_id: "dsp_busy", agent_id: "agt_busy" }, { ...base, dispatch_id: "dsp_child", agent_id: "agt_child" },
      { ...base, dispatch_id: "dsp_message1", kind: "message" as const }, { ...base, dispatch_id: "dsp_message2", kind: "message" as const }]
    expect(await batch(list)).toBe(5)
    expect(confirmInvitation.mock.calls).toEqual([["ses_idle", "agt_idle", "sub_room"], ["ses_busy", "agt_busy", "sub_room"], ["ses_child", "agt_child", "sub_room"]])
    expect(synthetic).toHaveBeenCalledTimes(1)
    expect(synthetic.mock.calls[0]![0].description).toBe("MASP subspace messages")
    expect(await batch(list)).toBe(0)
    expect(confirmInvitation).toHaveBeenCalledTimes(3)
    allow({ status: "executed" }); refuse(new Error("user refused"))
    await vi.waitFor(() => expect(synthetic).toHaveBeenCalledTimes(4))
    const child = synthetic.mock.calls.map(([input]) => input).find(input => input.sessionID === "ses_child")!
    expect(child.text).toContain("refused or interrupted")
    expect(child.text).toContain("Do not repeat acceptance")
  })

  it("leaves foreign-location invitations pending and suppresses post-unload outcome delivery", async () => {
    const d: Dispatch = { dispatch_id: "dsp_1", agent_id: "agt_1", agent_handle: "@one", sender: "agt_owner", sender_name: "@owner", text: "invite", kind: "invitation", subspace_id: "sub_room", mode: "queue", state: "pending", created_at: 0, delivered_at: null, delivered_via: null, acknowledged_at: null, ack_note: null }
    const delivered = vi.fn(async () => ({ kind: "ok" as const, value: d }))
    const client: DispatchClient = { pending: async () => [], delivered }
    const synthetic = vi.fn(async () => ({}))
    const host = { session: { get: async () => ({ location: { directory: "other" } }), synthetic } } as unknown as PluginHost
    const lifetime = new AbortController()
    const confirmInvitation = vi.fn(async () => { lifetime.abort(); return { error: "CLOSED" } })
    const deps = { host, client, statuses: new SessionStatusMap(), confirmInvitation, findSession: async () => "ses_1", signal: lifetime.signal, log: silentLogger }
    expect(await makeDeliverer({ ...deps, acceptsSession: () => false })(d)).toBeUndefined()
    expect(delivered).not.toHaveBeenCalled()
    expect(confirmInvitation).not.toHaveBeenCalled()
    expect(await makeDeliverer(deps)(d)).toBe("opencode.synthetic")
    expect(confirmInvitation).toHaveBeenCalledTimes(1)
    expect(synthetic).not.toHaveBeenCalled()
    expect(await makeDeliverer(deps)(d)).toBeUndefined()
  })
})

describe("decideDelivery: what may start a turn", () => {
  it("holds a non-waking dispatch for a session that is not running and steers it into one that is", () => {
    expect(decideDelivery("idle", "queue", false, { wake: false, kind: "system" })).toBe("hold")
    expect(decideDelivery("unknown", "queue", false, { wake: false, kind: "message" })).toBe("hold")
    expect(decideDelivery("running", "queue", false, { wake: false, kind: "message" })).toEqual({ channel: "opencode.steer", delivery: "steer" })
  })

  it("starts no more turns than the wake budget allows, except for an invitation", () => {
    let now = 0
    const budget = new WakeBudget(3, () => now)
    for (let i = 0; i < 3; i++) { expect(budget.left("ses")).toBe(true); budget.spend("ses") }
    expect(budget.left("ses")).toBe(false)
    expect(budget.left("other")).toBe(true)
    expect(decideDelivery("idle", "queue", false, { kind: "message", budgetLeft: false })).toBe("hold")
    expect(decideDelivery("idle", "queue", false, { kind: "invitation", budgetLeft: false })).toEqual({ channel: "opencode.synthetic", delivery: "queue" })
    // LLD 14 §4.1: MainSpace holds an invitation for the turn it would start; here the native ask needs no model turn and the
    // outcome waits for the human, so a held invitation still asks at once.
    expect(decideDelivery("idle", "queue", false, { kind: "invitation", wake: false, cache: "cold" })).toEqual({ channel: "opencode.synthetic", delivery: "queue" })
    expect(decideDelivery("idle", "queue", false, { kind: "message", wake: false })).toBe("hold")
    // LLD 14 §13.4: a continuous room's message is bounded by that room's budget, not this one; a held one stays held.
    expect(decideDelivery("idle", "queue", false, { kind: "message", continuous: true, budgetLeft: false })).toEqual({ channel: "opencode.synthetic", delivery: "queue" })
    expect(decideDelivery("idle", "queue", false, { kind: "message", continuous: true, wake: false })).toBe("hold")
    expect(decideDelivery("running", "queue", false, { kind: "message", budgetLeft: false })).toEqual({ channel: "opencode.synthetic", delivery: "queue" })
    now += WAKE_WINDOW_MS
    expect(budget.left("ses")).toBe(true)
  })
})

describe("decideDelivery: a burst of room messages is one turn (LLD 12 §9.3)", () => {
  it("holds the first room message that would start a turn until the coalescing time has passed", () => {
    let now = 0
    const c = new Coalescer(15_000, () => now)
    expect(c.ready("ses")).toBe(false)
    expect(decideDelivery("idle", "queue", false, { kind: "message", coalescing: !c.ready("ses") })).toBe("hold")
    now += 15_000
    expect(c.ready("ses")).toBe(true)
    c.done("ses")
    expect(c.ready("ses")).toBe(false)                                       // the next burst waits again
    expect(new Coalescer(0, () => now).ready("ses")).toBe(true)
    expect(decideDelivery("idle", "queue", false, { kind: "owner", coalescing: true })).toEqual({ channel: "opencode.synthetic", delivery: "queue" })
  })
})

describe("decideDelivery: a session idle past the cache lifetime", () => {
  it("holds room messages and notices, lets an owner dispatch and an invitation through, and delivers once the session runs", () => {
    let now = 0
    const m = new SessionStatusMap(() => now)
    expect(m.idleMs("ses")).toBeUndefined()                                   // never seen: not treated as long idle
    m.note("ses", "session.idle")
    now += IDLE_HOLD_MS
    m.note("ses", "session.idle")                                             // a repeated idle event does not restart the clock
    expect(decideDelivery("idle", "queue", false, { kind: "message", idleMs: m.idleMs("ses") })).toEqual({ channel: "opencode.synthetic", delivery: "queue" })
    now += 1
    const long = m.idleMs("ses")
    expect(decideDelivery("idle", "queue", false, { kind: "message", idleMs: long })).toBe("hold")
    expect(decideDelivery("idle", "queue", false, { kind: "system", idleMs: long })).toBe("hold")
    expect(decideDelivery("idle", "queue", false, { kind: "owner", idleMs: long })).toEqual({ channel: "opencode.synthetic", delivery: "queue" })
    expect(decideDelivery("idle", "queue", false, { kind: "invitation", idleMs: long })).toEqual({ channel: "opencode.synthetic", delivery: "queue" })
    // LLD 12 §9.2: when MainSpace knows the recipient's cache it has already decided; the fixed idle hold is the fallback.
    expect(decideDelivery("idle", "queue", false, { kind: "message", idleMs: long, cache: "warm" })).toEqual({ channel: "opencode.synthetic", delivery: "queue" })
    expect(decideDelivery("idle", "queue", false, { kind: "message", idleMs: long, cache: "cold" })).toEqual({ channel: "opencode.synthetic", delivery: "queue" })
    m.note("ses", "session.execution.started")
    expect(m.idleMs("ses")).toBeUndefined()
    expect(decideDelivery(m.get("ses"), "queue", false, { kind: "message", idleMs: m.idleMs("ses") })).toEqual({ channel: "opencode.synthetic", delivery: "queue" })
  })
})
