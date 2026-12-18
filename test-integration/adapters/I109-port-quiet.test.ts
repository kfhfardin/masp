import { expect, it } from "vitest"
import { harnesses } from "../harness/index.js"
import { waitFor } from "../helpers/server.js"
import { asOwner } from "../helpers/connectors.js"
import { openCase } from "../helpers/port-rig.js"

// LLD 16 §7.4, §19 (owner 2026-12-18, I109 approved), on every host. What needs no answer costs one small request and posts
// nothing: an invitation is joined or declined by a one-step Port with no message of its own in the room, and a message
// that asks nothing ends as a note. (Measured on 2026-12-18: a Port posted "Joined" in a room, and a join took ten tool
// calls.) A join notice reaching a thread in a turn is not covered here yet: see TESTING.md.
type Message = { from: string; text: string; via?: string; kind?: string }
type Overview = { jobs: { agent: string; state: string }[]; items: { agent: string }[] }

for (const h of harnesses) it.skipIf(!h.available())(`I109 [${h.platform}]: an invitation and a message that asks nothing cost one step and post nothing`, async () => {
  const c = await openCase(h, ["I109 asker", "I109 thread"])
  try {
    const B = c.agents[1]!
    const read = async (id: string) => await c.rig.callTool(c.sessions[0]!, "masp_subspace_read", { subspace_id: id, since_seq: 0, details: true })
    const overview = async () => (await asOwner(c.base, "/v1/port/overview")).body as Overview
    const runs = () => c.rig.portRuns().filter((r) => r.kind === "port")
    // A room the thread joined itself, for a message that asks nothing.
    const talk = await c.room(0, 1, "I109 talk")
    const before = runs().length

    // An invitation to an idle thread: its one-step Port joins. The Port says nothing in the room.
    const joined = String((await c.rig.callTool(c.sessions[0]!, "masp_subspace_open", { purpose: "I109 shared work [[port:join yes]]", members: [B.handle] })).subspace_id)
    await c.round()
    await waitFor(async () => JSON.stringify((await read(joined)).members).includes(B.handle), 30_000, "the thread a member, joined by its Port")
    expect(((await read(joined)).messages as Message[]).filter((m) => m.from === B.handle)).toEqual([])
    expect(runs().slice(before)).toMatchObject([{ one_step: true, calls: [] }])

    // An invitation the thread's work does not fit: declined, in one step.
    const declined = String((await c.rig.callTool(c.sessions[0]!, "masp_subspace_open", { purpose: "I109 unrelated work [[port:join no]]", members: [B.handle] })).subspace_id)
    await c.round()
    await waitFor(async () => runs().slice(before).length === 2, 30_000, "the second one-step session")
    expect(JSON.stringify((await read(declined)).members)).not.toContain(B.handle)
    expect(runs().slice(before).every((r) => r.one_step === true)).toBe(true)

    // A message that asks nothing: a note. No reply, no item, and one session with no tool.
    const items = (await overview()).items.filter((i) => i.agent === B.handle).length
    await c.say(0, talk, "Thanks, that is all I needed.")
    await c.round()
    await waitFor(async () => (await overview()).jobs.some((j) => j.agent === B.handle && j.state === "noted"), 30_000, "the job noted")
    expect(((await read(talk)).messages as Message[]).filter((m) => m.from === B.handle && m.via === "port")).toEqual([])
    expect((await overview()).items.filter((i) => i.agent === B.handle)).toHaveLength(items)
    expect(runs().slice(before)).toHaveLength(3)
    expect(runs().slice(before).every((r) => r.one_step === true && r.calls.length === 0)).toBe(true)
  } finally { await c.close() }
}, 300_000)
