import { expect, it } from "vitest"
import type { AgentIdle, IdleAction } from "@masp/shared"
import { idlePlan, withinBudget, type IdleInput } from "../src/idle.js"
import { CHECKPOINT_TEXT, CURRENT_MS, afterCompaction, checkpointStep, type CheckpointClient, type CheckpointInput } from "../src/checkpoint.js"

const T0 = 1_000_000
const idle = (over: Partial<AgentIdle> = {}, settings: Partial<AgentIdle["settings"]> = {}): AgentIdle => ({
  last_kind: "turn",
  cache: { warm: true, warm_until: T0 + 270_000, ttl_s: 300, cold_cost: 480_000 },
  context: 480_000, window: 1_000_000, floor: 500_000 - 20_000, subagent: false,
  consumed: 400_000_000, added: 0, returns: 6, late: 4, host_returns: 0, host_late: 0,
  weights: { read: 0.1, write: 1.25, output: 5 },
  settings: { window_s: 600, margin_s: 30, min_context: 100_000, keepalive: true, closeout: true, checkpoint: true, budget_pct: 1, ...settings },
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
  // The turn's end was reported 40 s after the request that refreshed the cache started: the first step keeps to warm_until
  // (review of PR #10, 2026-11-21).
  const late = idlePlan(input(idle({ cache: { warm: true, warm_until: T0 + 230_000, ttl_s: 300, cold_cost: 480_000 } })))
  expect(actions(late)[0]).toEqual(["keepalive", 230])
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

it("keeps keep-alives within the added-token budget (§5.2), and never holds back a close-out that pays", () => {
  // 1% of 60M is 600k: room for one keep-alive (480k). The close-out is not held to the budget: it saves more than it costs.
  expect(actions(idlePlan(input(idle({ consumed: 60_000_000 }))))).toEqual([["keepalive", 270], ["closeout", 540]])
  // A young session: no keep-alive fits, so the close-out takes the first warm deadline.
  const young = idlePlan(input(idle({ consumed: 10_000_000 })))
  expect(actions(young)).toEqual([["closeout", 270]])
  expect("skipped" in young && young.skipped).toEqual([{ action: "keepalive", reason: "budget" }])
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

// LLD 13 §7.2: the Stop checkpoint on Claude Code and Codex (checkpointStep, with checkpointDue, savedSince and afterCompaction).
const NOW = 10_000_000
const cpIdle = (over: Partial<AgentIdle> = {}, settings: Partial<AgentIdle["settings"]> = {}): AgentIdle => ({
  last_kind: "turn", cache: { warm: true, warm_until: NOW + 3_000_000, ttl_s: 3600, cold_cost: 0 },
  context: 400_000, window: 1_000_000, floor: 500_000, subagent: false,
  consumed: 400_000_000, added: 0, returns: 0, late: 0, host_returns: 0, host_late: 0, weights: null,
  settings: { window_s: 600, margin_s: 30, min_context: 100_000, keepalive: true, closeout: true, checkpoint: true, budget_pct: 1, ...settings },
  ...over,
})

function client(i: AgentIdle | undefined, savedAt: number | null) {
  const actions: IdleAction[] = []
  const c: CheckpointClient = {
    idle: async () => i,
    idleAction: async (_id, a) => { actions.push(a); return true },
    subspaceCall: async () => ({ fields: savedAt === null ? [] : ["task", "state", "next"].map(name => ({ name, set_at: savedAt })) }),
  }
  return { c, actions }
}
const step = (c: CheckpointClient, over: Partial<CheckpointInput> = {}) =>
  checkpointStep(c, { agentID: "agt_1", active: false, meta: {}, now: NOW, context: () => ({ context: 900_000 }), ...over })

it("continues a turn ending close to the host's compaction once, and records it done when the Agent saved", async () => {
  const { c, actions } = client(cpIdle(), null)
  const first = await step(c)
  expect(first).toEqual({ block: CHECKPOINT_TEXT, meta: { checkpoint: NOW } })
  const saved = client(cpIdle(), NOW + 2_000)
  const second = await step(saved.c, { active: true, meta: first.meta, now: NOW + 5_000 })
  expect(second).toEqual({ meta: { checkpointed: true } })
  expect(saved.actions).toEqual([{ action: "checkpoint", outcome: "done" }])
  // At most one per compaction; the host's compaction clears the mark.
  expect(await step(c, { meta: second.meta })).toEqual({})
  expect(afterCompaction(second.meta)).toEqual({})
  expect(actions).toEqual([])
})

it("skips a checkpoint when the host's newest request is more than ten minutes older than the Stop (LLD 14 §7)", async () => {
  const stale = client(cpIdle(), null)
  expect(await step(stale.c, { context: () => ({ context: 900_000, at: NOW - 10 * 60_000 - 1 }) })).toEqual({ meta: { checkpointed: true } })
  expect(stale.actions).toEqual([{ action: "checkpoint", outcome: "skipped", reason: "stale_record" }])
  const fresh = client(cpIdle(), null)
  expect(await step(fresh.c, { context: () => ({ context: 900_000, at: NOW - 30_000 }) })).toEqual({ block: CHECKPOINT_TEXT, meta: { checkpoint: NOW } })
})

it("records a checkpoint whose saves did not land as failed, and one cut short as aborted", async () => {
  const notSaved = client(cpIdle(), null)
  expect(await step(notSaved.c, { active: true, meta: { checkpoint: NOW } })).toEqual({ meta: { checkpointed: true } })
  expect(notSaved.actions).toEqual([{ action: "checkpoint", outcome: "failed", reason: "not_saved" }])
  const cut = client(cpIdle(), null)
  await step(cut.c, { active: false, meta: { checkpoint: NOW } })
  expect(cut.actions).toEqual([{ action: "checkpoint", outcome: "aborted", reason: "interrupted" }])
})

it("does nothing far from the window, for a subagent, when switched off, after another block, or when the self-space is current", async () => {
  const none = async (i: AgentIdle, over: Partial<CheckpointInput> = {}, savedAt: number | null = null) => {
    const { c, actions } = client(i, savedAt)
    expect(await step(c, over)).toEqual({})
    expect(actions).toEqual([])
  }
  await none(cpIdle(), { context: () => ({ context: 800_000 }) })
  await none(cpIdle(), { context: () => ({ context: 450_000, window: 475_000 }) }, NOW - CURRENT_MS + 1_000)
  await none(cpIdle({ subagent: true }))
  await none(cpIdle({}, { checkpoint: false }))
  await none(cpIdle(), { active: true })
  await none(cpIdle(), {}, NOW - 60_000)
})

it("uses the window the host states over MainSpace's, and skips once, recorded, when the budget does not allow it", async () => {
  const stated = client(cpIdle({ window: 2_000_000 }), null)
  expect((await step(stated.c, { context: () => ({ context: 450_000, window: 475_000 }) })).block).toBe(CHECKPOINT_TEXT)
  const poor = client(cpIdle({ consumed: 10_000_000 }), null)
  expect(await step(poor.c)).toEqual({ meta: { checkpointed: true } })
  expect(poor.actions).toEqual([{ action: "checkpoint", outcome: "skipped", reason: "budget" }])
})

// LLD 13 §7.2 Codex step 1: where the host compacts after a turn above a share of the window, the checkpoint comes at that share.
it("comes at the host's post-turn compaction share when the host has one, never later than its own share", async () => {
  const at = (context: number, share?: number) => step(client(cpIdle(), null).c, { context: () => ({ context, window: 475_000 }), share })
  expect((await at(250_000, 0.5)).block).toBe(CHECKPOINT_TEXT)
  expect(await at(230_000, 0.5)).toEqual({})
  expect(await at(250_000)).toEqual({})                       // no share set: its own, 85% of the window
  expect((await at(410_000, 0.95)).block).toBe(CHECKPOINT_TEXT) // a share above its own does not delay it
})
