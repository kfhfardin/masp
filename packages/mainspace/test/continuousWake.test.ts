import { expect, it } from "vitest"
import { ROOM_COLLECT_CHARS, ROOM_COLLECT_GUARD_MS, ROOM_HOLD_FACTOR, ROOM_HOUR_SHARE, ROOM_UNATTENDED_TOKENS, USAGE_BUCKET_MS } from "@masp/shared"
import { addressedTo, budgetSince, cheapestMember, collectDue, continuousWake, FRESH_PACE, paceAfter, paceSince, roomBudgetWarning } from "../src/services/rooms.js"
import { fixture } from "./subspace-fixture.js"

// LLD 14 Part B (§13.2, §13.4): the rules of a continuous room, then the same rules through the services.
it("wakes only an addressed member, never while paused or over budget, and never a cold large one", () => {
  expect(addressedTo(["agt_b"], "agt_b", 5)).toBe(true)
  expect(addressedTo(["agt_c"], "agt_b", 5)).toBe(false)
  expect(addressedTo(null, "agt_b", 2)).toBe(true)                    // a room of two: the other member
  expect(addressedTo(null, "agt_b", 3)).toBe(false)                   // a larger room: nobody
  const ok = { addressed: true, paused: false, budgetLeft: true, cold: false }
  expect(continuousWake(ok)).toEqual({ wake: true })
  expect(continuousWake({ ...ok, paused: true })).toEqual({ wake: false, reason: "paused" })
  expect(continuousWake({ ...ok, budgetLeft: false })).toEqual({ wake: false, reason: "paused" })
  expect(continuousWake({ ...ok, addressed: false })).toEqual({ wake: false, reason: "not_addressed" })
  expect(continuousWake({ ...ok, cold: true })).toEqual({ wake: false, reason: "cold" })
  // Three turns without progress pause; progress or a user prompt resumes and starts the count again.
  let pace = FRESH_PACE
  for (let i = 1; i <= 2; i++) { const step = paceAfter(pace, "turn", 100 + i); expect(step.paused).toBeUndefined(); pace = step.pace }
  const third = paceAfter(pace, "turn", 103)
  expect(third).toEqual({ pace: { quiet: 3, paused_at: 103 }, paused: true })
  expect(paceAfter(third.pace, "turn", 104).paused).toBeUndefined()   // the pause line is posted once
  expect(paceAfter(third.pace, "progress", 105)).toEqual({ pace: FRESH_PACE, resumed: true })
  expect(paceAfter(third.pace, "prompt", 105)).toEqual({ pace: FRESH_PACE, resumed: true })
  expect(paceAfter({ quiet: 2, paused_at: null }, "progress", 105)).toEqual({ pace: FRESH_PACE })
})

