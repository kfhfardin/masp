import { expect, it } from "vitest"
import { NEW_OPT_STATE, noticeText, planOptNotice } from "../src/services/optimize.js"

// LLD 12 §7.2: one per rule and three per context, 30 minutes apart, never a subagent, none in group 0, the fixed wording.
const now = 1_800_000_000_000
const ok = { subagent: false, channels: true, enabled: true, now }

it("limits notices per rule, per context and in time, and keeps them from subagents and group 0", () => {
  expect(planOptNotice(NEW_OPT_STATE, "small_steps", ok)).toBe(true)
  expect(planOptNotice(NEW_OPT_STATE, "cache_miss", ok)).toBe(false)                          // owner only
  expect(planOptNotice(NEW_OPT_STATE, "small_steps", { ...ok, subagent: true })).toBe(false)
  expect(planOptNotice(NEW_OPT_STATE, "small_steps", { ...ok, channels: false })).toBe(false)
  expect(planOptNotice(NEW_OPT_STATE, "small_steps", { ...ok, enabled: false })).toBe(false)
  const one = { ...NEW_OPT_STATE, notices: { count: 1, at: now - 60_000, rules: ["small_steps"] } }
  expect(planOptNotice(one, "output_heavy", ok)).toBe(false)                                  // 30 minutes apart
  expect(planOptNotice({ ...one, notices: { ...one.notices, at: now - 31 * 60_000 } }, "small_steps", ok)).toBe(false)   // once per rule
  expect(planOptNotice({ ...one, notices: { count: 3, at: 0, rules: [] } }, "output_heavy", ok)).toBe(false)              // three per context
  expect(planOptNotice({ ...NEW_OPT_STATE, compactions: 1, since: 12 }, "large_context", ok)).toBe(false)               // just compacted
  expect(planOptNotice({ ...NEW_OPT_STATE, compactions: 1, since: 40 }, "large_context", ok)).toBe(true)
})

it("words each notice with the Agent's own rounded numbers, says reasoning is not limited, and stays short", () => {
  const texts = [
    noticeText("large_context", { context: 203_456, floor: 100_000 }),
    noticeText("small_steps", { requests: 20, context: 180_000, ratio: 140 }),
    noticeText("fan_out", { subagents: 6, input: 54_000_000 }),
    noticeText("output_heavy", { output_per_request: 7_200, usual: 1_500 }),
  ]
  expect(texts[0]).toContain("about 203k tokens")
  expect(texts[0]).toContain('subspace_id "self"')
  for (const t of texts) { expect(t.length).toBeLessThan(500); expect(t).toMatch(/reasoning/); expect(t).not.toMatch(/\$|price|cost/i) }
})
