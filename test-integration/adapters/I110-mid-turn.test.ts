import { expect, it } from "vitest"
import { WORK_ORDER_MARK } from "@masp/shared"
import { harnesses } from "../harness/index.js"
import { authHeaders, waitFor } from "../helpers/server.js"
import { asOwner } from "../helpers/connectors.js"
import { openCase } from "../helpers/port-rig.js"

// LLD 16 §19 (owner 2026-12-18, I110 approved), on every host. An explicit ask that needs the thread itself reaches a thread
// that is in a turn: it is handed into that turn by the host's own hook or plugin, with the session's mark, and the thread
// answers inside the turn. No Port job, and no wake by the worker. What a real model then does with a hand-in, and that the
// thread's earlier context stays cached, are the measurements of §14.2 (S17, S19), not this test's.
// The head of a hand-in. (A session's context block also holds "[MASP-": the line that tells it its mark.)
const HAND_IN = "work order, arrived while you work]"
type Overview = { jobs: { agent: string }[]; items: { agent: string; id: string; state: string }[]; wakes: { agent: string; how: string; state: string; reason: string | null }[] }

for (const h of harnesses) it.skipIf(!h.available())(`I110 [${h.platform}]: what needs a thread that is in a turn is handed into that turn, with the session's mark`, async () => {
  const c = await openCase(h, ["I110 asker", "I110 thread"])
  try {
    const B = c.agents[1]!, b = c.sessions[1]!
    const room = await c.room(0, 1, "I110 work")
    const overview = async () => (await asOwner(c.base, "/v1/port/overview")).body as Overview
    const jobs = async () => (await overview()).jobs.filter((j) => j.agent === B.handle).length
    const item = async (id: string) => (await overview()).items.find((i) => i.agent === B.handle && i.id === id)

    // The mark MainSpace gives this Agent's adapter for its context block: six hex characters, from the Agent's own key.
    const mark = ((await (await fetch(`${c.base}/v1/roster?agent_id=${B.agent_id}`, { headers: authHeaders(c.base, B.agent_id, h.platform) })).json()) as { subspaces?: { ports?: boolean; midturn_mark?: string } }).subspaces?.midturn_mark
    expect(mark).toMatch(/^[0-9a-f]{6}$/)
    const before = await jobs()

    // The thread is in a turn. The asker needs the thread itself: the work order is handed into the running turn.
    const given = await c.rig.midTurn(b, async () => {
      const asked = await c.say(0, room, "I need you yourself: which migration plan do you choose?", [1], true)
      expect(asked[0]).toMatchObject({ to: B.handle, item: "w1" })
      expect(asked[0]!.state).not.toBe("to_port")
    })
    expect(given).toContain(`[MASP-${mark} work order, arrived while you work]`)
    expect(given).toContain("Before your next tool call")
    expect(given).toContain("continue your task where you were")
    expect(given).toContain(WORK_ORDER_MARK)
    expect(given).toContain('"id":"w1"')
    expect(given).not.toContain("which migration plan do you choose?")

    // It was given by the thread's own host: no Port job, and nothing left for the worker to wake.
    expect(await jobs()).toBe(before)
    await c.round()
    await waitFor(async () => ["ordered", "in_progress"].includes((await item("w1"))?.state ?? ""), 30_000, "the item in the order the thread was given")
    expect((await overview()).wakes.filter((w) => w.agent === B.handle && (w.state === "queued" || w.state === "running"))).toEqual([])
    expect(c.rig.portRuns().filter((r) => r.kind === "resume")).toEqual([])

    // The thread answers in the room inside its turn: the item closes.
    await c.rig.callTool(b, "masp_subspace_say", { subspace_id: room, text: "I110: plan A, the online one." })
    await waitFor(async () => (await item("w1"))?.state === "replied", 30_000, "the item closed by the reply")

    // Nothing is handed in twice: the next tool call of the same turn gets nothing.
    expect(await c.rig.midTurn(b, async () => undefined)).not.toContain(HAND_IN)
    if (h.activeHookDelivery) await c.rig.finishTurn(b)
  } finally { await c.close() }
}, 300_000)
