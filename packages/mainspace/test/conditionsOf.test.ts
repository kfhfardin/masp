import { expect, it } from "vitest"
import { ZERO_USAGE } from "@masp/shared"
import { conditionsOf } from "../src/services/usage.js"

// LLD 12 §12.1 and §14: exact sums per key and condition, never one total; the two rollout groups side by side per host.
it("sums each condition per key and compares the rollout groups", () => {
  const rows = [
    { agent_id: "a", condition: "small_steps", requests: 3, tokens: 600_000 },
    { agent_id: "a", condition: "small_steps", requests: 1, tokens: 200_000 },
    { agent_id: "a", condition: "cold_resume", requests: 1, tokens: 300_000 },
    { agent_id: "b", condition: "small_steps", requests: 2, tokens: 100_000 },
    { agent_id: "b", condition: "not_a_condition", requests: 9, tokens: 9 },
  ]
  const out = conditionsOf(rows, r => [r.agent_id, "@" + r.agent_id], [
    { agent_id: "a", platform: "opencode", group: 1, totals: { ...ZERO_USAGE, requests: 10, input: 100, cache_write: 900, cache_read: 50_000, output: 2_000 }, cold_resumes: 1 },
    { agent_id: "b", platform: "opencode", group: 0, totals: { ...ZERO_USAGE, requests: 4, input: 0, cache_write: 0, cache_read: 0, output: 400 }, cold_resumes: 0 },
  ])
  expect(out.rows).toEqual([
    { key: "a", label: "@a", condition: "small_steps", requests: 4, tokens: 800_000 },
    { key: "a", label: "@a", condition: "cold_resume", requests: 1, tokens: 300_000 },
    { key: "b", label: "@b", condition: "small_steps", requests: 2, tokens: 100_000 },
  ])
  expect(out.groups).toEqual([
    { platform: "opencode", group: 0, agents: 1, requests: 4, reread_per_new: null, average_context: 0, output_per_request: 100, cold_resumes: 0 },
    { platform: "opencode", group: 1, agents: 1, requests: 10, reread_per_new: 50, average_context: 5_100, output_per_request: 200, cold_resumes: 1 },
  ])
})

// LLD 13 §8: MASP's own requests summed apart as the added tokens, and the pauses counted by whether the user came back inside
// the warm window.
it("sums MASP's own requests as the added tokens and counts the returns inside and after the window", () => {
  const rows = [
    { agent_id: "a", condition: "keepalive", requests: 2, tokens: 120_000 },
    { agent_id: "a", condition: "closeout", requests: 1, tokens: 130_000 },
    { agent_id: "b", condition: "checkpoint", requests: 2, tokens: 900_000 },
    { agent_id: "a", condition: "pause_return", requests: 3, tokens: 0 },
    { agent_id: "b", condition: "pause_late", requests: 5, tokens: 0 },
    { agent_id: "b", condition: "small_steps", requests: 4, tokens: 400_000 },
  ]
  expect(conditionsOf(rows, r => [r.condition, r.condition]).masp).toEqual({ added: 1_150_000, returns: 3, late: 5 })
})