it("a continuous room: owner-only mode, no fixed room limit, the pause and its line, a prompt resumes, the budget holds", () => {
  const f = fixture()
  try {
    const room = f.open()                                              // a and b are members; c is not
    expect(() => f.rooms.fieldSet(room, "mode", { agent_id: f.b, type: "text", value: "continuous" })).toThrow("NOT_OWNER")
    expect(() => f.rooms.fieldSet(room, "mode", { agent_id: f.a, type: "text", value: "busy" })).toThrow("VALIDATION")
    f.rooms.fieldSet(room, "mode", { agent_id: f.a, type: "text", value: "continuous" })
    expect(f.rooms.list(f.a, "mine", "all").find(s => s.subspace_id === room)).toMatchObject({ mode: "continuous", paused_at: null })
    // More than the attended room limit (6 in 10 minutes) may wake: a room of two, every message is for the other member.
    for (let i = 1; i <= 8; i++) f.rooms.say(room, { agent_id: f.a, text: "short " + i })
    const says = () => f.dispatch.pending({ agent_id: f.b }).filter(d => d.kind === "message" && d.text.startsWith("short"))
    expect(says().every(d => d.wake !== false)).toBe(true)
    expect(f.dispatch.pending({ agent_id: f.b }).filter(d => d.kind === "system").every(d => d.wake === false)).toBe(true)
    // Three deliveries that start turns, with no progress between them, pause the room once.
    for (const d of says().slice(0, 3)) f.dispatch.markDelivered(d.dispatch_id, f.b, "claude-code.stop")
    expect(f.rooms.list(f.a, "mine", "all").find(s => s.subspace_id === room)!.paused_at).not.toBeNull()
    const lines = () => f.rooms.read(room, f.a, 0, 200).messages.filter(m => m.kind === "system" && m.text.startsWith("MASP paused"))
    expect(lines()).toHaveLength(1)
    expect(says().every(d => d.wake === false)).toBe(true)
    const held = f.rooms.say(room, { agent_id: f.a, text: "while paused" })
    expect(f.dispatch.deliveryFor(room, held.message_id, [f.b], 600_000)).toEqual([{ to: expect.any(String), state: "held", reason: "paused" }])
    // A read the member makes itself is not a turn MASP started; a user prompt resumes the room.
    f.rooms.userPrompt(f.b)
    expect(f.rooms.list(f.a, "mine", "all").find(s => s.subspace_id === room)!.paused_at).toBeNull()
    expect(f.rooms.read(room, f.a, 0, 200).messages.some(m => m.text === "MASP resumed this continuous room.")).toBe(true)
    // Progress (a message over 200 characters) starts the count again, so two more quiet turns do not pause.
    for (const d of says().slice(3, 5)) f.dispatch.markDelivered(d.dispatch_id, f.b, "opencode.synthetic")
    f.rooms.say(room, { agent_id: f.b, text: "x".repeat(201) })
    for (const d of says().slice(5, 7)) f.dispatch.markDelivered(d.dispatch_id, f.b, "codex.stop")
    expect(f.rooms.list(f.a, "mine", "all").find(s => s.subspace_id === room)!.paused_at).toBeNull()
    // The budget: tokens of `room` requests in the last 24 hours, per Agent. At the budget the room goes on (the user is warned,
    // UsageService); only at twice it are this Agent's room messages held.
    const bucket = Math.floor(1_800_000_000_000 / USAGE_BUCKET_MS) * USAGE_BUCKET_MS   // at the fixture clock
    f.repo.addUsageCondition({ agent_id: f.b, bucket, condition: "room", requests: 1, tokens: ROOM_UNATTENDED_TOKENS })
    const atBudget = f.rooms.say(room, { agent_id: f.a, text: "at budget" })
    expect(f.dispatch.deliveryFor(room, atBudget.message_id, [f.b], 600_000)[0]!.reason).not.toBe("paused")
    f.repo.addUsageCondition({ agent_id: f.b, bucket, condition: "room", requests: 1, tokens: ROOM_UNATTENDED_TOKENS * (ROOM_HOLD_FACTOR - 1) })
    const spent = f.rooms.say(room, { agent_id: f.a, text: "over budget" })
    expect(f.dispatch.deliveryFor(room, spent.message_id, [f.b], 600_000)[0]).toMatchObject({ state: "held", reason: "paused" })
    // An attended room is unchanged; the mode can be switched back.
    f.rooms.fieldSet(room, "mode", { agent_id: f.a, type: "text", value: "attended" })
    expect(f.rooms.list(f.a, "mine", "all").find(s => s.subspace_id === room)).not.toHaveProperty("mode")
  } finally { f.repo.close() }
})

// LLD 14 §13.4 (owner, 2026-11-23): warn at the budget and go on; hold only at twice it, and warn again. Once per 24 hours each.
it("warns at the budget, warns that turns are held at twice it, each once per window", () => {
  const day = 24 * 60 * 60_000
  expect(roomBudgetWarning(99, 100, {}, day)).toBeUndefined()
  expect(roomBudgetWarning(100, 100, {}, day)).toEqual({ rule: "room_budget", detail: { tokens: 100, budget: 100, hold_at: 200 } })
  expect(roomBudgetWarning(150, 100, { room_budget: day }, day + 1)).toBeUndefined()
  expect(roomBudgetWarning(200, 100, { room_budget: day }, day + 1)).toMatchObject({ rule: "room_budget_held" })
  expect(roomBudgetWarning(300, 100, { room_budget: day, room_budget_held: day + 1 }, day + 2)).toBeUndefined()
  expect(roomBudgetWarning(120, 100, { room_budget: day }, 2 * day)).toMatchObject({ rule: "room_budget" })
})

// §13.4 (owner, 2026-11-23): after the owner Agent's user typed `approved`, tokens count from the bucket after the approval, and both
// warnings may come again.
it("counts from the approval and warns again after it", () => {
  const day = 24 * 60 * 60_000, now = 100 * day + 7 * 60_000
  const window = Math.floor((now - day) / USAGE_BUCKET_MS) * USAGE_BUCKET_MS
  expect(budgetSince(now, null)).toBe(window)
  expect(budgetSince(now, now - 2 * day)).toBe(window)                                  // an approval older than the window
  expect(budgetSince(now, now - 1000)).toBe(Math.floor((now - 1000) / USAGE_BUCKET_MS) * USAGE_BUCKET_MS + USAGE_BUCKET_MS)
  const warned = { room_budget: now - 60_000, room_budget_held: now - 30_000 }
  expect(roomBudgetWarning(250, 100, warned, now)).toBeUndefined()
  expect(roomBudgetWarning(250, 100, warned, now, now - 10_000, { owner_handle: "@o", purpose: "Review" })).toEqual({ rule: "room_budget_held", detail: { tokens: 250, budget: 100, hold_at: 200, owner_handle: "@o", purpose: "Review" } })
  expect(roomBudgetWarning(120, 100, warned, now, now - 10_000)).toMatchObject({ rule: "room_budget" })
  expect(roomBudgetWarning(120, 100, warned, now, now - 90_000)).toBeUndefined()     // warned after that approval
})

