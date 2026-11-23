import { expect, it } from "vitest"
import { join } from "node:path"
import Database from "better-sqlite3"
import type { Delivery, Dispatch } from "@masp/shared"
import { harnesses, type Rewake } from "../harness/index.js"
import { authHeaders, startServer, waitFor } from "../helpers/server.js"
import { ok } from "../helpers/subspaces.js"
import { reportUsage, usageSample } from "../helpers/usage.js"

// LLD 14 §13.4 (owner, 2026-11-23): at twice a continuous room's token budget a member's room messages stop starting turns. The
// user types `approved` in the thread of the Agent that owns the room: that host's prompt hook relays only that it was typed, the
// room continues with a new allowance and the held messages wake again, while the prompt still reaches the model with one MASP
// line. A non-owner's `approved` continues nothing, and the route refuses the owner credential and a model-held call token.
const BUDGET = 100_000
const PURPOSE = "I73 continuous work"
const LINE = "[MASP] Your user typed approved: the continuous room"

for (const h of harnesses) it.skipIf(!h.available())(`I73 [${h.platform}]: the owning Agent's user types approved and a held continuous room continues`, async () => {
  const rig = await h.open()
  const server = await startServer({ dataDir: join(rig.home, ".masp"), env: { MASP_ROOM_UNATTENDED_TOKENS: String(BUDGET) } }), base = server.baseUrl
  let armed: Rewake | undefined
  try {
    await rig.install(base)
    const a = await rig.openSession("I73 owner"), b = await rig.openSession("I73 held member"), c = await rig.openSession("I73 other member")
    const rows = async () => (await ok<{ agents: { agent_id: string; host_session_id: string }[] }>(base, "/v1/agents?limit=100")).agents
    await waitFor(async () => (await rows()).length >= 3, 20000, "I73 registrations")
    const id = async (s: { id: string }) => (await rows()).find(r => r.host_session_id === s.id)!.agent_id
    const [aID, bID, cID] = [await id(a), await id(b), await id(c)]
    const db = <T>(read: (d: Database.Database) => T): T => { const d = new Database(join(server.dataDir, "masp.db"), { readonly: true }); try { return read(d) } finally { d.close() } }
    const approvals = () => db(d => d.prepare("SELECT actor, subject_id, payload FROM event WHERE type = 'subspace.budget_approved'").all()) as { actor: string; subject_id: string; payload: string }[]

    const room = String((await rig.callTool(a, "masp_subspace_open", { purpose: PURPOSE, members: [bID, cID] })).subspace_id)
    for (const s of [b, c]) expect(await rig.callTool(s, "masp_subspace_accept", { subspace_id: room })).toMatchObject({ relation: "member" })
    await rig.callTool(a, "masp_field_set", { subspace_id: room, name: "mode", type: "text", value: "continuous" })
    // OpenCode: the members' invitation turns have ended, so the held message is not steered into a running turn.
    if (h.platform === "opencode") await new Promise(r => setTimeout(r, 8000))
    // The member's continuous-room turns of the last 24 hours, as its host's adapter reports them: past twice the budget.
    await reportUsage(base, bID, h.platform, [usageSample(Date.now(), { kind: "room", cache_read: 2.5 * BUDGET })])

    const said = await rig.callTool(a, "masp_subspace_say", { subspace_id: room, text: "I73 held for the member", to: [bID] }) as { delivery?: Delivery[] }
    expect(said.delivery).toEqual([{ to: expect.any(String), state: "held", reason: "paused" }])
    const message = async () => (await ok<{ dispatches: Dispatch[] }>(base, `/v1/dispatches?agent_id=${bID}&limit=200`)).dispatches.find(d => d.kind === "message" && d.text === "I73 held for the member")!
    expect(await message()).toMatchObject({ state: "pending", wake: false, continuous: true })
    if (h.platform === "claude-code") armed = rig.armRewake!(b)   // the held member's session is idle with its rewake hook armed

    // The route: the host's adapter credential for the owner Agent only. The owner credential and a call token are refused.
    expect((await fetch(base + "/v1/subspaces/continue", { method: "POST", headers: authHeaders(base), body: "{}" })).status).toBe(403)
    const token = (await (await fetch(base + "/v1/auth/session", { method: "POST", headers: authHeaders(base, aID, h.platform), body: JSON.stringify({ agent_id: aID }) })).json() as { agent_token: string }).agent_token
    expect((await fetch(base + "/v1/subspaces/continue", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + token }, body: "{}" })).status).toBe(403)

    // A member that does not own the room types approved: nothing continues and no MASP line is added.
    const other = await rig.prompt(c, "approved")
    expect(other ?? "").not.toContain(LINE)
    await new Promise(r => setTimeout(r, 2000))
    expect(approvals()).toEqual([])
    expect(await message()).toMatchObject({ state: "pending", wake: false })
    if (armed) expect(armed.running()).toBe(true)

    // The owner's user types approved in the owner's thread. The prompt is not blocked: it reaches the model with the line.
    let seen: string | undefined
    if (h.platform === "claude-code") {
      const hook = (rig as unknown as { hook(p: Record<string, unknown>): string }).hook.bind(rig)
      const printed = hook({ session_id: a.id, cwd: a.directory, hook_event_name: "UserPromptSubmit", prompt: "approved" }).trim().split("\n").filter(l => l.startsWith("{"))
      expect(printed).toHaveLength(1)
      const out = JSON.parse(printed[0]!) as { decision?: string; systemMessage?: string; hookSpecificOutput?: { additionalContext?: string } }
      expect(out.decision).toBeUndefined()
      expect(out.systemMessage).toContain(LINE)                                 // shown to the user
      seen = out.hookSpecificOutput?.additionalContext                         // and to the model
    } else seen = await rig.prompt(a, "approved")
    if (h.platform === "opencode") {
      // OpenCode keeps the prompt as typed and adds the line after it, in the request the model receives.
      await waitFor(async () => (await rig.modelContext(a, aID) ?? "").includes("Your user typed approved: the continuous room"), 20000, "the owner's prompt and line in its model request")
      seen = await rig.modelContext(a, aID)
    }
    expect(seen).toContain(h.platform === "opencode" ? "Your user typed approved: the continuous room" : LINE)
    expect(seen).toContain(PURPOSE)
    await waitFor(async () => approvals().length === 1, 15000, "the room's approval")
    expect(approvals()).toEqual([{ actor: aID, subject_id: room, payload: expect.stringContaining(bID) }])
    expect(approvals()[0]!.payload).not.toContain("approved")

    // The held message wakes again: Claude Code's armed rewake hook wakes the idle member with it; OpenCode starts its turn; on
    // Codex (no idle wake, host limit) it may now start a turn and reaches the member at the moment its host allows.
    if (h.platform === "claude-code") {
      const woke = await armed!.done
      expect(woke.code).toBe(2)
      expect(woke.stderr).toContain("I73 held for the member")
      armed = undefined
    } else if (h.platform === "opencode") {
      await waitFor(async () => (await rig.modelInputs(b)).some(t => t.includes("I73 held for the member")), 60000, "the held message in the member's session")
    } else {
      const now = await message()
      expect(now.state).toBe("pending")
      expect(now.wake).toBeUndefined()
    }
    const next = await rig.callTool(a, "masp_subspace_say", { subspace_id: room, text: "I73 after the approval", to: [bID] }) as { delivery?: Delivery[] }
    expect(next.delivery![0]!.reason).not.toBe("paused")
    // Nothing held now: a second approved continues nothing and adds no line.
    if (h.platform !== "opencode") expect(await rig.prompt(a, "approved") ?? "").not.toContain(LINE)
    await new Promise(r => setTimeout(r, 1000))
    expect(approvals()).toHaveLength(1)
  } finally { armed?.kill(); await server.stop(); await rig.close() }
}, 240000)
