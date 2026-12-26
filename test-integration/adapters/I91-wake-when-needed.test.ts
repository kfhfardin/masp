import { expect, it } from "vitest"
import { SEVERITY_MARK, WORK_ORDER_MARK, parseWorkOrder } from "@masp/shared"
import { harnesses } from "../harness/index.js"
import { get } from "../helpers/server.js"
import { asOwner } from "../helpers/connectors.js"
import { openCase } from "../helpers/port-rig.js"

// LLD 16 §7.6 (owner 2026-12-11, I91 approved; 2026-12-12 "the main purpose is to awaken the thread as needed"), on every
// host. What may wake a thread is what is asked, not when. An explicit ask its Port left as an item wakes the idle, open
// thread at once, with the order as the prompt of a turn nobody typed: OpenCode's plugin starts the turn; on Claude Code
// the worker sends the order to the session's own message channel, or the waiting rewake hook is handed it; on Codex the
// worker puts it in the thread's queue and the engine that holds the thread starts the turn. A general sweep wakes nobody.
// A sweep marked severe goes to each recipient's Port, and only the thread whose Port's check passes gets an item. Past the
// loop guard an item waits.
for (const h of harnesses) it.skipIf(!h.available())(`I91 [${h.platform}]: an explicit ask wakes the thread at once; a sweep wakes nobody unless it is severe and checked; the loop guard holds`, async () => {
  const c = await openCase(h, ["I91 asker", "I91 thread", "I91 other"], { MASP_WAKES_PER_HOUR: "2" })
  try {
    const [, B, D] = [c.agents[0]!, c.agents[1]!, c.agents[2]!]
    const pair = await c.room(0, 1, "I91 pair")
    const { waitFor } = await import("../helpers/server.js")
    // The woken thread's turn, with the order as its prompt: the stand-in model of Claude Code and Codex records it; on
    // OpenCode it is among the session's model inputs.
    const ran = async (id: string) => h.platform === "opencode"
      ? (await c.rig.modelInputs(c.sessions[1]!)).some((t) => t.includes(WORK_ORDER_MARK) && t.includes(`"id":"${id}"`))
      : c.rig.portRuns().some((r) => r.kind === "resume" && r.prompt.includes(WORK_ORDER_MARK) && r.prompt.includes(`"id":"${id}"`))

    // The thread's own turn has ended: its session is open and idle.
    if (h.platform === "claude-code") await c.rig.finishTurn(c.sessions[1]!)

    // An explicit ask the Port cannot settle: the thread is woken for it at once. Nobody prompts it. OpenCode's plugin starts
    // the idle session's turn; on Claude Code no hook is waiting, so the worker's sender session carries the order to the
    // open session's channel; on Codex the worker queues the order and the engine that holds the thread starts the turn.
    expect(await c.say(0, pair, "please run the tests [[port:item do|run the callback tests and post the result <<thread:step read README.md>>]]")).toMatchObject([{ to: B.handle, state: "to_port" }])
    await c.round()
    await waitFor(() => ran("w1"), 45_000, "the order starting a turn of the idle, open thread")
    if (h.platform === "opencode") expect((await c.order(1)).order.items.map((i) => [i.id, i.kind])).toEqual([["w1", "do"]])
    else {
      const turns = c.rig.portRuns().filter((r) => r.kind === "resume")
      expect(turns).toHaveLength(1)
      expect(parseWorkOrder(turns[0]!.prompt)!.items.map((i) => [i.id, i.kind])).toEqual([["w1", "do"]])
    }
    const wakes = async () => ((await asOwner(c.base, "/v1/port/overview")).body as { wakes: { agent: string; how: string; state: string; reason: string | null; ms: number | null; woke: boolean }[] }).wakes.filter((w) => w.agent === B.handle)
    await waitFor(async () => (await wakes())[0]?.state === "done", 30_000, "the wake recorded as done")
    expect((await wakes())[0]).toMatchObject({ how: "idle", state: "done" })
    expect((await wakes())[0]!.ms).toBeGreaterThanOrEqual(0)
    // The sign it woke: the thread's own hooks reported a turn that started after the wake was decided.
    // (The Codex rig's engine runs no hooks of its own, and OpenCode's rig reports no turns.)
    if (h.platform === "claude-code") await waitFor(async () => (await wakes())[0]!.woke === true, 30_000, "the woken turn reported by the thread's hooks")

    // A general sweep: a room of three, nobody addressed. No Port job, no wake; it waits for each thread's next turn.
    const trio = String((await c.rig.callTool(c.sessions[0]!, "masp_subspace_open", { purpose: "I91 trio", members: [B.handle, D.handle] })).subspace_id)
    for (const i of [1, 2]) await c.rig.callTool(c.sessions[i]!, "masp_subspace_accept", { subspace_id: trio })
    await c.round()
    const jobs = async () => ((await asOwner(c.base, "/v1/port/overview")).body as { jobs: { state: string; asked_by: string }[] }).jobs
    const before = (await jobs()).length
    const sweep = await c.say(0, trio, "everyone: please check your branch is rebased")
    expect(sweep.map((d) => [d.state, d.reason])).toEqual([["held", "sweep"], ["held", "sweep"]])
    await c.round()
    expect((await jobs()).length).toBe(before)

    // A severe sweep goes to each recipient's Port for the check. Only the thread it concerns gets an item.
    const severe = await c.say(0, trio, `${SEVERITY_MARK}\nmain is broken by the last merge; stop pushing [[port:item-if ${D.handle} do|stop pushing to main until the merge is reverted]]`)
    expect(severe.map((d) => d.state)).toEqual(["to_port", "to_port"])
    await c.round()
    const ports = c.rig.portRuns().filter((r) => r.kind === "port" && r.prompt.includes("main is broken by the last merge"))
    expect(ports).toHaveLength(2)
    expect(ports.every((r) => r.prompt.includes("sent this to many agents"))).toBe(true)
    const items = ((await asOwner(c.base, "/v1/port/overview")).body as { items: { agent: string; state: string }[] }).items
    expect(items.filter((i) => i.agent === D.handle)).toHaveLength(1)
    expect(items.filter((i) => i.agent === B.handle)).toHaveLength(1)          // still only the first ask's item

    // A second explicit ask wakes it again. On Claude Code a rewake hook is waiting this time, and is handed the order with
    // no model call; it exits 2, which wakes the session.
    await waitFor(async () => (await c.asks(0, pair)).find((d) => d.item === "w1")?.state !== "in_progress", 60_000, "the first woken turn to end")
    const waiter = h.platform === "claude-code" ? c.rig.armRewake!(c.sessions[1]!) : undefined
    if (waiter) await new Promise((r) => setTimeout(r, 2500))
    expect(await c.say(0, pair, "and then [[port:item answer|say which test file covers the retry <<thread:step read README.md>>]]")).toMatchObject([{ state: "to_port" }])
    await c.round()
    if (waiter) {
      const woke = await waiter.done
      expect(woke.code).toBe(2)
      expect(parseWorkOrder(woke.stderr)!.items.map((i) => i.id)).toEqual(["w2"])
    } else await waitFor(() => ran("w2"), 45_000, "the second order starting a turn")
    await waitFor(async () => (await wakes()).filter((w) => w.state === "done").length === 2, 30_000, "the second wake recorded as done")

    // While the second turn runs, an OpenCode thread takes the next message into it, not through its Port.
    await waitFor(async () => (await c.asks(0, pair)).find((d) => d.item === "w2")?.state !== "in_progress", 60_000, "the second woken turn to end")
    // The loop guard (two wakes an hour here): a third explicit ask's item is held for the thread's next turn.
    expect(await c.say(0, pair, "one more [[port:item answer|say who reviews it]]")).toMatchObject([{ state: "to_port" }])
    await c.round()
    const held = (await c.asks(0, pair)).find((d) => d.item === "w3")
    expect(held).toMatchObject({ state: "held", reason: "wake_guard" })
    expect((await wakes()).at(-1)).toMatchObject({ how: "none", state: "held", reason: "wake_guard" })
    // Nothing was registered for any Port session along the way.
    expect(((await get(c.base, "/v1/agents?limit=200")).json.agents as unknown[]).length).toBe(3)
  } finally { await c.close() }
}, 300_000)