// Owner (2026-11-23): a warning says which room it is for, and "once" is per Agent and room.
it("raises the budget warning once per room, naming it", () => {
  const day = 24 * 60 * 60_000
  const x = { subspace_id: "sub_x", purpose: "Room X", owner_handle: "@owner" }, y = { ...x, subspace_id: "sub_y", purpose: "Room Y" }
  expect(roomBudgetWarning(100, 100, {}, day, null, x)).toEqual({ rule: "room_budget", detail: { tokens: 100, budget: 100, hold_at: 200, ...x } })
  expect(roomBudgetWarning(100, 100, { "room_budget:sub_x": day }, day + 1, null, x)).toBeUndefined()
  expect(roomBudgetWarning(100, 100, { "room_budget:sub_x": day }, day + 1, null, y)).toMatchObject({ rule: "room_budget", detail: { purpose: "Room Y" } })
})

// Owner (2026-11-24): the hourly pace. A member whose continuous-room tokens of the last hour reach an eighth of the daily budget
// is not woken until the hour has passed (`wake_limit`); an approval starts the hour again. The budget's hold still comes first.
it("paces a member per hour: held as wake_limit at the hourly share, free again after the hour or an approval", () => {
  const hour = 60 * 60_000, now = 1_000 * hour + 7 * 60_000
  expect(paceSince(now, null)).toBe(Math.floor((now - hour) / USAGE_BUCKET_MS) * USAGE_BUCKET_MS)
  expect(paceSince(now, now - 1000)).toBe(Math.floor((now - 1000) / USAGE_BUCKET_MS) * USAGE_BUCKET_MS + USAGE_BUCKET_MS)
  const ok = { addressed: true, paused: false, budgetLeft: true, cold: false }
  expect(continuousWake({ ...ok, paced: true })).toEqual({ wake: false, reason: "wake_limit" })
  expect(continuousWake({ ...ok, paced: true, budgetLeft: false })).toEqual({ wake: false, reason: "paused" })
  const f = fixture()
  try {
    const room = f.open()
    f.rooms.fieldSet(room, "mode", { agent_id: f.a, type: "text", value: "continuous" })
    const bucket = Math.floor(1_800_000_000_000 / USAGE_BUCKET_MS) * USAGE_BUCKET_MS   // at the fixture clock
    const reason = (text: string) => f.dispatch.deliveryFor(room, f.rooms.say(room, { agent_id: f.a, text }).message_id, [f.b], 600_000)[0]!.reason
    // Tokens older than the hour count for the day only.
    f.repo.addUsageCondition({ agent_id: f.b, bucket: bucket - 2 * hour, condition: "room", requests: 1, tokens: ROOM_UNATTENDED_TOKENS })
    expect(reason("old tokens")).not.toBe("wake_limit")
    f.repo.addUsageCondition({ agent_id: f.b, bucket, condition: "room", requests: 1, tokens: ROOM_UNATTENDED_TOKENS / ROOM_HOUR_SHARE - 1 })
    expect(reason("just under")).not.toBe("wake_limit")
    f.repo.addUsageCondition({ agent_id: f.b, bucket, condition: "room", requests: 1, tokens: 1 })
    expect(reason("at the pace")).toBe("wake_limit")
  } finally { f.repo.close() }
})

// LLD 14 §13.8 rule 4: a message with no `to` in a room of three or more wakes exactly one member, the cheapest to wake.
it("prefers a waiting member, then warm ones by context, then unknown, then cold small; ties to the latest speaker", () => {
  const c = (id: string, o: Partial<{ waiting: boolean; warm: boolean; context: number | null; lastSeq: number }> = {}) => ({ id, waiting: false, warm: true, context: 100_000, lastSeq: 0, ...o })
  expect(cheapestMember([])).toBeUndefined()
  expect(cheapestMember([c("a", { context: 20_000 }), c("b", { waiting: true, context: 900_000 })])).toBe("b")
  expect(cheapestMember([c("a", { context: 400_000 }), c("b", { context: 40_000 })])).toBe("b")
  expect(cheapestMember([c("a", { warm: false, context: 10_000 }), c("b", { context: null }), c("d", { context: 700_000 })])).toBe("d")
  expect(cheapestMember([c("a", { warm: false, context: 10_000 }), c("b", { context: null })])).toBe("b")
  expect(cheapestMember([c("a", { lastSeq: 3 }), c("b", { lastSeq: 9 })])).toBe("b")
  expect(cheapestMember([c("b"), c("a")])).toBe("a")
})

