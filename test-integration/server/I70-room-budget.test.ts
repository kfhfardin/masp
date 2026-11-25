import { afterAll, beforeAll, expect, it } from "vitest"
import type { Delivery, Dispatch } from "@masp/shared"
import { authHeaders, startServer, type RunningServer } from "../helpers/server.js"
import { agents, consented, joinMembers, ok } from "../helpers/subspaces.js"
import { reportUsage, usageSample } from "../helpers/usage.js"

// LLD 14 §13.4, through HTTP on the real server with usage reported as a host's adapter reports it: in a continuous room the
// fixed room limit gives way to three bounds (the 24-hour `room` token budget per Agent, the pause after three quiet turns, the
// cold hold), and only an addressed member is woken. The sender's receipt says why a message is held.
let server: RunningServer
const base = () => server.baseUrl
const BUDGET = 100_000
const DAY = 24 * 60 * 60_000
let a: string, b: string, c: string, cold: string, e: string, f: string

type Said = { message_id: string; delivery: Delivery[] }
const open = async (purpose: string, members: string[], mode: "continuous" | "attended" = "continuous") => {
  const room = (await consented<{ subspace_id: string }>(base(), "/v1/subspaces", { agent_id: a, purpose, members })).subspace_id
  await joinMembers(base(), room, members)
  if (mode === "continuous") await ok(base(), `/v1/subspaces/${room}/fields/mode`, { agent_id: a, type: "text", value: "continuous" }, "PUT")
  return room
}
const say = (room: string, from: string, text: string, to?: string[]) => ok<Said>(base(), `/v1/subspaces/${room}/messages`, { agent_id: from, text, ...(to ? { to } : {}) })
// The room messages pending for an Agent (the owner's "mode = continuous" field line is one too, and never wakes).
const pending = async (agent: string, room: string) => (await ok<{ dispatches: Dispatch[] }>(base(), `/v1/dispatches?state=pending&agent_id=${agent}`)).dispatches.filter(d => d.subspace_id === room && d.kind === "message")
const receipt = (said: Said) => Object.fromEntries(said.delivery.map(d => [d.to, d.reason ? `${d.state}:${d.reason}` : d.state]))
const summary = async (room: string) => (await ok<{ mode?: string; paused_at?: number | null }>(base(), `/v1/subspaces/${room}`))
// A member's read of the whole thread (it also takes that member's pending room dispatches, so the tests read as the owner Agent).
const thread = async (room: string, member: string) => (await ok<{ messages: { kind: string; text: string }[] }>(base(), `/v1/subspaces/${room}?agent_id=${member}&since_seq=0&limit=200`)).messages

beforeAll(async () => {
  server = await startServer({ env: { MASP_ROOM_UNATTENDED_TOKENS: String(BUDGET), MASP_COLD_WAKE_MAX_CONTEXT: "50000" } })
  ;[a, b, c, cold, e, f] = await agents(base(), ["i70-owner", "i70-spender", "i70-quiet", "i70-cold", "i70-e", "i70-f"]) as [string, string, string, string, string, string]
})
afterAll(async () => { await server.stop() })

// The owner's usage warnings for one Agent (what the dashboard and every host's desktop notice show).
const warnings = async (agent: string) => ((await (await fetch(`${base()}/v1/usage/warnings`, { headers: authHeaders(base()) })).json()) as { warnings: { agent_id: string; rule: string; detail: Record<string, number> }[] }).warnings.filter(w => w.agent_id === agent)

it("I70a: the 24-hour room token budget warns the user at the budget, holds an Agent's messages only at twice it, counts only its last 24 hours, and the held messages reach it at its next turn", async () => {
  const room = await open("I70 budget", [b])
  // Room tokens from before the window do not count: the budget is a rolling 24 hours.
  await reportUsage(base(), b, "opencode", [usageSample(Date.now() - DAY - 30 * 60_000, { kind: "room", cache_read: 150_000 })])
  const first = await say(room, a, "I70 budget first")
  expect(receipt(first)).toEqual({ "@i70-spender": "will_wake" })
  expect((await pending(b, room))[0]).toMatchObject({ continuous: true })
  expect((await pending(b, room))[0]!.wake).toBeUndefined()
  // Over the budget inside the window (owner, 2026-11-23): the user is warned once and the room goes on. The tokens are two hours
  // old, so the hourly pace (an eighth of the budget in any hour, owner 2026-11-24) does not hold the message.
  await reportUsage(base(), b, "opencode", [usageSample(Date.now() - 2 * 60 * 60_000, { kind: "room", cache_read: 150_000 })])
  expect(receipt(await say(room, a, "I70 budget warned"))).toEqual({ "@i70-spender": "will_wake" })
  expect((await warnings(b)).map(w => w.rule)).toEqual(["room_budget"])
  expect((await warnings(b))[0]!.detail).toMatchObject({ budget: BUDGET, hold_at: 2 * BUDGET })
  // At twice the budget: held, the receipt says `paused`, no pending message of that Agent may wake, and the user is warned again.
  await reportUsage(base(), b, "opencode", [usageSample(Date.now() + 1, { kind: "room", cache_read: 60_000 })])
  expect((await warnings(b)).map(w => w.rule).sort()).toEqual(["room_budget", "room_budget_held"])
  const second = await say(room, a, "I70 budget second")
  expect(receipt(second)).toEqual({ "@i70-spender": "held:paused" })
  const held = (await pending(b, room)).filter(d => d.text.startsWith("I70 budget"))
  expect(held.map(d => d.text).sort()).toEqual(["I70 budget first", "I70 budget second", "I70 budget warned"])
  expect(held.every(d => d.wake === false)).toBe(true)
  // The budget is that Agent's, not the room's: the room is not paused and the other member is still woken.
  expect((await summary(room)).paused_at).toBeNull()
  expect(receipt(await say(room, b, "I70 budget reply"))).toEqual({ "@i70-owner": "will_wake" })
  // Held, not lost: the Agent's own next turn (a read of the room) takes them, and nothing stays pending.
  const read = (await ok<{ messages: { text: string }[] }>(base(), `/v1/subspaces/${room}?agent_id=${b}&since_seq=0`)).messages.map(m => m.text)
  expect(read).toEqual(expect.arrayContaining(["I70 budget first", "I70 budget second", "I70 budget warned"]))
  expect(await pending(b, room)).toEqual([])
})

