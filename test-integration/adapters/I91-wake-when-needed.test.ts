import { expect, it } from "vitest"
import { SEVERITY_MARK, WORK_ORDER_MARK, parseWorkOrder } from "@masp/shared"
import { harnesses } from "../harness/index.js"
import { get } from "../helpers/server.js"
import { asOwner } from "../helpers/connectors.js"
import { openCase } from "../helpers/port-rig.js"

// LLD 16 §7.6 (owner 2026-12-11, I91 approved), on every host. What may wake a thread is what is asked, not when. An
// explicit ask its Port left as an item wakes the thread at once, with the order at the tail: OpenCode starts a turn of the
// idle session; Claude Code's waiting rewake hook is handed it; an idle open Codex thread cannot be woken, and the receipt
// says so (the host limit until spike S10). A general sweep wakes nobody. A sweep marked severe goes to each recipient's
// Port, and only the thread whose Port's check passes gets an item. Past the loop guard an item waits.
for (const h of harnesses) it.skipIf(!h.available())(`I91 [${h.platform}]: an explicit ask wakes the thread at once; a sweep wakes nobody unless it is severe and checked; the loop guard holds`, async () => {
  const c = await openCase(h, ["I91 asker", "I91 thread", "I91 other"], { MASP_WAKES_PER_HOUR: "1" })
  try {
    const [, B, D] = [c.agents[0]!, c.agents[1]!, c.agents[2]!]
    const pair = await c.room(0, 1, "I91 pair")
    const waiter = h.platform === "claude-code" ? c.rig.armRewake!(c.sessions[1]!) : undefined
    if (waiter) await new Promise((r) => setTimeout(r, 2500))

    // An explicit ask the Port cannot settle: the thread is idle, and is woken for it at once.
    expect(await c.say(0, pair, "please run the tests [[port:item do|run the callback tests and post the result]]")).toMatchObject([{ to: B.handle, state: "to_port" }])
    await c.round()
    const asked = await c.asks(0, pair)
    if (h.platform === "codex") {
      // No safe way to start a turn of an idle open Codex thread: held, with the reason, and given at its next prompt.
      expect(asked).toMatchObject([{ item: "w1", state: "held", reason: "host_cannot_wake" }])
      const { order } = await c.order(1)
      expect(order.items.map((i) => i.id)).toEqual(["w1"])
    } else if (waiter) {
      // Claude Code: the rewake hook waiting for this idle session is handed the order and exits 2, which wakes the session.
      const woke = await waiter.done
      expect(woke.code).toBe(2)
      expect(parseWorkOrder(woke.stderr)!.items.map((i) => [i.id, i.kind])).toEqual([["w1", "do"]])
    } else {
      // OpenCode: the idle session is given the order as the message that starts its turn; nobody prompted it.
      const { order, text } = await c.order(1)
      expect(order.items.map((i) => [i.id, i.kind])).toEqual([["w1", "do"]])
      expect(text).toContain(WORK_ORDER_MARK)
    }
    const wakes = async () => ((await asOwner(c.base, "/v1/port/overview")).body as { wakes: { agent: string; how: string; state: string; reason: string | null }[] }).wakes.filter((w) => w.agent === B.handle)
    expect((await wakes())[0]).toMatchObject(h.platform === "codex" ? { how: "none", state: "held", reason: "host_cannot_wake" } : { how: "idle", state: "done" })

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

    // The loop guard (one wake an hour here): a second explicit ask's item is held for the thread's next turn.
    if (h.platform !== "codex") {
      expect(await c.say(0, pair, "one more [[port:item answer|say which test file covers the retry]]")).toMatchObject([{ state: "to_port" }])
      await c.round()
      const held = (await c.asks(0, pair)).find((d) => d.item === "w2")
      expect(held).toMatchObject({ state: "held", reason: "wake_guard" })
      expect((await wakes()).at(-1)).toMatchObject({ how: "none", state: "held", reason: "wake_guard" })
    }
    // Nothing was registered for any Port session along the way.
    expect(((await get(c.base, "/v1/agents?limit=200")).json.agents as unknown[]).length).toBe(3)
  } finally { await c.close() }
}, 300_000)
