import { ROOM_BUDGET_WINDOW_MS, ROOM_COLLECT_CHARS, ROOM_COLLECT_GUARD_MS, ROOM_HOLD_FACTOR, ROOM_PACE_WINDOW_MS, ROOM_QUIET_TURNS, ROOM_SUBSTANCE_CHARS, USAGE_BUCKET_MS, type Delivery } from "@masp/shared"
type HeldReason = NonNullable<Delivery["reason"]>

// LLD 14 Part B (§13): the rules of a continuous room, pure. DispatchService asks `continuousWake` whether a room message may
// start or continue a turn for one member; SubspaceService moves a room's pace with `paceAfter`.

export interface RoomPace { quiet: number; paused_at: number | null }
export const FRESH_PACE: RoomPace = { quiet: 0, paused_at: null }

// §13.4 (owner, 2026-11-23): the first usage bucket an Agent's `room` tokens are counted from: the rolling 24 hours, or, once the
// owner Agent's user typed `approved` for the room at `approvedAt`, the bucket after the one that holds the approval, so the room
// gets another full allowance (up to twice the budget again). Usage is kept per 10-minute bucket; the tokens of the rest of the
// approval's bucket are not counted, which errs towards the user's decision.
// With `windowMs` ROOM_PACE_WINDOW_MS it is the first bucket of the hourly pace, which an approval also starts again.
export function budgetSince(now: number, approvedAt: number | null, windowMs = ROOM_BUDGET_WINDOW_MS): number {
  const window = Math.floor((now - windowMs) / USAGE_BUCKET_MS) * USAGE_BUCKET_MS
  return approvedAt === null ? window : Math.max(window, Math.floor(approvedAt / USAGE_BUCKET_MS) * USAGE_BUCKET_MS + USAGE_BUCKET_MS)
}
export const paceSince = (now: number, approvedAt: number | null): number => budgetSince(now, approvedAt, ROOM_PACE_WINDOW_MS)

// §13.2: a message is for a member when its `to` names that member; in a room of two, a message with no `to` is for the other
// member. In a larger room a message with no `to` wakes nobody: the members get it at their next turn.
export function addressedTo(to: readonly string[] | null, member: string, activeMembers: number): boolean {
  return to ? to.includes(member) : activeMembers === 2
}

// Whether a continuous room's message may wake this member now, and if not, why (the sender's receipt says it).
// `paced`: the member's continuous-room tokens of the last hour reached the hourly pace (ROOM_HOUR_SHARE).
export function continuousWake(f: { addressed: boolean; paused: boolean; budgetLeft: boolean; cold: boolean; paced?: boolean }): { wake: true } | { wake: false; reason: HeldReason } {
  if (f.paused || !f.budgetLeft) return { wake: false, reason: "paused" }
  if (!f.addressed) return { wake: false, reason: "not_addressed" }
  if (f.paced) return { wake: false, reason: "wake_limit" }
  if (f.cold) return { wake: false, reason: "cold" }
  return { wake: true }
}

// §13.4: a message over 200 characters is progress; so are a field change and a secret (the callers pass those as "progress").
export const isProgress = (text: string): boolean => text.length > ROOM_SUBSTANCE_CHARS

// The pace after one event. "turn": a turn MASP started or continued for a room message was delivered; three in a row without
// progress pause the room. "progress": something of substance happened; the count starts again and a pause ends. "prompt": a
// member's user prompted it; a pause ends. `paused`/`resumed` say when to post the room's one system line.
export function paceAfter(pace: RoomPace, event: "turn" | "progress" | "prompt", now: number, quietTurns = ROOM_QUIET_TURNS): { pace: RoomPace; paused?: true; resumed?: true } {
  if (event === "turn") {
    const quiet = pace.quiet + 1
    if (pace.paused_at === null && quiet >= quietTurns) return { pace: { quiet, paused_at: now }, paused: true }
    return { pace: { ...pace, quiet } }
  }
  return pace.paused_at !== null ? { pace: FRESH_PACE, resumed: true } : { pace: FRESH_PACE }
}

// §13.4 (owner, 2026-11-23): the user is warned when an Agent's continuous-room tokens of the last 24 hours reach its budget, and
// the room goes on; at ROOM_HOLD_FACTOR times the budget its room messages stop starting turns (DispatchService) and the user is
// warned again. Each warning at most once per window, and again after the owner Agent's user approved more (`approvedAt`, with
// `spent` counted from `budgetSince`). `about` names the room the warning is for (owner, 2026-11-23: a warning says which room):
// its id, purpose and owner handle (metadata). With a room id, "once" is per Agent and room (`warnedKey`).
export const warnedKey = (rule: string, room?: string): string => room ? `${rule}:${room}` : rule
export function roomBudgetWarning(spent: number, budget: number, warned: Readonly<Record<string, number>>, now: number, approvedAt: number | null = null, about: Readonly<Record<string, string>> = {}): { rule: "room_budget" | "room_budget_held"; detail: Record<string, number | string> } | undefined {
  const due = (rule: string) => { const at = warned[warnedKey(rule, about.subspace_id)] ?? -Infinity; return at <= now - ROOM_BUDGET_WINDOW_MS || (approvedAt !== null && at < approvedAt) }
  const detail = { tokens: spent, budget, hold_at: budget * ROOM_HOLD_FACTOR, ...about }
  if (spent >= budget * ROOM_HOLD_FACTOR) return due("room_budget_held") ? { rule: "room_budget_held", detail } : undefined
  if (spent >= budget && due("room_budget")) return { rule: "room_budget", detail }
  return undefined
}

// §13.8 rule 3: whether a warm member's collected continuous-room messages wake it now, carrying all of them: at its last warm
// moment (`warmUntil` less ROOM_COLLECT_GUARD_MS, as in LLD 13), on a message addressed to it alone (`urgent`), or once
// ROOM_COLLECT_CHARS are waiting. A keep-alive moves `warmUntil` on, so no message waits longer than one cache lifetime from
// when it arrived. Collecting applies only when the host's own record states the lifetime (the caller checks `ttl_stated`).
export function collectDue(f: { now: number; warmUntil: number; oldestAt: number; ttlS: number; chars: number; urgent: boolean }): boolean {
  if (f.urgent || f.chars >= ROOM_COLLECT_CHARS) return true
  return f.now >= Math.min(f.warmUntil, f.oldestAt + f.ttlS * 1000 - ROOM_COLLECT_GUARD_MS) - ROOM_COLLECT_GUARD_MS
}

// §13.8 rule 4: in a room of three or more, a message with no `to` wakes exactly one member, the cheapest to wake. The candidates
// are those that may wake (the caller leaves out a cold, large member, one its host cannot wake, a paused or held one). In order:
// a member already in a waited read (no new turn), a warm member by context size, smallest first, a member whose cache is
// unknown, a cold small one. Ties go to the member who spoke in the room most recently (`lastSeq`), then by id.
export interface WakeCandidate { id: string; waiting: boolean; warm: boolean; context: number | null; lastSeq: number }
export function cheapestMember(candidates: readonly WakeCandidate[]): string | undefined {
  const tier = (c: WakeCandidate) => c.waiting ? 0 : c.context === null ? 2 : c.warm ? 1 : 3
  return [...candidates].sort((a, b) => tier(a) - tier(b) || (tier(a) === 1 || tier(a) === 3 ? a.context! - b.context! : 0) || b.lastSeq - a.lastSeq || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0]?.id
}
