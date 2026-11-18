import { expect, it } from "vitest"
import type { AgentIdle } from "@masp/shared"
import { idlePlan, withinBudget, type IdleInput } from "../src/idle.js"

const T0 = 1_000_000
const idle = (over: Partial<AgentIdle> = {}, settings: Partial<AgentIdle["settings"]> = {}): AgentIdle => ({
  last_kind: "turn",
  cache: { warm: true, warm_until: T0 + 270_000, ttl_s: 300, cold_cost: 480_000 },
  context: 480_000, window: 1_000_000, floor: 500_000 - 20_000, subagent: false,
  consumed: 400_000_000, added: 0, returns: 6, late: 4, host_returns: 0, host_late: 0,
  weights: { read: 0.1, write: 1.25, output: 5 },
  settings: { window_s: 600, margin_s: 30, min_context: 100_000, keepalive: true, closeout: true, budget_pct: 1, ...settings },
  ...over,
})
const input = (i: AgentIdle, over: Partial<IdleInput> = {}): IdleInput => ({ ended_at: T0, outcome: "ok", masp_turn: false, idle: i, ...over })
const actions = (p: ReturnType<typeof idlePlan>) => p.steps.map(s => [s.action, (s.at - T0) / 1000])

it("covers a ten-minute window on a five-minute cache with one keep-alive and one close-out, both while warm", () => {
  expect(actions(idlePlan(input(idle())))).toEqual([["keepalive", 270], ["closeout", 540]])
})

it("closes a one-hour cache out at its last warm moment, with no keep-alive (Q4)", () => {
  const p = idlePlan(input(idle({ cache: { warm: true, warm_until: T0 + 3_570_000, ttl_s: 3600, cold_cost: 480_000 } })))
  expect(actions(p)).toEqual([["closeout", 3570]])
})

it("plans nothing for a subagent, a small context, a failed or MASP turn, a compaction, a cold cache or both switches off", () => {
  expect(idlePlan(input(idle({ subagent: true })))).toEqual({ steps: [], ineligible: "subagent" })
  expect(idlePlan(input(idle({ context: 90_000 })))).toEqual({ steps: [], ineligible: "small_context" })
  expect(idlePlan(input(idle(), { outcome: "error" }))).toEqual({ steps: [], ineligible: "last_turn_failed" })
  expect(idlePlan(input(idle(), { masp_turn: true }))).toEqual({ steps: [], ineligible: "masp_turn" })
  expect(idlePlan(input(idle({ last_kind: "closeout" })))).toEqual({ steps: [], ineligible: "masp_turn" })
  expect(idlePlan(input(idle({ last_kind: "compaction" })))).toEqual({ steps: [], ineligible: "compacted" })
  expect(idlePlan(input(idle({ cache: { warm: false, warm_until: T0 - 1, ttl_s: 300, cold_cost: 480_000 } })))).toEqual({ steps: [], ineligible: "cold" })
  expect(idlePlan(input(idle({}, { keepalive: false, closeout: false })))).toEqual({ steps: [], ineligible: "off" })
})

it("drops the keep-alive when returns inside the window are too rare, and closes out at the first warm deadline", () => {
  const p = idlePlan(input(idle({ returns: 0, late: 10 })))
  expect(actions(p)).toEqual([["closeout", 270]])
  expect("skipped" in p && p.skipped).toEqual([{ action: "keepalive", reason: "no_saving" }])
})

it("leaves a context under the floor as it is: no close-out (owner decision, §6.2)", () => {
  const p = idlePlan(input(idle({ context: 300_000 })))
  expect(actions(p)).toEqual([["keepalive", 270]])
  expect("skipped" in p && p.skipped).toEqual([{ action: "closeout", reason: "under_floor" }])
})

it("keeps every action within the added-token budget (§5.2)", () => {
  // 1% of 60M is 600k: room for one keep-alive (480k) but not for a close-out on top of it.
  const p = idlePlan(input(idle({ consumed: 60_000_000 })))
  expect(actions(p)).toEqual([["keepalive", 270]])
  expect("skipped" in p && p.skipped).toEqual([{ action: "closeout", reason: "budget" }])
  expect(idlePlan(input(idle({ consumed: 10_000_000 }))).steps).toEqual([])
})

it("counts MASP's own tokens in what was consumed when it checks the budget, and adds nothing at a zero budget", () => {
  expect(withinBudget(99_000_000, 0, 480_000, 1)).toBe(true)
  expect(withinBudget(100_000_000, 600_000, 480_000, 1)).toBe(false)
  expect(withinBudget(1e10, 0, 1, 0)).toBe(false)
})

it("with keep-alives off closes out at the cache's own last warm moment; with close-outs off only keeps warm", () => {
  expect(actions(idlePlan(input(idle({}, { keepalive: false }))))).toEqual([["closeout", 270]])
  expect(actions(idlePlan(input(idle({}, { closeout: false }))))).toEqual([["keepalive", 270]])
})
