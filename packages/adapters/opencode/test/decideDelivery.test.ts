import { describe, expect, it } from "vitest"
import type { Dispatch } from "@masp/shared"
import { silentLogger, type DispatchClient } from "@masp/adapter-core"
import { SessionStatusMap, decideDelivery, makeDeliverer } from "../src/deliver.js"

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
})
