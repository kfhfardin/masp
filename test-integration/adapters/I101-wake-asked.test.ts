import { expect, it } from "vitest"
import { WORK_ORDER_MARK } from "@masp/shared"
import { harnesses } from "../harness/index.js"
import { waitFor } from "../helpers/server.js"
import { asOwner } from "../helpers/connectors.js"
import { openCase } from "../helpers/port-rig.js"

// LLD 16 §7.1 (owner 2026-12-17, I101 approved), on every host. The asker decides that it needs a thread itself, not its
// Port, and says so with `wake: true` and `to`: no Port job, an item at once, and the idle thread is woken. Without `to` the
// message is a sweep and wakes no one. A Port's own message never carries the flag. The asker limit still holds (here 1 an
// hour, so the test stays short; the default is 3). One room of three keeps the thread's Port within 6 jobs in 10 minutes.
for (const h of harnesses) it.skipIf(!h.available())(`I101 [${h.platform}]: wake: true wakes the named thread with no Port job; a sweep, a Port and an asker past its limit do not`, async () => {
  const c = await openCase(h, ["I101 asker", "I101 thread", "I101 other"], { MASP_ASKER_WAKES_PER_HOUR: "1", MASP_WAKES_PER_HOUR: "20" })
  try {
    const B = c.agents[1]!
    const room = String((await c.rig.callTool(c.sessions[0]!, "masp_subspace_open", { purpose: "I101 trio", members: [B.handle, c.agents[2]!.handle] })).subspace_id)
    for (const i of [1, 2]) {
      await c.rig.callTool(c.sessions[i]!, "masp_subspace_accept", { subspace_id: room })
      await c.rig.prompt(c.sessions[i]!, "read the room notice")
      if (h.activeHookDelivery) await c.rig.finishTurn(c.sessions[i]!)
      await c.rig.callTool(c.sessions[i]!, "masp_subspace_read", { subspace_id: room })
    }
    await c.round()
    if (h.platform === "claude-code") await c.rig.finishTurn(c.sessions[1]!)
    const overview = async () => (await asOwner(c.base, "/v1/port/overview")).body as { jobs: { agent: string }[]; items: { agent: string; id: string }[]; wakes: { agent: string; how: string; state: string; reason: string | null }[] }
    const jobsFor = async (handle: string) => (await overview()).jobs.filter((j) => j.agent === handle).length
    const mine = async () => (await overview()).wakes.filter((w) => w.agent === B.handle)
    const woken = async () => (await mine()).filter((w) => w.how !== "none" && w.state === "done").length
    const item = async (from: number, id: string) => (await c.asks(from, room)).find((d) => d.item === id)

    // The asker needs the thread itself: no Port job, the item at once, and the idle thread is woken with it.
    const jobs = await jobsFor(B.handle)
    const asked = await c.say(0, room, "I need you yourself: which migration plan do you choose?", [1], true)
    expect(asked[0]!.state).not.toBe("to_port")
    expect(asked[0]!.item).toBe("w1")
    await c.round()
    expect(await jobsFor(B.handle)).toBe(jobs)
    await waitFor(async () => (await woken()) === 1, 60_000, "wake: true waking the thread")
    if (h.platform !== "opencode") expect(c.rig.portRuns().some((r) => r.kind === "resume" && r.prompt.includes(WORK_ORDER_MARK) && r.prompt.includes('"id":"w1"'))).toBe(true)
    await waitFor(async () => (await item(0, "w1"))?.state !== "in_progress", 60_000, "the woken turn to end")

    // Without `to` it is a sweep: it waits for each thread's next turn; no Port job, no wake.
    if (h.platform === "claude-code") await c.rig.finishTurn(c.sessions[1]!)
    const before = (await overview()).jobs.length
    const sweep = await c.say(0, room, "everyone: rebase on main today", undefined, true)
    expect(sweep.map((d) => [d.state, d.reason])).toEqual([["held", "sweep"], ["held", "sweep"]])
    await c.round()
    expect((await overview()).jobs.length).toBe(before)
    expect(await woken()).toBe(1)

    // A Port's own message never carries the flag: the other agent's Port asks the thread with wake: true, and that goes
    // to the thread's Port like any message a Port wrote, which settles it; the thread is not woken.
    const items = (await overview()).items.filter((i) => i.agent === B.handle).length
    await c.say(0, room, `please ask the thread for me [[port:call masp_subspace_say {"subspace_id":"$room","text":"from the other port: is the plan chosen?","to":["${B.handle}"],"wake":true}]]`, [2])
    await c.round()
    await waitFor(async () => (await c.rig.callTool(c.sessions[0]!, "masp_subspace_read", { subspace_id: room, since_seq: 0 })).messages.some((m: { text: string; via?: string }) => m.text.startsWith("from the other port") && m.via === "port"), 60_000, "the other Port's message")
    await c.round()
    expect((await overview()).items.filter((i) => i.agent === B.handle).length).toBe(items)
    expect(await woken()).toBe(1)

    // A message that answers the thread's own question and says wake: true (seen on the owner's machine, 2026-12-18: such
    // messages were left for the thread's next prompt, held as "not_running"). The thread asked a third agent, whose Port
    // has the question; that agent's own next message here answers it and asks for the thread itself. The item is made at
    // once and the thread is woken; an answer alone would wait.
    await c.say(1, room, "which region is the staging database in?", [2])
    const answering = await c.say(2, room, "eu-west; and I need you yourself to confirm the cutover time", [1], true)
    expect(answering[0]).toMatchObject({ to: B.handle, item: "w2" })
    expect(answering[0]!.state).not.toBe("to_port")
    expect(answering[0]!.reason).toBeUndefined()
    await c.round()
    await waitFor(async () => (await woken()) === 2, 60_000, "wake: true waking the thread although the message answers its question")
    await waitFor(async () => (await item(2, "w2"))?.state !== "in_progress", 60_000, "the second woken turn to end")
    if (h.platform === "claude-code") await c.rig.finishTurn(c.sessions[1]!)

    // The asker limit still holds: the asker's next wake: true that hour is held for the thread's next turn.
    const again = await c.say(0, room, "and which date?", [1], true)
    expect(again[0]!.item).toBe("w3")
    await c.round()
    await waitFor(async () => (await item(0, "w3"))?.state === "held", 30_000, "the item held by the asker limit")
    expect(await item(0, "w3")).toMatchObject({ state: "held", reason: "asker_limit" })
    expect((await mine()).at(-1)).toMatchObject({ how: "none", state: "held", reason: "asker_limit" })
    expect(await woken()).toBe(2)
  } finally { await c.close() }
}, 400_000)
