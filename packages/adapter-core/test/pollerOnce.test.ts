import { describe, expect, it } from "vitest"
import type { DeliveredVia, Dispatch } from "@masp/shared"
import { DispatchPoller, claimAndDeliver, type DispatchClient } from "../src/dispatch.js"
import { silentLogger } from "../src/log.js"

const d = (id: string, agent: string): Dispatch => ({
  dispatch_id: id, agent_id: agent, agent_handle: "@x", sender: "prn_local", sender_name: "ana", text: "do " + id, mode: "queue",
  state: "pending", created_at: 1, delivered_at: null, delivered_via: null, acknowledged_at: null, ack_note: null,
})

function fakeClient(script: (Dispatch[] | undefined)[], already = new Set<string>()) {
  const delivered: [string, string, string][] = []
  const client: DispatchClient = {
    pending: async () => script.shift(),
    delivered: async (id, agent, via) => {
      if (already.has(id)) return { kind: "already", via: "tool.inbox" }
      delivered.push([id, agent, via])
      return { kind: "ok", value: { ...d(id, agent), state: "delivered", delivered_via: via } }
    },
  }
  return { client, delivered }
}

describe("DispatchPoller.once", () => {
  it("delivers what its adapter owns, leaves the rest pending, reports a failed poll, and the loop backs off then recovers", async () => {
    const { client, delivered } = fakeClient([[d("dsp_1", "agt_mine"), d("dsp_2", "agt_other"), d("dsp_3", "agt_mine")], undefined, []])
    const put: string[] = []
    const poller = new DispatchPoller({
      client, log: silentLogger, platform: "opencode", waitS: 1,
      deliver: async (x) => (x.agent_id === "agt_mine" ? claimAndDeliver(client, x, "opencode.synthetic", async (t) => { put.push(t) }, silentLogger) : undefined),
    })
    expect(await poller.once()).toBe(2)
    expect(delivered.map(([id]) => id)).toEqual(["dsp_1", "dsp_3"])
    expect(put).toHaveLength(2)
    expect(put[0]).toContain("[MASP dispatch dsp_1 from the owner (ana)")
    expect(put[0]!.indexOf("do dsp_1")).toBeGreaterThan(0)
    expect(delivered.map(([, , via]) => via)).toEqual(["opencode.synthetic", "opencode.synthetic"])
    expect(await poller.once()).toBe(-1)                                       // MainSpace unreachable
    expect(await poller.once()).toBe(0)                                        // nothing pending

    // The loop: two failed polls back off 1 s then 2 s; a good poll resets; an exhausted script parks (as a real
    // long-poll would) until stop() aborts it.
    const sleeps: number[] = []
    const script: (Dispatch[] | undefined)[] = [undefined, undefined, [], undefined]
    let release: (() => void) | undefined
    const c2: DispatchClient = {
      pending: async (o) => (script.length ? script.shift() : new Promise((r) => { release = () => r([]); o.signal?.addEventListener("abort", () => r([])) })),
      delivered: async () => ({ kind: "error", status: 0 }),
    }
    const looping = new DispatchPoller({ client: c2, log: silentLogger, platform: "opencode", deliver: async () => undefined, sleep: async (ms) => { sleeps.push(ms) } })
    looping.start()
    await new Promise((r) => setTimeout(r, 20))
    await looping.stop()
    release?.()
    expect(sleeps).toEqual([1_000, 2_000, 1_000])                             // backoff on errors, reset after a good poll
  })

  it("claimAndDeliver: a 409 (someone delivered it first) puts nothing in front of the model; a transport error leaves it pending", async () => {
    const { client, delivered } = fakeClient([], new Set(["dsp_taken"]))
    const put: string[] = []
    expect(await claimAndDeliver(client, d("dsp_taken", "agt_a"), "claude-code.context", async (t) => { put.push(t) }, silentLogger)).toBeUndefined()
    expect(put).toEqual([])
    const broken: DispatchClient = { pending: async () => undefined, delivered: async () => ({ kind: "error", status: 0 }) }
    expect(await claimAndDeliver(broken, d("dsp_x", "agt_a"), "claude-code.context", async (t) => { put.push(t) }, silentLogger)).toBeUndefined()
    expect(put).toEqual([])
    expect(await claimAndDeliver(client, d("dsp_ok", "agt_a"), "claude-code.stop" as DeliveredVia, async (t) => { put.push(t) }, silentLogger)).toBe("claude-code.stop")
    expect(delivered).toEqual([["dsp_ok", "agt_a", "claude-code.stop"]])
    expect(put).toHaveLength(1)
  })
})
