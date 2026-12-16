import { expect, it } from "vitest"
import { SEVERITY_MARK, WORK_ORDER_MARK } from "@masp/shared"
import { harnesses } from "../harness/index.js"
import { waitFor } from "../helpers/server.js"
import { asOwner } from "../helpers/connectors.js"
import { openCase } from "../helpers/port-rig.js"

// LLD 16 §7.1, §7.6, §19.8 (owner 2026-12-16, I100 approved), on every host. An asker not satisfied with the Port's answer
// asks again, and that goes to the thread itself with no Port job. One asker may wake a thread a limited number of times in
// any hour (here 1, so the test stays short; the default is 3); past it the item waits (`held: asker_limit`), while another
// asker still wakes the thread. An ask marked SEVERITY: high passes the asker limit, once an hour per sender.
// One room of three with addressed asks keeps the thread's Port within its own limit of 6 jobs in 10 minutes.
for (const h of harnesses) it.skipIf(!h.available())(`I100 [${h.platform}]: a re-ask goes to the thread; the asker limit holds an asker, not the others; a severe ask passes it once`, async () => {
  const c = await openCase(h, ["I100 asker", "I100 thread", "I100 other"], { MASP_ASKER_WAKES_PER_HOUR: "1", MASP_WAKES_PER_HOUR: "20" })
  try {
    const B = c.agents[1]!
    const room = String((await c.rig.callTool(c.sessions[0]!, "masp_subspace_open", { purpose: "I100 trio", members: [B.handle, c.agents[2]!.handle] })).subspace_id)
    for (const i of [1, 2]) {
      await c.rig.callTool(c.sessions[i]!, "masp_subspace_accept", { subspace_id: room })
      await c.rig.prompt(c.sessions[i]!, "read the room notice")
      if (h.activeHookDelivery) await c.rig.finishTurn(c.sessions[i]!)
      await c.rig.callTool(c.sessions[i]!, "masp_subspace_read", { subspace_id: room })
    }
    await c.round()
    if (h.platform === "claude-code") await c.rig.finishTurn(c.sessions[1]!)
    const overview = async () => (await asOwner(c.base, "/v1/port/overview")).body as { jobs: unknown[]; wakes: { agent: string; how: string; state: string; reason: string | null }[] }
    const mine = async () => (await overview()).wakes.filter((w) => w.agent === B.handle)
    const woken = async () => (await mine()).filter((w) => w.how !== "none" && w.state === "done").length
    const ask = (from: number, text: string) => c.say(from, room, text, [1])
    const item = async (from: number, id: string) => (await c.asks(from, room)).find((d) => d.item === id)
    const turnEnded = (from: number, id: string) => waitFor(async () => (await item(from, id))?.state !== "in_progress", 60_000, `the turn woken for ${id} to end`)
    const heldFor = async (from: number, id: string, what: string) => {
      await waitFor(async () => (await item(from, id))?.state === "held", 30_000, what)
      expect(await item(from, id)).toMatchObject({ state: "held", reason: "asker_limit" })
      expect((await mine()).at(-1)).toMatchObject({ how: "none", state: "held", reason: "asker_limit" })
    }

    // A question the Port settles: nothing is left for the thread and nobody is woken.
    expect(await ask(0, "which branch holds the callback work?")).toMatchObject([{ state: "to_port" }])
    await c.round()
    expect(await woken()).toBe(0)

    // The asker asks again: the Port's answer was not enough. No Port job; the thread gets the item and is woken.
    const jobs = (await overview()).jobs.length
    const again = await ask(0, "that did not answer it: which branch, exactly?")
    expect(again[0]!.state).not.toBe("to_port")
    expect(again[0]!.item).toBe("w1")
    await c.round()
    expect((await overview()).jobs.length).toBe(jobs)
    await waitFor(async () => (await woken()) === 1, 60_000, "the re-ask waking the thread")
    if (h.platform !== "opencode") expect(c.rig.portRuns().some((r) => r.kind === "resume" && r.prompt.includes(WORK_ORDER_MARK) && r.prompt.includes('"id":"w1"'))).toBe(true)
    await turnEnded(0, "w1")

    // The same asker, at its limit: its next item is held for the thread's next turn.
    expect(await ask(0, "and please [[port:item answer|say who reviews the callback work]]")).toMatchObject([{ state: "to_port" }])
    await c.round()
    await heldFor(0, "w2", "the item held")
    expect(await woken()).toBe(1)

    // Another asker is under its own limit: it wakes the thread, and the held item rides along in the same order.
    if (h.platform === "claude-code") await c.rig.finishTurn(c.sessions[1]!)
    expect(await ask(2, "please [[port:item answer|say when the callback work lands]]")).toMatchObject([{ state: "to_port" }])
    await c.round()
    await waitFor(async () => (await woken()) === 2, 60_000, "the second asker waking the thread")
    await turnEnded(2, "w3")

    // A severe ask from the first asker passes its limit once.
    if (h.platform === "claude-code") await c.rig.finishTurn(c.sessions[1]!)
    expect(await ask(0, `${SEVERITY_MARK}\nthe callback branch was force-pushed over your work [[port:item answer|confirm your work is safe]]`)).toMatchObject([{ state: "to_port" }])
    await c.round()
    await waitFor(async () => (await woken()) === 3, 60_000, "the severe ask waking the thread")
    await turnEnded(0, "w4")

    // A second severe ask within the hour is an ordinary ask: held by the asker limit.
    expect(await ask(0, `${SEVERITY_MARK}\nstill broken [[port:item answer|check again]]`)).toMatchObject([{ state: "to_port" }])
    await c.round()
    await heldFor(0, "w5", "the second severe ask held")
    expect(await woken()).toBe(3)
  } finally { await c.close() }
}, 400_000)
