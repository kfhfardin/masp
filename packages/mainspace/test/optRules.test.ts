import { describe, expect, it } from "vitest"
import { DEFAULT_OPT_LIMITS } from "../src/config.js"
import { NEW_OPT_STATE, conditionsAt, optRules, type RecentSample } from "../src/services/optimize.js"

// LLD 12 §6: each rule judges one Agent's own recent requests, in tokens.
const now = 1_800_000_000_000
const ctx = { limits: DEFAULT_OPT_LIMITS, floor: 100_000, ttlS: 300, usualOutput: null as number | null }
const s = (at: number, over: Partial<RecentSample> = {}): RecentSample => ({ at, input: 10, cache_write: 200, cache_read: 150_000, output: 300, reasoning: 100, kind: "turn", model: "m1", ...over })
const steps = (n: number, over: (i: number) => Partial<RecentSample> = () => ({})) => Array.from({ length: n }, (_, i) => s(now - (n - i) * 5_000, over(i)))
const rules = (list: RecentSample[], c = ctx, warned: Record<string, number> = {}, opt = NEW_OPT_STATE) => optRules(list, 0, c, now, warned, opt).map(r => r.rule).sort()

describe("optRules", () => {
  it("small_steps: twenty quick requests re-reading a large context to add little; not across a compaction", () => {
    expect(rules(steps(20))).toContain("small_steps")
    const split = steps(20); split[10] = { ...split[10]!, kind: "compaction" }
    expect(rules(split)).not.toContain("small_steps")
    expect(rules(steps(20, () => ({ cache_read: 50_000 })))).not.toContain("small_steps")          // under the floor
    expect(rules(steps(20, () => ({ cache_write: 5_000 })))).not.toContain("small_steps")          // ratio 30: healthy
  })

  it("large_context: once per level from the floor, never below it", () => {
    expect(optRules([s(now - 1000, { cache_read: 90_000 })], 0, ctx, now, {}, NEW_OPT_STATE)).toEqual([])
    const fired = optRules([s(now - 1000, { cache_read: 230_000 })], 0, ctx, now, {}, NEW_OPT_STATE).find(r => r.rule === "large_context")
    expect(fired?.detail).toMatchObject({ level: 200_000, floor: 100_000 })
    expect(rules([s(now - 1000, { cache_read: 250_000 })], ctx, {}, { ...NEW_OPT_STATE, level: 200_000 })).not.toContain("large_context")
    // A floor that has moved up under a growing context announces nothing new: the next level is a full step above the last.
    const moved = { ...ctx, floor: 637_712 }, announced = { ...NEW_OPT_STATE, level: 636_922 }
    expect(rules([s(now - 1000, { cache_read: 654_000 })], moved, {}, announced)).not.toContain("large_context")
    expect(optRules([s(now - 1000, { cache_read: 740_000 })], 0, moved, now, {}, announced).find(r => r.rule === "large_context")?.detail).toMatchObject({ level: 736_922 })
  })

  it("output_heavy: what the model wrote beyond its reasoning, against its own usual; never on reasoning alone", () => {
    const usual = { ...ctx, usualOutput: 1_000 }
    expect(rules(steps(12, () => ({ output: 6_000, reasoning: 500, cache_read: 1_000 })), usual)).toContain("output_heavy")
    expect(rules(steps(12, () => ({ output: 6_000, reasoning: 5_500, cache_read: 1_000 })), usual)).not.toContain("output_heavy")
    expect(rules(steps(12, () => ({ output: 6_000, reasoning: 0, cache_read: 1_000 })), ctx)).not.toContain("output_heavy")   // no baseline yet
  })

  it("model_switch and cold_resume are told apart, and a short gap on the same model is neither", () => {
    const prev = s(now - 400_000, { cache_read: 200_000 })
    const switched = s(now - 1000, { model: "m2", cache_read: 0, cache_write: 200_000 })
    expect(conditionsAt([prev, switched], 1, ctx).map(h => h.condition)).toContain("model_switch")
    expect(conditionsAt([prev, switched], 1, ctx).map(h => h.condition)).not.toContain("cold_resume")
    const cold = s(now - 1000, { cache_read: 0, cache_write: 200_000 })
    expect(conditionsAt([prev, cold], 1, ctx).find(h => h.condition === "cold_resume")?.tokens).toBe(200_010)
    expect(conditionsAt([s(now - 60_000, { cache_read: 200_000 }), cold], 1, ctx).map(h => h.condition)).not.toContain("cold_resume")
  })

  it("partial_cache names the model; the repeat limit holds a rule for 30 minutes", () => {
    const leaking = steps(10, () => ({ input: 9_000, cache_read: 30_000, model: "leaky" }))
    expect(optRules(leaking, 0, ctx, now, {}, NEW_OPT_STATE).find(r => r.rule === "partial_cache")?.detail.model).toBe("leaky")
    expect(rules(leaking, ctx, { partial_cache: now - 60_000 })).not.toContain("partial_cache")
    expect(rules(steps(20), ctx, {}, NEW_OPT_STATE).filter(r => r === "small_steps")).toHaveLength(1)
  })
})
