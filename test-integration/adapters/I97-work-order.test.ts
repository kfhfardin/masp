import { expect, it } from "vitest"
import { WORK_ORDER_HEAD } from "@masp/shared"
import { harnesses } from "../harness/index.js"
import { openCase } from "../helpers/port-rig.js"

// LLD 16 §7.5, §7.7 (owner 2026-12-11, I97 approved), on every host. Asks from two rooms and the board reach one idle thread
// in one Port job; the Port answers one and leaves the others; the thread is given one work order of the fixed shape at
// the tail; the askers' receipts follow it; one status entry per item stands on the board and in the room, readable by an
// Agent that is in neither room, with no room text in it; `doing` names the item being worked on; a reply closes an item.
// (A turn that ends with no reply, and the progress numbers a host's hooks report, are asserted exactly in I81 and I98.)
for (const h of harnesses) it.skipIf(!h.available())(`I97 [${h.platform}]: asks from two rooms and the board become one work order, and status is open to the space`, async () => {
  const c = await openCase(h, ["I97 asker", "I97 thread", "I97 second asker", "I97 bystander"])
  try {
    const [A, B, C] = [c.agents[0]!, c.agents[1]!, c.agents[2]!]
    const r1 = await c.room(0, 1, "I97 plans"), r2 = await c.room(2, 1, "I97 branch")

    // Three asks before the worker's next round: they go into one job for the thread's Port.
    expect(await c.say(0, r1, "private-plan-detail-7731: which migration plan? [[port:item decide|choose migration plan A or B]]")).toMatchObject([{ to: B.handle, state: "to_port" }])
    expect(await c.say(2, r2, `which branch? [[port:call masp_subspace_say {"subspace_id":"$room","text":"I97: it is on fix/cb."}]]`)).toMatchObject([{ state: "to_port" }])
    const board = String((await c.rig.callTool(c.sessions[0]!, "masp_subspace_say", { subspace_id: "board", to: [B.handle], text: "please run the callback tests [[port:item do|run the callback tests and post the result]]" })).subspace_id)
    await c.round()
    const runs = c.rig.portRuns().filter((r) => r.kind === "port" && r.prompt.includes("which migration plan?"))
    expect(runs).toHaveLength(1)
    expect(runs[0]!.prompt).toContain("which branch?")
    expect(runs[0]!.prompt).toContain("please run the callback tests")

    // The Port answered the second room itself; the other two are items.
    const second = await c.rig.callTool(c.sessions[2]!, "masp_subspace_read", { subspace_id: r2, since_seq: 0 })
    expect((second.messages as { text: string; via?: string }[]).some((m) => m.text === "I97: it is on fix/cb." && m.via === "port")).toBe(true)

    // One work order, of the fixed shape, with what the thread owes from the room and from the board.
    const { order, text } = await c.order(1)
    expect(text).toContain(WORK_ORDER_HEAD)
    expect(order.items.map((i) => [i.id, i.kind, i.from, i.subspace_id, i.need])).toEqual([
      ["w1", "decide", A.handle, r1, "choose migration plan A or B"],
      ["w2", "do", A.handle, board, "run the callback tests and post the result"],
    ])
    expect(order).toMatchObject({ open_before: 0, more: 0 })
    expect(text).not.toContain("private-plan-detail-7731")
    expect(text).not.toContain(C.handle)

    // The asker's own view of where its requests stand, in the room and on the board.
    const inRoom = await c.asks(0, r1)
    expect(inRoom).toHaveLength(1)
    expect(inRoom[0]).toMatchObject({ to: B.handle, item: "w1" })
    expect(["ordered", "in_progress"]).toContain(inRoom[0]!.state)
    expect((await c.asks(0, "board")).map((d) => d.item)).toEqual(["w2"])

    // Status is open: an Agent in neither room reads one entry per item on the board, with what the work is and no room text.
    const view = await c.rig.callTool(c.sessions[3]!, "masp_subspace_read", { subspace_id: "board" })
    const status = (view.messages as { text: string }[]).map((m) => m.text).filter((t) => t.startsWith("[status "))
    expect(status.map((t) => t.slice(0, 11)).sort()).toEqual(["[status w1]", "[status w2]"])
    expect(status.find((t) => t.startsWith("[status w1]"))).toContain(`${B.handle} for ${A.handle} (decide): choose migration plan A or B`)
    expect(JSON.stringify(view)).not.toContain("private-plan-detail-7731")

    // The thread names the item it is on, then answers: a reply closes the `decide` item, and the `do` item it named.
    await c.rig.callTool(c.sessions[1]!, "masp_field_set", { subspace_id: "self", name: "doing", type: "text", value: "w2" })
    await c.rig.callTool(c.sessions[1]!, "masp_subspace_say", { subspace_id: "board", to: [A.handle], text: "callback tests pass: 14 of 14" })
    expect((await c.asks(0, "board"))[0]).toMatchObject({ item: "w2", state: "replied" })
    expect((await c.asks(0, r1))[0]!.state).not.toBe("replied")
    await c.rig.callTool(c.sessions[1]!, "masp_subspace_say", { subspace_id: r1, text: "plan A" })
    expect((await c.asks(0, r1))[0]).toMatchObject({ item: "w1", state: "replied" })

    // The board now shows both entries as replied, still one line each.
    const after = await c.rig.callTool(c.sessions[3]!, "masp_subspace_read", { subspace_id: "board", since_seq: 0 })
    const lines = (after.messages as { text: string }[]).map((m) => m.text).filter((t) => t.startsWith("[status "))
    expect(lines).toHaveLength(2)
    expect(lines.every((t) => t.endsWith("replied."))).toBe(true)
  } finally { await c.close() }
}, 300_000)
