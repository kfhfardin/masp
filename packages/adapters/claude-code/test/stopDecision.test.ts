import { describe, expect, it } from "vitest"
import type { Dispatch } from "@masp/shared"
import { stopDecision, WAKE_WINDOW_MS } from "../src/wake.js"
import { type RewakeClient, rewakeWait } from "../src/rewake.js"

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

const message = (id: string, over: Partial<Dispatch> = {}): Dispatch => ({ dispatch_id: id, agent_id: "agt_me", agent_handle: "@me", sender: "agt_peer", sender_name: "agt_peer", text: "hello " + id, mode: "queue", kind: "message", subspace_id: "sub_room", ref: "msg_" + id, state: "pending", created_at: 1, delivered_at: null, delivered_via: null, acknowledged_at: null, ack_note: null, continuous: true, ...over })

function client(rooms: { mode?: string }[], rounds: (Dispatch[] | undefined)[]) {
  const claimed: string[] = []
  let round = 0
  const c: RewakeClient = {
    subspaceCall: async () => ({ subspaces: rooms }),
    pending: async () => rounds[Math.min(round++, rounds.length - 1)],
    delivered: async (id, _agent, via) => { claimed.push(id + ":" + via); return { kind: "ok", value: message(id) } },
  }
  return { c, claimed, rounds: () => round }
}
const opts = (over: Partial<Parameters<typeof rewakeWait>[2]> = {}) => {
  let t = 0
  return { deadline: 100_000, now: () => (t += 1_000), current: () => true, sleep: async () => {}, ...over }
}

// LLD 14 §13.3, LLD 16 §7.6: the rewake hook's wait, for every idle session.
it("waits for every idle session when the Port is on, and returns the messages that may wake (a continuous room's, or its Port's notice), claimed through the rewake channel", async () => {
  // LLD 16 §7.6: a session in no continuous room waits too, because a work order its Port left may wake it. An ordinary
  // room message never does; the Port's notice does, when MainSpace marked it to wake.
  const idle = client([{ mode: undefined }], [[message("a", { continuous: undefined })], [message("held", { kind: "system", subspace_id: null, ref: "port_1", wake: false })], [message("order", { kind: "system", subspace_id: null, ref: "port_2", continuous: undefined })]])
  expect(await rewakeWait(idle.c, "agt_me", opts({ port: async () => true }))).toBe("hello order")
  expect(idle.claimed).toEqual(["order:claude-code.rewake"])
  // Without the Port, a session in no continuous room does not wait at all.
  const none = client([{ mode: undefined }], [[message("a")]])
  expect(await rewakeWait(none.c, "agt_me", opts())).toBeUndefined()
  expect(none.rounds()).toBe(0)
  const one = client([{}, { mode: "continuous" }], [[], [message("x", { wake: false }), message("y", { continuous: undefined })], [message("a"), message("b")]])
  const text = await rewakeWait(one.c, "agt_me", opts())
  expect(text).toContain("hello a")
  expect(text).toContain("hello b")
  expect(one.claimed).toEqual(["a:claude-code.rewake", "b:claude-code.rewake"])  // the held and the attended ones were left alone
})

it("ends without waking when a newer Stop took over, the deadline passes or MainSpace cannot be asked", async () => {
  const quiet = client([{ mode: "continuous" }], [[]])
  let armed = true
  expect(await rewakeWait(quiet.c, "agt_me", opts({ current: () => armed, now: (() => { let t = 0; return () => { if ((t += 1_000) > 3_000) armed = false; return t } })() }))).toBeUndefined()
  expect(await rewakeWait(client([{ mode: "continuous" }], [[]]).c, "agt_me", opts({ deadline: 5_000 }))).toBeUndefined()
  expect(await rewakeWait(client([{ mode: "continuous" }], [undefined]).c, "agt_me", opts())).toBeUndefined()
})
