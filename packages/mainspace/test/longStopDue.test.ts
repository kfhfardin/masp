import { expect, it } from "vitest"
import { longStopDue, type LongStopInput, type RecentSample } from "../src/services/optimize.js"

const T = 1_000_000_000
const own = (kind: RecentSample["kind"] = "turn", at = T): RecentSample => ({ at, input: 0, cache_write: 0, cache_read: 300_000, output: 10, kind })
const input = (over: Partial<LongStopInput> = {}): LongStopInput => ({
  now: T + 600_000, last_at: T, last_own: own(), seen_at: T + 5_000, masp_at: null, context: 300_000, floor: 250_000,
  ttl_s: 300, long_ttl_s: 1800, window_s: 600, subagent: false, done_for: null, ...over,
})

it("is due once the warm window has passed after the Agent's own large turn, on a short cache, once per idle period", () => {
  expect(longStopDue(input())).toBe(true)
  expect(longStopDue(input({ now: T + 599_000 }))).toBe(false)
  expect(longStopDue(input({ done_for: T }))).toBe(false)
  expect(longStopDue(input({ done_for: T - 1 }))).toBe(true)
})

it("is not due when something else already handles the stop, or nothing needs it", () => {
  // A keep-alive after the turn does not hide the stop; it only waits two more minutes, in case a close-out is running.
  expect(longStopDue(input({ masp_at: T + 270_000, last_at: T + 270_000, seen_at: T + 270_000 }))).toBe(false)
  expect(longStopDue(input({ masp_at: T + 270_000, last_at: T + 270_000, seen_at: T + 270_000, now: T + 721_000 }))).toBe(true)
  expect(longStopDue(input({ last_own: own("compaction") }))).toBe(false)         // already compacted
  expect(longStopDue(input({ ttl_s: 3600 }))).toBe(false)                         // a long cache gets cache_expiring instead
  expect(longStopDue(input({ context: 200_000 }))).toBe(false)                    // under the compaction floor
  expect(longStopDue(input({ subagent: true }))).toBe(false)
  expect(longStopDue(input({ seen_at: T + 300_000 }))).toBe(false)                // active after its last recorded request: a turn is running
  expect(longStopDue(input({ now: T + 600_000 + 30 * 60_000 }))).toBe(false)      // a worker that comes far too late stays quiet
})