// LLD 14 §13.8 rule 3: a warm member's messages are collected and wake it once, at whichever comes first.
it("wakes at the last warm moment, on a message to the member alone, or at 20,000 characters, never later than one lifetime", () => {
  const now = 1_800_000_000_000, ttlS = 3600
  const base = { now, warmUntil: now + 10 * 60_000, oldestAt: now - 60_000, ttlS, chars: 500, urgent: false }
  expect(collectDue(base)).toBe(false)                                                             // collected
  expect(collectDue({ ...base, warmUntil: now + ROOM_COLLECT_GUARD_MS })).toBe(true)               // warm_until less 30 s
  expect(collectDue({ ...base, warmUntil: now + ROOM_COLLECT_GUARD_MS + 1 })).toBe(false)
  expect(collectDue({ ...base, urgent: true })).toBe(true)
  expect(collectDue({ ...base, chars: ROOM_COLLECT_CHARS })).toBe(true)
  // A keep-alive moved warm_until on: the oldest message still waits at most one lifetime.
  expect(collectDue({ ...base, warmUntil: now + ttlS * 1000, oldestAt: now - ttlS * 1000 + 2 * ROOM_COLLECT_GUARD_MS })).toBe(true)
})

// LLD 14 §13.4 (owner, 2026-11-23): `approved`, typed by the user in the thread of the Agent that owns a continuous room, lets that
// room continue when a member is held at twice the budget: another full allowance, the held messages may wake, one ledger event.
it("continues only the owner's held continuous rooms, with a new allowance, and records it", () => {
  const f = fixture()
  try {
    const room = f.open()
    f.rooms.fieldSet(room, "mode", { agent_id: f.a, type: "text", value: "continuous" })
    const attended = f.open()
    // Nothing held: nothing continues and nothing is written.
    expect(f.rooms.continueHeld(f.a)).toEqual({ continued: [] })
    const bucket = Math.floor(1_800_000_000_000 / USAGE_BUCKET_MS) * USAGE_BUCKET_MS
    f.repo.addUsageCondition({ agent_id: f.b, bucket, condition: "room", requests: 1, tokens: ROOM_UNATTENDED_TOKENS * ROOM_HOLD_FACTOR })
    const held = f.rooms.say(room, { agent_id: f.a, text: "held" })
    const pending = () => f.dispatch.pending({ agent_id: f.b }).find(d => d.ref === held.message_id)!
    expect(pending().wake).toBe(false)
    // A member's `approved`, not the owner's, continues nothing.
    expect(f.rooms.continueHeld(f.b)).toEqual({ continued: [] })
    expect(f.rooms.continueHeld(f.c)).toEqual({ continued: [] })
    const events = () => f.events().filter(e => e.type === "subspace.budget_approved")
    expect(events()).toEqual([])
    // The owner's: the continuous room continues (the attended one is not a continuous room), and the held message may wake.
    expect(f.rooms.continueHeld(f.a)).toEqual({ continued: [{ subspace_id: room, purpose: "Review" }] })
    expect(events()).toEqual([expect.objectContaining({ actor: f.a, subject_id: room, payload: { held: [f.b] } })])
    expect(JSON.stringify(events())).not.toContain(attended)
    expect(pending().wake).toBeUndefined()
    expect(f.repo.getRoomPace(room)!.budget_approved_at).toBe(1_800_000_000_000)
    // Approving again while nothing is held changes nothing; a later pace write keeps the approval.
    expect(f.rooms.continueHeld(f.a)).toEqual({ continued: [] })
    f.repo.putRoomPace(room, { quiet: 1, paused_at: null })
    expect(f.repo.getRoomPace(room)!.budget_approved_at).toBe(1_800_000_000_000)
    // The new allowance is twice the budget again, counted from the next bucket.
    f.tick(USAGE_BUCKET_MS)
    f.repo.addUsageCondition({ agent_id: f.b, bucket: bucket + USAGE_BUCKET_MS, condition: "room", requests: 1, tokens: ROOM_UNATTENDED_TOKENS * ROOM_HOLD_FACTOR - 1 })
    expect(f.dispatch.budgetHeld(room, f.b)).toBe(false)
    f.repo.addUsageCondition({ agent_id: f.b, bucket: bucket + USAGE_BUCKET_MS, condition: "room", requests: 1, tokens: 1 })
    expect(f.dispatch.budgetHeld(room, f.b)).toBe(true)
    expect(f.dispatch.roomBudgetOf(f.b)).toEqual([{ subspace_id: room, purpose: "Review", owner_handle: "@owner-agent", approvedAt: 1_800_000_000_000 }])
  } finally { f.repo.close() }
})
