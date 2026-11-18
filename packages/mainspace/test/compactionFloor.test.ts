import { expect, it } from "vitest"
import { compactionFloor } from "../src/services/optimize.js"

// LLD 12 §8.1: never below half the window (owner decision); above it the cost-optimal T* governs when higher.
const weights = { read: 0.1, write: 2, output: 5 }

it("is half the window on a large window, T* on a small one, and the regrowth raise moves T*", () => {
  const big = compactionFloor({ window: 967_000, share: 0.5, c0: 80_000, growth: 2_500, summary: 5_000, weights, raise: 0 })
  expect(big.floor).toBe(483_500)
  expect(big.t_star).toBeGreaterThan(150_000)
  expect(big.t_star).toBeLessThan(220_000)
  const small = compactionFloor({ window: 200_000, share: 0.5, c0: 80_000, growth: 2_500, summary: 5_000, weights, raise: 0 })
  expect(small.floor).toBe(small.t_star)
  expect(small.floor).toBeGreaterThan(100_000)
  const raised = compactionFloor({ window: 200_000, share: 0.5, c0: 80_000, growth: 2_500, summary: 5_000, weights, raise: 20_000 })
  expect(raised.floor).toBe(small.floor + 20_000)
  // Without weights or a measured growth, the floor is half the window alone.
  expect(compactionFloor({ window: 200_000, share: 0.5, c0: 80_000, growth: null, summary: 5_000, weights, raise: 0 })).toEqual({ floor: 100_000, t_star: null })
  expect(compactionFloor({ window: 200_000, share: 0.5, c0: 80_000, growth: 2_500, summary: 5_000, weights: null, raise: 0 })).toEqual({ floor: 100_000, t_star: null })
})
