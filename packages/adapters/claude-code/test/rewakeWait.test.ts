import { expect, it } from "vitest"
import type { Dispatch } from "@masp/shared"
import { rewakeWait, type RewakeClient } from "../src/rewake.js"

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

// LLD 14 §13.3: the rewake hook's wait, for an Agent of a continuous room only.
it("waits only for a session in a continuous room, and returns the messages that may wake, claimed through the rewake channel", async () => {
  const none = client([{ mode: undefined }], [[message("a")]])
  expect(await rewakeWait(none.c, "agt_me", opts())).toBeUndefined()
  expect(none.rounds()).toBe(0)                                                 // no continuous room: no long-poll at all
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
