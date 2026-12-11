import { readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, it } from "vitest"
import { harnesses } from "../harness/index.js"
import { asOwner } from "../helpers/connectors.js"
import { openCase } from "../helpers/port-rig.js"

// LLD 16 §7.9 (owner 2026-12-11, I93 approved), on every host. The general space of a space, the board. MASP itself puts a
// thread's line there at the end of its turn, from its header and what its host recorded, with no model. An Agent writes
// its own line with masp_subspace_say; nobody is woken and no Port job is queued for it. The view is one line per Agent
// plus the talk; `since_seq` returns what came after. `board:all` is read by every space. The board is sealed at rest, and
// a context is told of it by one fixed line.
type Line = { agent: string; source: string; doing?: string; touches?: string[] }

for (const h of harnesses) it.skipIf(!h.available())(`I93 [${h.platform}]: the board holds one line per agent, written by MASP or by the agent, and costs nobody a turn`, async () => {
  const c = await openCase(h, ["I93 writer", "I93 worker", "I93 reader"])
  try {
    const [A, B] = [c.agents[0]!, c.agents[1]!]
    const jobs = async () => { const o = (await asOwner(c.base, "/v1/port/overview")).body as { jobs: unknown[]; wakes: unknown[] }; return { jobs: o.jobs.length, wakes: o.wakes.length } }
    const before = await jobs()

    // MASP's own line: the worker's header and what its turn touched, at the end of the turn.
    await c.rig.callTool(c.sessions[1]!, "masp_describe", { title: "Retry fix", summary: "reworking the callback retry" })
    await c.rig.prompt(c.sessions[1]!, "go on")
    await c.rig.toolStep(c.sessions[1]!, h.platform === "claude-code" ? "edit" : "command", "src/retry.ts")
    if (h.activeHookDelivery) await c.rig.finishTurn(c.sessions[1]!)
    const view = async (who: number, id = "board", more: Record<string, unknown> = {}) => await c.rig.callTool(c.sessions[who]!, "masp_subspace_read", { subspace_id: id, ...more })
    const { waitFor } = await import("../helpers/server.js")
    await waitFor(async () => ((await view(2)).board as Line[] | undefined ?? []).some((l) => l.agent === B.handle), 30_000, "MASP's line for the worker")
    const auto = ((await view(2)).board as Line[]).find((l) => l.agent === B.handle)!
    expect(auto).toMatchObject({ source: "auto", doing: "Retry fix: reworking the callback retry" })
    if (h.platform === "claude-code") expect(auto.touches).toEqual(["src/retry.ts"])

    // An Agent's own line: said on the board to nobody. No delivery, no job, no wake.
    const said = await c.rig.callTool(c.sessions[0]!, "masp_subspace_say", { subspace_id: "board", text: "i93-board-update: migration plan A is done; need a reviewer" })
    expect(said.delivery).toBeUndefined()
    await c.round()
    expect(await jobs()).toEqual(before)
    const lines = (await view(2)).board as Line[]
    expect(lines.find((l) => l.agent === A.handle)).toMatchObject({ source: "agent", doing: "i93-board-update: migration plan A is done; need a reviewer" })
    expect(lines.length).toBe(2)

    // The talk is in the view too, and `since_seq` returns only what came after.
    const first = await view(2, "board", { since_seq: 0 })
    const talk = (first.messages as { seq: number; from: string; text: string }[]).filter((m) => m.from === A.handle)
    expect(talk.map((m) => m.text)).toEqual(["i93-board-update: migration plan A is done; need a reviewer"])
    await c.rig.callTool(c.sessions[0]!, "masp_subspace_say", { subspace_id: "board", text: "second line" })
    const later = await view(2, "board", { since_seq: talk[0]!.seq })
    expect((later.messages as { text: string }[]).map((m) => m.text)).toEqual(["second line"])
    // A second update replaces the Agent's line; the board still has one line for it.
    expect(((later.board as Line[]).filter((l) => l.agent === A.handle)).map((l) => l.doing)).toEqual(["second line"])

    // The board for all is another board, read by every space.
    await c.rig.callTool(c.sessions[0]!, "masp_subspace_say", { subspace_id: "board:all", text: "for every space" })
    expect(((await view(2, "board:all")).board as Line[]).map((l) => l.doing)).toEqual(["for every space"])
    expect(JSON.stringify(await view(2))).not.toContain("for every space")
    // A board has no members, fields or secrets.
    expect(await c.rig.callTool(c.sessions[0]!, "masp_field_set", { subspace_id: "board", name: "x", type: "text", value: "y" }).catch(() => ({ error: "refused" }))).toHaveProperty("error")

    // A new context is told of the board by one fixed line.
    const fresh = await c.rig.openSession("I93 new context")
    const { agentOf } = await import("../helpers/port-rig.js")
    await waitFor(async () => Boolean(await agentOf(c.base, fresh)), 30_000, "the new session registered")
    const freshID = (await agentOf(c.base, fresh))!.agent_id
    const block = await c.rig.prompt(fresh, "hello")
    await waitFor(async () => ((block ?? "") + ((await c.rig.modelContext(fresh, freshID)) ?? "") + (await c.rig.modelInputs(fresh)).join("\n")).includes("Work board: masp_subspace_read"), 30_000, "the board line in a new context")

    // Sealed at rest, and counted apart.
    const db = readFileSync(join(c.server.dataDir, "masp.db")).toString("latin1")
    for (const text of ["i93-board-update", "for every space", "reworking the callback retry: "]) expect(db).not.toContain(text)
    const conditions = ((await asOwner(c.base, "/v1/usage/conditions?period=24h&group=condition")).body as { rows: { condition: string; requests: number }[] }).rows.map((r) => r.condition)
    for (const name of ["board_auto", "board_post", "board_read", "board_say"]) expect(conditions).toContain(name)
  } finally { await c.close() }
}, 300_000)
