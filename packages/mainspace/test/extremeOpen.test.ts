import { expect, it } from "vitest"
import { EXTREME_FLOOR_TOKENS, extremeOpen, type ExtremeFacts } from "../src/services/port.js"

// LLD 16 §7.6 (owner, 2026-12-18): the one bound on an extreme ask is what MASP itself spends. Pure.
const quiet: ExtremeFacts = { pct: 25, own: 0, all: 0, ownHours: [0, 0, 0] }

it("is open on a quiet machine and while MASP's own share is under the bound", () => {
  expect(extremeOpen(quiet)).toBe(true)
  expect(extremeOpen({ ...quiet, own: 2_400_000, all: 10_000_000 })).toBe(true)
  // A few keep-alives on a machine that has done little are not a quarter of anything worth stopping for.
  expect(extremeOpen({ ...quiet, own: EXTREME_FLOOR_TOKENS - 1, all: EXTREME_FLOOR_TOKENS })).toBe(true)
})

it("closes when MASP's own tokens reach the share of all tokens, and with 0 it is off", () => {
  expect(extremeOpen({ ...quiet, own: 2_500_000, all: 10_000_000 })).toBe(false)
  expect(extremeOpen({ ...quiet, pct: 10, own: 1_000_000, all: 10_000_000 })).toBe(false)
  expect(extremeOpen({ ...quiet, pct: 0 })).toBe(false)
})

it("closes when MASP's own tokens double in each of the last two hours", () => {
  expect(extremeOpen({ ...quiet, ownHours: [400_000, 200_000, 100_000] })).toBe(false)
  expect(extremeOpen({ ...quiet, ownHours: [400_000, 200_000, 150_000] })).toBe(true)
  expect(extremeOpen({ ...quiet, ownHours: [EXTREME_FLOOR_TOKENS - 1, 40_000, 20_000] })).toBe(true)
  // A steady rate, however high, is not growth.
  expect(extremeOpen({ ...quiet, ownHours: [4_000_000, 4_000_000, 4_000_000] })).toBe(true)
  // Nothing in the hour before last is no rate to double from.
  expect(extremeOpen({ ...quiet, ownHours: [400_000, 200_000, 0] })).toBe(true)
})
