import { expect, it } from "vitest"
import { WORK_ORDER_MARK } from "@masp/shared"
import { harnesses } from "../harness/index.js"
import { get } from "../helpers/server.js"
import { asOwner } from "../helpers/connectors.js"
import { openCase } from "../helpers/port-rig.js"

// LLD 16 §7.6 (owner 2026-12-11, I99 approved), on every host. A thread whose session is closed is woken as a user would
// wake it: the worker resumes the thread's own session through the host's own command line, with the work order as the
// prompt. The same Agent runs the turn and replies; nothing new is registered; a general sweep resumes nothing. What the
// model in the resumed turn does is written by the test into the item's need (fake-host-port.mjs). `MASP_PORT_RESUME=off`
// and the loop guard for a closed thread are decideWake's unit test.
const thread = (room: string) => `<<thread:call masp_field_set {"subspace_id":"self","name":"doing","type":"text","value":"w1"}>> <<thread:call masp_subspace_say {"subspace_id":"${room}","text":"I99 done"}>>`

for (const h of harnesses) it.skipIf(!h.available())(`I99 [${h.platform}]: a closed thread is resumed with the work order and does the work as itself`, async () => {
  const c = await openCase(h, ["I99 asker", "I99 thread"])
  try {
    const B = c.agents[1]!
    const pair = await c.room(0, 1, "I99 pair")
    const wakes = async () => ((await asOwner(c.base, "/v1/port/overview")).body as { wakes: { agent: string; how: string; cache: string; state: string; reason: string | null }[] }).wakes.filter((w) => w.agent === B.handle)

    // The user closes the session. A general sweep to it resumes nothing.
    await c.rig.endSession(c.sessions[1]!)
    // Closing a session can take a host a while (the OpenCode rig stops its server and starts it again for the asker).
    // MainSpace takes a worker that has not asked for 45 seconds to be gone, so the worker asks again first.
    await c.rig.callTool(c.sessions[0]!, "masp_whoami", {})
    await c.round()
    // Another Agent asks the closed thread for work. Its Port still runs (the thread's state does not matter) and leaves an item.
    expect(await c.say(0, pair, `please run the tests [[port:item do|do it ${thread("$room")}]]`)).toMatchObject([{ to: B.handle, state: "to_port" }])
    await c.round()
    expect(c.rig.portRuns().filter((r) => r.kind === "port")).toHaveLength(1)
    // Claude Code and Codex report a session's end, so MainSpace knows it is closed and the worker resumes it. OpenCode
    // reports none: its server holds every session, and when the rig's server is up again MainSpace may see the session as
    // idle and wake it through that server instead. Either way the thread is brought back with nobody prompting it.
    const how = (await wakes())[0]!.how
    if (h.platform === "opencode") expect(["resume", "idle"]).toContain(how)
    else expect((await wakes())[0]).toMatchObject({ how: "resume", cache: "closed" })

    // The worker's next round resumes the thread's own session with the order as the prompt.
    await c.round()
    const read = async () => await c.rig.callTool(c.sessions[0]!, "masp_subspace_read", { subspace_id: pair, since_seq: 0 })
    const { waitFor } = await import("../helpers/server.js")
    await waitFor(async () => ((await read()).messages as { text: string }[]).some((m) => m.text === "I99 done"), 60_000, "the thread's own reply")
    const resumed = c.rig.portRuns().filter((r) => r.kind === "resume")
    expect(resumed).toHaveLength(1)
    expect(resumed[0]!.prompt).toContain(WORK_ORDER_MARK)
    expect(resumed[0]!.calls.map((x) => x.tool)).toEqual(["masp_field_set", "masp_subspace_say"])

    // The same Agent ran the turn and replied in the room: the item is closed, and the reply is the thread's own.
    const after = await read()
    const reply = (after.messages as { from: string; text: string; via?: string }[]).find((m) => m.text === "I99 done")
    expect(reply).toMatchObject({ from: B.handle })
    expect(reply!.via).toBeUndefined()
    expect(((after.asks ?? []) as { item: string; state: string }[]).find((d) => d.item === "w1")).toMatchObject({ state: "replied" })
    expect((await wakes())[0]).toMatchObject({ how, state: "done" })
    expect(((await get(c.base, "/v1/agents?limit=200")).json.agents as unknown[]).length).toBe(2)
    const events = ((await asOwner(c.base, "/v1/events?limit=500")).body as { events: { type: string; payload: Record<string, unknown> }[] }).events
    expect(events.filter((e) => e.type === "port.wake").map((e) => e.payload.how)).toEqual([how])
    if (how === "resume") expect(events.some((e) => e.type === "port.wake_done")).toBe(true)
  } finally { await c.close() }
}, 300_000)
