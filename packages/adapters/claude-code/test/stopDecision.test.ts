import { describe, expect, it } from "vitest"
import type { Dispatch } from "@masp/shared"
import { WAKE_WINDOW_MS, stopDecision } from "../src/wake.js"

const d = (id: string, at: number): Dispatch => ({
  dispatch_id: id, agent_id: "agt_a", agent_handle: "@claude-aaaa", sender: "prn_local", sender_name: "ana", text: "do " + id, mode: "queue",
  state: "pending", created_at: at, delivered_at: null, delivered_via: null, acknowledged_at: null, ack_note: null,
})
const now = 1_700_000_000_000

describe("stopDecision", () => {
  it("blocks with the framed dispatches (oldest first) and records the wake; nothing pending or stop_hook_active continues", () => {
    expect(stopDecision([], [], false, now)).toEqual({ kind: "continue" })
    expect(stopDecision([d("dsp_1", now)], [], true, now)).toEqual({ kind: "continue" })
    const r = stopDecision([d("dsp_2", now - 1), d("dsp_1", now - 2)], [now - 60_000], false, now)
    expect(r.kind).toBe("block")
    if (r.kind !== "block") return
    expect(r.reason.indexOf("dsp_1")).toBeLessThan(r.reason.indexOf("dsp_2"))
    expect(r.reason).toContain("[End of dispatch.")
    expect(r.wakes).toEqual([now - 60_000, now])
  })

  it("respects the budget per window: old wakes fall out, recent ones count", () => {
    const old = now - WAKE_WINDOW_MS - 1
    expect(stopDecision([d("x", now)], [old, old, old], false, now).kind).toBe("block")
    expect(stopDecision([d("x", now)], [now - 1, now - 2, now - 3], false, now)).toEqual({ kind: "continue" })
    expect(stopDecision([d("x", now)], [now - 1], false, now, 1)).toEqual({ kind: "continue" })
    const r = stopDecision([d("x", now)], [old, now - 1], false, now)
    expect(r.kind === "block" && r.wakes).toEqual([now - 1, now])          // the stale wake is dropped
    // LLD 14 §13.4: a continuous room's messages are bounded by that room's budget, not this one; a mix still is.
    expect(stopDecision([{ ...d("x", now), continuous: true }], [now - 1, now - 2, now - 3], false, now).kind).toBe("block")
    expect(stopDecision([{ ...d("x", now), continuous: true }, d("y", now)], [now - 1, now - 2, now - 3], false, now)).toEqual({ kind: "continue" })
    expect(stopDecision([{ ...d("x", now), continuous: true }], [], true, now)).toEqual({ kind: "continue" })
  })
})
