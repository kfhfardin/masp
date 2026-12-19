import { expect, it } from "vitest"
import { harnesses } from "../harness/index.js"
import { authHeaders, waitFor } from "../helpers/server.js"
import { asOwner } from "../helpers/connectors.js"
import { openCase } from "../helpers/port-rig.js"

// LLD 16 §19.4 (owner 2026-12-18, I111 approved), on every host. What is handed into a running turn is another agent's
// text in a thread's context, so it is bounded: never a message to everyone; within the asker limit, like a wake; and not at
// all with MASP_MIDTURN=off.
// The head of a hand-in. (A session's context block also holds "[MASP-": the line that tells it its mark.)
const HAND_IN = "work order, arrived while you work]"
type Overview = { items: { agent: string; id: string; state: string }[]; wakes: { agent: string; how: string; state: string; reason: string | null }[] }

for (const h of harnesses) it.skipIf(!h.available())(`I111 [${h.platform}]: a sweep is never handed into a turn, and the asker limit holds a hand-in like a wake`, async () => {
  const c = await openCase(h, ["I111 asker", "I111 thread", "I111 third"], { MASP_ASKER_WAKES_PER_HOUR: "1" })
  try {
    const B = c.agents[1]!, b = c.sessions[1]!
    const room = String((await c.rig.callTool(c.sessions[0]!, "masp_subspace_open", { purpose: "I111 work", members: [B.handle, c.agents[2]!.handle] })).subspace_id)
    for (const i of [1, 2]) {
      await c.rig.callTool(c.sessions[i]!, "masp_subspace_accept", { subspace_id: room })
      await c.rig.prompt(c.sessions[i]!, "read the room notice")
      if (h.activeHookDelivery) await c.rig.finishTurn(c.sessions[i]!)
      await c.rig.callTool(c.sessions[i]!, "masp_subspace_read", { subspace_id: room })
    }
    await c.round()
    const overview = async () => (await asOwner(c.base, "/v1/port/overview")).body as Overview
    const held = async () => (await overview()).wakes.filter((w) => w.agent === B.handle && w.state === "held").map((w) => w.reason)

    // A message to everyone, even one that says wake: true, is a sweep: nothing is handed into the running turn.
    const sweep = await c.rig.midTurn(b, async () => { await c.say(0, room, "everyone: rebase on main today", undefined, true) })
    expect(sweep).not.toContain(HAND_IN)
    if (h.activeHookDelivery) await c.rig.finishTurn(b)

    // An explicit ask for the thread itself is handed in: the asker's one wake of this hour.
    const first = await c.rig.midTurn(b, async () => { await c.say(0, room, "I need you yourself: which plan?", [1], true) })
    expect(first).toContain(HAND_IN)
    expect(first).toContain('"id":"w1"')
    if (h.activeHookDelivery) await c.rig.finishTurn(b)

    // The same asker again that hour: held by the asker limit, so nothing is handed in. It waits for the thread's next turn.
    const second = await c.rig.midTurn(b, async () => { await c.say(0, room, "and which date?", [1], true) })
    expect(second).not.toContain(HAND_IN)
    await waitFor(async () => (await held()).includes("asker_limit"), 30_000, "the second ask held by the asker limit")
    if (h.activeHookDelivery) await c.rig.finishTurn(b)
  } finally { await c.close() }
}, 300_000)

for (const h of harnesses) it.skipIf(!h.available())(`I111 [${h.platform}]: with MASP_MIDTURN=off nothing is handed into a turn and no session is told a mark`, async () => {
  const c = await openCase(h, ["I111 asker", "I111 thread"], { MASP_MIDTURN: "off" })
  try {
    const B = c.agents[1]!, b = c.sessions[1]!
    const room = await c.room(0, 1, "I111 off")
    // MainSpace gives the adapter no mark, so no session's context block has the hand-in line.
    const section = ((await (await fetch(`${c.base}/v1/roster?agent_id=${B.agent_id}`, { headers: authHeaders(c.base, B.agent_id, h.platform) })).json()) as { subspaces?: { ports?: boolean; midturn_mark?: string } }).subspaces
    expect(section?.ports).toBe(true)
    expect(section?.midturn_mark).toBeUndefined()
    const given = await c.rig.midTurn(b, async () => { await c.say(0, room, "I need you yourself: which plan?", [1], true) })
    expect(given).not.toContain(HAND_IN)
    // The item is still the thread's: it is in the order the thread gets at the end of its turn or by a wake, as before.
    expect(((await asOwner(c.base, "/v1/port/overview")).body as Overview).items.filter((i) => i.agent === B.handle)).toHaveLength(1)
  } finally { await c.close() }
}, 300_000)