it("I70b: three quiet turns pause the room with one system line, nothing is woken while paused, and a user prompt resumes it", async () => {
  const room = await open("I70 pace", [c])
  expect(await summary(room)).toMatchObject({ mode: "continuous", paused_at: null })
  const turn = async (text: string) => {
    expect(receipt(await say(room, a, text))).toEqual({ "@i70-quiet": "will_wake" })
    const d = (await pending(c, room)).find(x => x.text === text)!
    await ok(base(), `/v1/dispatches/${d.dispatch_id}/delivered`, { agent_id: c, via: "opencode.synthetic" })   // a turn MASP started
  }
  await turn("quiet one"); await turn("quiet two")
  expect((await summary(room)).paused_at).toBeNull()
  await turn("quiet three")
  expect((await summary(room)).paused_at).toEqual(expect.any(Number))
  const paused = async () => (await thread(room, a)).filter(m => m.kind === "system" && m.text.startsWith("MASP paused this continuous room"))
  expect(await paused()).toHaveLength(1)

  // Paused: nobody is woken, either way, and the receipts say why.
  expect(receipt(await say(room, a, "while paused"))).toEqual({ "@i70-quiet": "held:paused" })
  expect(receipt(await say(room, c, "reply while paused"))).toEqual({ "@i70-owner": "held:paused" })
  expect((await pending(c, room)).every(d => d.wake === false)).toBe(true)
  expect((await pending(a, room)).every(d => d.wake === false)).toBe(true)
  // A further turn-starting delivery posts no second line.
  const extra = (await pending(c, room)).find(x => x.text === "while paused")!
  await ok(base(), `/v1/dispatches/${extra.dispatch_id}/delivered`, { agent_id: c, via: "claude-code.stop" })
  expect(await paused()).toHaveLength(1)

  // A member's user prompt (the activity report its adapter sends for a new user turn) resumes the room with one line.
  await ok(base(), `/v1/agents/${c}/activity`, { prompt: true })
  expect((await summary(room)).paused_at).toBeNull()
  expect((await thread(room, a)).filter(m => m.text === "MASP resumed this continuous room.")).toHaveLength(1)
  expect(receipt(await say(room, a, "after the prompt"))).toEqual({ "@i70-quiet": "will_wake" })
  expect((await pending(c, room)).find(x => x.text === "after the prompt")!.wake).toBeUndefined()
})

it("I70c: a cold Agent with a large context is not woken; in a room of three a message with no `to` wakes only the cheapest member, whose warm messages are collected until one is for it alone", async () => {
  await reportUsage(base(), cold, "opencode", [usageSample(Date.now() - 400_000, { cache_read: 300_000 })])   // older than its 300 s cache
  const chilly = await open("I70 cold", [cold])
  expect(receipt(await say(chilly, a, "I70 to the cold one"))).toEqual({ "@i70-cold": "held:cold" })
  expect((await pending(cold, chilly))[0]).toMatchObject({ wake: false, cache: "cold", continuous: true })

  // §13.8 rule 4: f is warm with a small context (its host's lifetime is known), e's cache is unknown, so f is the cheapest to wake
  // and the only one woken. Rule 3: f is warm, so the message is collected (it will wake, not yet), until a message for f alone.
  await reportUsage(base(), f, "opencode", [usageSample(Date.now() - 10_000, { cache_read: 20_000 })])
  const three = await open("I70 three", [e, f])
  expect(receipt(await say(three, a, "I70 to everyone"))).toEqual({ "@i70-e": "held:not_addressed", "@i70-f": "will_wake" })
  expect((await pending(e, three)).every(d => d.wake === false)).toBe(true)
  expect((await pending(f, three)).find(d => d.text === "I70 to everyone")!.wake).toBe(false)
  expect(receipt(await say(three, a, "I70 to f", [f]))).toEqual({ "@i70-f": "will_wake" })
  expect((await pending(f, three)).filter(d => d.text.startsWith("I70 to")).map(d => [d.text, d.wake]).sort()).toEqual([["I70 to everyone", undefined], ["I70 to f", undefined]])
  // Naming one member wakes that member, and only it receives the message; e has no known cache, so nothing is collected.
  expect(receipt(await say(three, a, "I70 to e", [e]))).toEqual({ "@i70-e": "will_wake" })
  expect((await pending(e, three)).find(d => d.text === "I70 to e")!.wake).toBeUndefined()
  expect((await pending(f, three)).find(d => d.text === "I70 to e")).toBeUndefined()

  // An attended room of three is unchanged: a message with no `to` may wake every member.
  const attended = await open("I70 attended", [e, f], "attended")
  expect(await summary(attended)).not.toHaveProperty("mode")
  expect(receipt(await say(attended, a, "I70 attended to everyone"))).toEqual({ "@i70-e": "will_wake", "@i70-f": "will_wake" })
})
