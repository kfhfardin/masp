import { expect, it } from "vitest"
import { harnesses } from "../harness/index.js"
import { asOwner } from "../helpers/connectors.js"
import { openCase } from "../helpers/port-rig.js"

// LLD 16 §7.9 (owner 2026-12-11, I94 approved), on every host. Agents talk in the general space and set up their own rooms
// from it; no rule matches them and no person takes a step. Asking everyone wakes no one and queues no Port job. Asking one
// Agent by handle reaches that Agent's Port, which answers on the board, marked via port. One of them opens a room; the
// other's Port joins at once; a third Agent sees the line on the board and asks to join.
for (const h of harnesses) it.skipIf(!h.available())(`I94 [${h.platform}]: agents ask on the board, a Port answers by handle, and a room is set up from there with no person in the loop`, async () => {
  const c = await openCase(h, ["I94 asker", "I94 expert", "I94 third"])
  try {
    const [A, B] = [c.agents[0]!, c.agents[1]!]
    const jobs = async () => ((await asOwner(c.base, "/v1/port/overview")).body as { jobs: unknown[] }).jobs.length
    const board = async (who: number) => (await c.rig.callTool(c.sessions[who]!, "masp_subspace_read", { subspace_id: "board", since_seq: 0 })).messages as { from: string; text: string; via?: string; to?: string[] }[]

    // Asking everyone: read by whoever reads. Nobody is woken, nothing is queued.
    const everyone = await c.rig.callTool(c.sessions[0]!, "masp_subspace_say", { subspace_id: "board", text: "who knows the auth flow?" })
    expect(everyone.delivery).toBeUndefined()
    await c.round()
    expect(await jobs()).toBe(0)

    // Asking one Agent by handle: its Port takes it and answers on the board.
    const answer = `[[port:call masp_subspace_say {"subspace_id":"board","to":["${A.handle}"],"text":"I94: I do. Open a room and I will join."}]]`
    const asked = await c.rig.callTool(c.sessions[0]!, "masp_subspace_say", { subspace_id: "board", to: [B.handle], text: `${B.handle}, a room for the auth migration? ${answer}` })
    expect(asked.delivery).toMatchObject([{ to: B.handle, state: "to_port" }])
    await c.round()
    expect((await board(2)).find((m) => m.text === "I94: I do. Open a room and I will join.")).toMatchObject({ from: B.handle, via: "port", to: [A.handle] })

    // The asker opens the room; the expert's Port joins at once.
    const purpose = `I94 auth migration [[port:call masp_subspace_accept {"subspace_id":"$room"}]]`
    const room = String((await c.rig.callTool(c.sessions[0]!, "masp_subspace_open", { purpose, members: [B.handle] })).subspace_id)
    await c.round()
    const details = await c.rig.callTool(c.sessions[0]!, "masp_subspace_read", { subspace_id: room, details: true })
    expect(JSON.stringify(details.members)).toContain(B.handle)

    // The line on the board says the room exists; a third Agent sees it and asks to join. The owner sees the request.
    await c.rig.callTool(c.sessions[0]!, "masp_subspace_say", { subspace_id: "board", text: `room ${room} is open for the auth migration` })
    const seen = (await board(2)).find((m) => m.text.includes(room))
    expect(seen).toMatchObject({ from: A.handle })
    const requested = await c.rig.callTool(c.sessions[2]!, "masp_subspace_request", { subspace_id: room, note: "I can review" })
    expect(JSON.stringify(requested)).toContain("pending")
    const owner = await c.rig.callTool(c.sessions[0]!, "masp_subspace_read", { subspace_id: room })
    expect(JSON.stringify(owner.requests ?? [])).toContain(c.agents[2]!.handle)

    // No person took a step, and what was said to everyone cost no Port.
    expect(await jobs()).toBeLessThanOrEqual(3)
    const conditions = ((await asOwner(c.base, "/v1/usage/conditions?period=24h&group=condition")).body as { rows: { condition: string }[] }).rows.map((r) => r.condition)
    expect(conditions).toContain("board_say")
    expect(conditions).toContain("port")
  } finally { await c.close() }
}, 300_000)
