import { describe, expect, it } from "vitest"
import { RoomWait } from "../src/services/subspace.js"
import { fixture } from "./subspace-fixture.js"

// LLD 12 §9.4: a read that waits inside one tool call for a room message.
describe("RoomWait.wait", () => {
  it("returns a message said while it waits, claims it tool.wait once, and counts against the bound until the next prompt", async () => {
    const f = fixture()
    const room = f.open()
    const wait = new RoomWait(f.repo, f.dispatch, Date.now, { seconds: 1800, reads: 1 })
    const read = (via: "tool.read" | "tool.wait") => f.rooms.readForAgent(room, f.b, undefined, 50, false, via)
    f.rooms.readForAgent(room, f.b, undefined, 50, false)                       // nothing unread now
    const pending = wait.wait(room, f.b, 60, read)
    expect(f.dispatch.waitingIn(room, f.b)).toBe(true)
    setTimeout(() => f.rooms.say(room, { agent_id: f.a, text: "ready" }), 20)
    const out = await pending
    expect(out.messages.map(m => (m as { text: string }).text)).toEqual(["ready"])
    expect(out.waited_s).toBe(0)
    expect(f.dispatch.waitingIn(room, f.b)).toBe(false)
    const claimed = f.repo.listDispatches({ limit: 50, agent_id: f.b, subspace_id: room }).filter(d => d.kind === "message")
    expect(claimed.map(d => d.delivered_via)).toEqual(["tool.wait"])
    expect(f.dispatch.pending({ agent_id: f.b })).toEqual([])                   // no hook delivers it again
    // One waited read that returned a message is the whole bound here: the next call says so and does not wait.
    expect(await wait.wait(room, f.b, 60, read)).toMatchObject({ messages: [], wait_budget_reached: true })
    wait.userPrompt(f.b)
    const again = wait.wait(room, f.b, 60, read)
    expect(f.dispatch.waitingIn(room, f.b)).toBe(true)
    const abort = new AbortController()
    const interrupted = wait.wait(room, f.b, 60, read, abort.signal)
    abort.abort()
    expect(await interrupted).toMatchObject({ messages: [], waited_s: 0 })
    setTimeout(() => f.rooms.say(room, { agent_id: f.a, text: "two" }), 20)
    expect((await again).messages).toHaveLength(1)
  })

  it("returns at once when something is unread, and sizes one wait to the host cap, the cache and the bound", async () => {
    const f = fixture()
    const room = f.open()
    f.rooms.say(room, { agent_id: f.a, text: "already here" })
    const wait = new RoomWait(f.repo, f.dispatch)
    const out = await wait.wait(room, f.b, 60, (via) => f.rooms.readForAgent(room, f.b, undefined, 50, false, via))
    expect(out.messages).toHaveLength(2)                                         // the opening notice and the message
    expect(out.waited_s).toBeUndefined()
    expect(RoomWait.lengthS(600, 3600, 1800)).toBe(540)
    expect(RoomWait.lengthS(300, 300, 1800)).toBe(240)
    expect(RoomWait.lengthS(300, 60, 1800)).toBe(30)
    expect(RoomWait.lengthS(300, 3600, 100)).toBe(100)
    expect(RoomWait.lengthS(300, 3600, 0)).toBe(0)
  })

  it("counts the time of two waits in the same room that run at once, neither overwriting the other", async () => {
    const f = fixture()
    const room = f.open()
    let t = 1_800_000_000_000
    const wait = new RoomWait(f.repo, f.dispatch, () => t, { seconds: 1800, reads: 20 })
    const read = (via: "tool.read" | "tool.wait") => f.rooms.readForAgent(room, f.b, undefined, 50, false, via)
    f.rooms.readForAgent(room, f.b, undefined, 50, false)
    const one = wait.wait(room, f.b, 60, read), two = wait.wait(room, f.b, 60, read)
    t += 10_000
    f.rooms.say(room, { agent_id: f.a, text: "both" })
    await Promise.all([one, two])
    expect(f.repo.getWait(room, f.b)).toMatchObject({ waited_s: 20 })
  })
})
