import { expect, it } from "vitest"
import { holdsFor } from "../src/services/dispatch.js"

// LLD 12 §9.2: a room message does not wake a cold recipient whose next request would rewrite a large context.
it("holds only a cold recipient over the context limit", () => {
  expect(holdsFor({ warm: false, warm_until: 1, ttl_s: 300, cold_cost: 400_000 }, 50_000)).toBe(true)
  expect(holdsFor({ warm: true, warm_until: 1, ttl_s: 300, cold_cost: 400_000 }, 50_000)).toBe(false)
  expect(holdsFor({ warm: false, warm_until: 1, ttl_s: 300, cold_cost: 30_000 }, 50_000)).toBe(false)
  expect(holdsFor({ warm: false, warm_until: null, ttl_s: 300, cold_cost: null }, 50_000)).toBe(false)   // no usage: fixed rules apply
  expect(holdsFor(undefined, 50_000)).toBe(false)
})
