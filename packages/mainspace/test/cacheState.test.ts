import { expect, it } from "vitest"
import { cacheState } from "../src/services/optimize.js"

// LLD 12 §9.1: warm until the newest request plus its lifetime, less 30 seconds.
it("is warm within the stated or default lifetime, cold after, and unknown with no usage", () => {
  const at = 1_800_000_000_000
  expect(cacheState({ last_at: at, last_context: 120_000, cache_ttl_s: 3600 }, at + 3_000_000, 300)).toEqual({ warm: true, warm_until: at + 3_570_000, ttl_s: 3600, cold_cost: 120_000 })
  expect(cacheState({ last_at: at, last_context: 120_000, cache_ttl_s: null }, at + 280_000, 300).warm).toBe(false)
  expect(cacheState({ last_at: at, last_context: 120_000, cache_ttl_s: null }, at + 200_000, 300)).toMatchObject({ warm: true, ttl_s: 300 })
  expect(cacheState(undefined, at, 300)).toEqual({ warm: false, warm_until: null, ttl_s: 300, cold_cost: null })
})
