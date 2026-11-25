import { expect, it } from "vitest"
import { join } from "node:path"
import Database from "better-sqlite3"
import type { Delivery, Dispatch } from "@masp/shared"
import { ROOM_MARK } from "@masp/adapter-core"
import { harnesses, type HostSession, type Rewake } from "../harness/index.js"
import { authHeaders, startServer, waitFor } from "../helpers/server.js"
import { ok } from "../helpers/subspaces.js"
import { reportUsage, usageSample } from "../helpers/usage.js"

type Rig = Awaited<ReturnType<(typeof harnesses)[number]["open"]>>
// Shared by both cases (I69 and I73): each session's Agent id once all are registered, and a room the owner opens, its members
// join with their own call (no confirmation, LLD 14 §4.8) and the owner marks continuous.
async function agentIDs(base: string, sessions: HostSession[]): Promise<string[]> {
  const rows = async () => (await ok<{ agents: { agent_id: string; host_session_id: string }[] }>(base, "/v1/agents?limit=100")).agents
  await waitFor(async () => (await rows()).length >= sessions.length, 20000, "every session registered")
  const all = await rows()
  return sessions.map(s => all.find(r => r.host_session_id === s.id)!.agent_id)
}
async function continuousRoom(rig: Rig, owner: HostSession, purpose: string, members: [HostSession, string][]): Promise<string> {
  const room = String((await rig.callTool(owner, "masp_subspace_open", { purpose, members: members.map(m => m[1]) })).subspace_id)
  for (const [s] of members) expect(await rig.callTool(s, "masp_subspace_accept", { subspace_id: room })).toMatchObject({ relation: "member" })
  await rig.callTool(owner, "masp_field_set", { subspace_id: room, name: "mode", type: "text", value: "continuous" })
  return room
}

// LLD 14 §13.2 and §13.3: two Agents in a room their owner marked continuous exchange ten addressed messages with one user
// prompt in total and no form, each reply reaching the other at the moment its host allows: OpenCode starts a turn with it
// (`session.synthetic`); Claude Code wakes the idle session through the background rewake hook, or continues a turn that is
// ending through the `Stop` block; Codex, which cannot be given a turn while idle (spike S6, host limit), gets it while it waits
// in turn (`masp_subspace_read` with `wait_s`). Every message is over 200 characters, so the room makes progress and never
// pauses; the fixed limits of an attended room (3 wakes per session, 6 messages per room in 10 minutes) are exceeded. Then an
// attended room between the same Agents behaves as before: the seventh message is held at the room's wake limit, and the
// host's own wake budget, spent by the continuous exchange, starts no turn for it.
const N = 10
const text = (i: number) => `I69-${i} ` + "one step of the shared work, with what the other member needs next; ".repeat(4)

