import { expect, it } from "vitest"
import { ROOM_COLLECT_CHARS, ROOM_COLLECT_GUARD_MS } from "@masp/shared"
import { collectDue } from "../src/services/rooms.js"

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