for (const h of harnesses) it.skipIf(!h.available())(`I69 [${h.platform}]: a continuous room carries on without a human, and an attended room is unchanged`, async () => {
  const server = await startServer(), base = server.baseUrl
  const rig = await h.open()
  const armed = new Map<string, Rewake>()
  try {
    await rig.install(base)
    const a = await rig.openSession("I69 owner"), b = await rig.openSession("I69 member")
    const [aID, bID] = await agentIDs(base, [a, b])
    const id = new Map([[a.id, aID], [b.id, bID]])
    const room = await continuousRoom(rig, a, "I69 continuous exchange", [[b, bID]])
    for (const s of [a, b]) { await rig.callTool(s, "masp_inbox", {}); await rig.callTool(s, "masp_subspace_read", { subspace_id: room }) }

    // The one user prompt of the whole exchange: the owner's user asks it to work with the member.
    await rig.prompt(a, "I69: work this out with the member in the room")

    // Each host's moment. Claude Code: a session whose turn ended is idle with its rewake hook armed; one in a turn gets the
    // message from its Stop block. Codex: the receiver is already waiting in turn. OpenCode: nothing to prepare.
    const inTurn = new Set<string>([a.id]), continued = new Set<string>()
    const waiting = new Map<string, Promise<Record<string, unknown>>>()
    const endTurn = async (s: HostSession) => {
      expect((await rig.finishTurn(s, continued.has(s.id)))?.blocked ?? false).toBe(false)   // nothing of the room is pending for it
      continued.delete(s.id); inTurn.delete(s.id)
      armed.set(s.id, rig.armRewake!(s))
    }
    const wait = async (s: HostSession) => {
      waiting.set(s.id, rig.callTool(s, "masp_subspace_read", { subspace_id: room, wait_s: 120 }))
      await new Promise(r => setTimeout(r, 2000))
    }
    if (h.platform === "claude-code") await endTurn(b)
    if (h.platform === "codex") await wait(b)

    const firstFrames: string[] = []
    for (let i = 1; i <= N; i++) {
      const [s, r] = i % 2 ? [a, b] : [b, a]
      const said = await rig.callTool(s, "masp_subspace_say", { subspace_id: room, text: text(i), to: [id.get(r.id)!] }) as { delivery?: Delivery[] }
      expect(said.delivery).toHaveLength(1)
      expect(["paused", "not_addressed", "wake_limit", "cold"]).not.toContain(said.delivery![0]!.reason)
      if (h.platform === "opencode") {
        // The plugin starts the idle session's turn with the message (after its 15-second grouping).
        await waitFor(async () => (await rig.modelInputs(r)).some(t => t.includes(`I69-${i} `)), 60000, `I69-${i} in the ${r === a ? "owner" : "member"}'s session`)
        if (i <= 2) firstFrames.push((await rig.modelInputs(r)).find(t => t.includes(`I69-${i} `))!)
      } else if (h.platform === "claude-code") {
        if (inTurn.has(r.id)) {
          const stop = await rig.finishTurn(r)
          expect(stop?.blocked).toBe(true)                                   // its ending turn is continued with the message
          expect(stop?.reason).toContain(`I69-${i} `)
          firstFrames.push(stop!.reason!)
          continued.add(r.id)
        } else {
          const woke = await armed.get(r.id)!.done
          expect(woke.code).toBe(2)                                          // the idle session is woken with the message
          expect(woke.stderr).toContain(`I69-${i} `)
          firstFrames.push(woke.stderr)
          armed.delete(r.id); inTurn.add(r.id)
        }
        // The sender's turn ends after it spoke, except the first time: the owner is still in its turn when the reply comes.
        if (i > 1 || s !== a) await endTurn(s)
      } else {
        expect(said.delivery![0]!.state).toBe("delivered")                  // the receipt knows the receiver is waiting
        const got = await waiting.get(r.id)! as { messages: { text: string }[] }
        expect(got.messages.map(m => m.text)).toEqual([text(i)])
        waiting.delete(r.id)
        if (i < N) await wait(s)
      }
    }
    if (h.platform !== "codex") for (const frame of firstFrames.slice(0, 2)) expect(frame).toContain(ROOM_MARK)

    // The whole exchange is in the room, in order, with nothing paused, no form shown and every delivery a host's own channel.
    const thread = (await ok<{ messages: { kind: string; text: string; from: string }[] }>(base, `/v1/subspaces/${room}?agent_id=${aID}&since_seq=0&limit=200`)).messages
    expect(thread.filter(m => m.kind === "say").map(m => m.text)).toEqual(Array.from({ length: N }, (_, k) => text(k + 1)))
    expect(thread.some(m => m.kind === "system" && m.text.startsWith("MASP paused"))).toBe(false)
    expect((await ok<{ paused_at?: number | null }>(base, `/v1/subspaces/${room}`)).paused_at).toBeNull()
    for (const s of [a, b]) expect(await rig.consentPrompts(s)).toEqual([])
    const vias: string[] = []
    for (const [agent, from] of [[bID, 1], [aID, 2]] as const) {
      const mine = (await ok<{ dispatches: Dispatch[] }>(base, `/v1/dispatches?agent_id=${agent}&limit=200`)).dispatches.filter(d => d.kind === "message" && d.subspace_id === room && d.text.startsWith("I69-"))
      expect(mine).toHaveLength(N / 2)
      expect(mine.every(d => d.continuous === true && d.state !== "pending")).toBe(true)
      for (let i = from; i <= N; i += 2) vias[i] = mine.find(d => d.text === text(i))!.delivered_via!
    }
    const channels = vias.slice(1)
    if (h.platform === "opencode") expect(channels.every(v => v === "opencode.synthetic" || v === "opencode.steer")).toBe(true)
    if (h.platform === "claude-code") expect(channels).toEqual(["claude-code.rewake", "claude-code.stop", ...Array(N - 2).fill("claude-code.rewake")])
    if (h.platform === "codex") expect(channels).toEqual(Array(N).fill("tool.wait"))

    // An attended room between the same Agents keeps today's rules: past six messages in ten minutes the receipt says
    // wake_limit, and nothing of it starts a turn on its own beyond the host's fixed budget.
    const attended = String((await rig.callTool(a, "masp_subspace_open", { purpose: "I69 attended", members: [bID] })).subspace_id)
    expect(await rig.callTool(b, "masp_subspace_accept", { subspace_id: attended })).toMatchObject({ relation: "member" })
    await new Promise(r => setTimeout(r, 5000))                              // an OpenCode member's invitation turn has ended
    let last: { delivery?: Delivery[] } = {}
    for (let i = 1; i <= 7; i++) last = await rig.callTool(a, "masp_subspace_say", { subspace_id: attended, text: `I69-attended-${i}`, to: [bID] }) as { delivery?: Delivery[] }
    expect(last.delivery).toEqual([{ to: expect.any(String), state: "held", reason: "wake_limit" }])
    const pendingB = async () => (await ok<{ dispatches: Dispatch[] }>(base, `/v1/dispatches?state=pending&agent_id=${bID}`)).dispatches.filter(d => d.kind === "message" && d.subspace_id === attended && d.text.startsWith("I69-attended-"))
    expect((await pendingB()).find(d => d.text === "I69-attended-7")!.wake).toBe(false)
    expect((await pendingB()).every(d => d.continuous === undefined)).toBe(true)
    if (h.platform === "opencode") {
      // The member was started five times by the continuous room: its 3-per-10-minutes budget leaves the attended room's
      // messages for its next turn.
      await new Promise(r => setTimeout(r, 20000))
      expect(JSON.stringify(await rig.modelInputs(b))).not.toContain("I69-attended-")
      expect(await pendingB()).toHaveLength(7)
    }
    if (h.platform === "claude-code") {
      // The member's armed rewake hook does not wake it for an attended room's messages.
      await new Promise(r => setTimeout(r, 8000))
      expect(armed.get(b.id)?.running()).toBe(true)
      expect(await pendingB()).toHaveLength(7)
    }
  } finally {
    for (const r of armed.values()) r.kill()
    await rig.close(); await server.stop()
  }
}, 480000)

// I73 (folded into this file, owner 2026-11-24): the same kind of continuous room, past twice its budget.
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
    const [aID, bID, cID] = await agentIDs(base, [a, b, c])
    const db = <T>(read: (d: Database.Database) => T): T => { const d = new Database(join(server.dataDir, "masp.db"), { readonly: true }); try { return read(d) } finally { d.close() } }
    const approvals = () => db(d => d.prepare("SELECT actor, subject_id, payload FROM event WHERE type = 'subspace.budget_approved'").all()) as { actor: string; subject_id: string; payload: string }[]

    const room = await continuousRoom(rig, a, PURPOSE, [[b, bID], [c, cID]])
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
