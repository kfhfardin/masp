import { createHash } from "node:crypto"
import { contextOf, uncachedOf, type AgentCache, type UsageCondition, type UsageRule, type REGISTRY_CONDITIONS } from "@masp/shared"
import type { OptLimits } from "../config.js"

// LLD 12: what MainSpace does about the two growth curves, cache reads and output, without removing work. Everything here is
// pure: rules over an Agent's own recent requests, its cache model, its compaction floor, and when a notice may go to it. The
// figures are sums of tokens the host recorded (O6); nothing is an estimate of savings.

export interface RecentSample {
  at: number
  input: number
  cache_write: number
  cache_read: number
  output: number
  kind: "turn" | "compaction"
  reasoning?: number | undefined
  model?: string | undefined
  ttl?: number | undefined
}

// What MainSpace keeps per Agent between reports (agent_usage_state.opt, JSON). Reset of the per-context parts on compaction.
export interface OptState {
  compactions: number
  since: number                 // requests since the last compaction
  c0: number | null             // context of the first request after the last compaction
  growth: number | null         // the Agent's normal growth per request, measured before the last compaction
  regrowth: number[]            // regrowth ratios of the latest compactions (newest last, at most 10)
  raise: number                 // tokens added to T* because compactions were followed by re-reading (§8.1)
  level: number                 // the highest large_context level announced in this context; 0 none
  notices: { count: number; at: number; rules: string[] }
  pending: { rule: UsageRule; detail: Record<string, number | string> } | null
  expiring_for: number | null   // the last request a cache_expiring warning was raised for (once per idle period)
  long_stop_for: number | null  // LLD 13: the last request a long_stop warning was raised for (once per idle period)
  regrowth_due: boolean         // a compaction's regrowth is still to be measured
  masp: { at: number; kind: "keepalive" | "closeout" | "checkpoint" } | null   // LLD 13: the newest request MASP caused
}

export const NEW_OPT_STATE: OptState = { compactions: 0, since: 0, c0: null, growth: null, regrowth: [], raise: 0, level: 0, notices: { count: 0, at: 0, rules: [] }, pending: null, expiring_for: null, long_stop_for: null, regrowth_due: false, masp: null }

// LLD 13 §7.2 (Codex step 5, the same rule on every host): the notice for a long stop. Work stopped for longer than the warm window
// (MASP_WARM_WINDOW_S), the newest request was the Agent's own turn (not a compaction and nothing MASP caused, so neither an
// OpenCode close-out nor anything else already made it small), its context is at or above the compaction floor, and the cache
// MainSpace knows is short: a long one (Claude Code's hour) gets cache_expiring before it expires instead. Once per idle period;
// a period noticed by a worker started more than 30 minutes late is passed over, as for any usage warning. It decides nothing.
export interface LongStopInput {
  now: number
  last_at: number               // the newest request, the Agent's or MASP's
  last_own: RecentSample | undefined
  seen_at: number               // the Agent's newest activity report (a prompt, a turn's end)
  masp_at: number | null
  context: number
  floor: number
  ttl_s: number
  long_ttl_s: number            // MASP_OPT_EXPIRY_MIN_TTL_S: from here on cache_expiring applies
  window_s: number
  subagent: boolean
  done_for: number | null
}
const LONG_STOP_LATE_MS = 30 * 60_000
// Activity this long after the newest recorded request means a turn is running or its usage has not arrived: not a stop.
const ACTIVE_AFTER_MS = 2 * 60_000
const MASP_GRACE_MS = 2 * 60_000
export function longStopDue(i: LongStopInput): boolean {
  // Measured from the Agent's own last turn. A keep-alive after it does not hide the stop: if no close-out followed (it failed
  // or was not allowed), the conversation is still large and nobody was told. A little longer then, so a close-out running at
  // the end of the window is not announced as a stop; once it compacts, the newest own request is a compaction and nothing fires.
  if (i.last_own?.kind !== "turn") return false
  const maspAfter = (i.masp_at ?? 0) >= i.last_own.at
  const due = i.last_own.at + i.window_s * 1000 + (maspAfter ? MASP_GRACE_MS : 0)
  return !i.subagent && i.done_for !== i.last_own.at && i.seen_at <= i.last_at + ACTIVE_AFTER_MS
    && i.ttl_s < i.long_ttl_s && i.context >= i.floor && i.now >= due && i.now < due + LONG_STOP_LATE_MS
}

// §8.1: after a compaction, the growth over the next requests against the Agent's own normal growth. A compaction at a good
// moment is followed by ordinary growth; one too early by a burst of re-reading. Pure; null until 10 requests are in.
export function regrowthOf(afterCompaction: readonly RecentSample[], normal: number | null): number | null {
  const run = afterCompaction.filter(x => x.kind === "turn")
  if (!normal || normal <= 0 || run.length < 10) return null
  const g = (contextOf(run[9]!) - contextOf(run[0]!)) / 9
  return Math.max(0, g) / normal
}

export function parseOpt(raw: string | null | undefined): OptState {
  try { return { ...NEW_OPT_STATE, ...(raw ? JSON.parse(raw) as Partial<OptState> : {}) } } catch { return { ...NEW_OPT_STATE } }
}

const W10 = 10 * 60_000
const lastCompactionBefore = (s: readonly RecentSample[], i: number): number => {
  for (let j = i; j >= 0; j--) if (s[j]!.kind === "compaction") return j
  return -1
}
const sameModel = (a: RecentSample, b: RecentSample) => !a.model || !b.model || a.model === b.model

// The conditions a rule judges; LLD 13's counts of MASP's own requests and of pauses are not among them.
export type RuleCondition = Exclude<UsageCondition, "keepalive" | "closeout" | "checkpoint" | "pause_return" | "pause_late" | "room" | "port" | "port_trail" | "port_wake" | "work_order" | "item_status" | "board_auto" | "board_post" | "board_read" | "board_say" | (typeof REGISTRY_CONDITIONS)[number]>
export interface Held { condition: RuleCondition; tokens: number; detail: Record<string, number | string> }
export interface AssessContext { limits: OptLimits; floor: number; ttlS: number; usualOutput: number | null }

// The conditions that hold for request `i` of an Agent's requests in time order, judged against that Agent's own earlier
// requests only (§6, §12.1). Pure. A request can fall under several conditions; each is counted on its own.
export function conditionsAt(s: readonly RecentSample[], i: number, ctx: AssessContext): Held[] {
  const cur = s[i]!, prev = i > 0 ? s[i - 1]! : undefined, L = ctx.limits
  if (cur.kind !== "turn") return []
  const out: Held[] = []
  const ctxNow = contextOf(cur)
  const runStart = lastCompactionBefore(s, i) + 1
  if (ctxNow > ctx.floor) out.push({ condition: "large_context", tokens: ctxNow - ctx.floor, detail: { context: ctxNow, floor: ctx.floor } })

  const steps = s.slice(Math.max(runStart, i - 19), i + 1)
  if (steps.length === 20 && ctxNow >= L.stepFloor && cur.at - steps[0]!.at < W10) {
    const fresh = steps.reduce((t, x) => t + uncachedOf(x), 0), read = steps.reduce((t, x) => t + x.cache_read, 0)
    const ratio = fresh > 0 ? read / fresh : Infinity
    if (ratio > L.stepRatio) out.push({ condition: "small_steps", tokens: cur.cache_read, detail: { requests: steps.length, context: ctxNow, ratio: Number.isFinite(ratio) ? Math.round(ratio) : 0 } })
  }

  const partial = s.slice(Math.max(runStart, i - 9), i + 1)
  if (partial.length === 10 && partial.every(x => x.input > L.partialFloor && x.input > L.partialShare * contextOf(x))) {
    out.push({ condition: "partial_cache", tokens: cur.input, detail: { model: cur.model ?? "unknown", uncached: cur.input, share: Math.round((100 * cur.input) / Math.max(1, ctxNow)) } })
  }

  const recent = s.slice(Math.max(0, i - 19), i + 1).filter(x => x.kind === "turn")
  if (recent.length >= 10 && ctx.usualOutput !== null) {
    // Only what the model wrote beyond its reasoning: the rule never fires on thinking (O1).
    const written = recent.reduce((t, x) => t + x.output - Math.min(x.output, x.reasoning ?? 0), 0) / recent.length
    if (written > L.outputFloor && written > L.outputFactor * ctx.usualOutput) {
      const total = recent.reduce((t, x) => t + x.output, 0), reasoning = recent.reduce((t, x) => t + Math.min(x.output, x.reasoning ?? 0), 0)
      out.push({ condition: "output_heavy", tokens: cur.output, detail: { output_per_request: Math.round(written), usual: Math.round(ctx.usualOutput), reasoning_share: total ? Math.round((100 * reasoning) / total) : 0 } })
    }
  }

  if (prev && prev.kind === "turn") {
    const rewrote = uncachedOf(cur), before = contextOf(prev)
    if (prev.model && cur.model && prev.model !== cur.model && cur.cache_read < 0.5 * before && rewrote >= L.switchFloor) {
      out.push({ condition: "model_switch", tokens: rewrote, detail: { from: prev.model, to: cur.model, rewritten: rewrote } })
    } else if (sameModel(prev, cur) && cur.at - prev.at >= (prev.ttl ?? ctx.ttlS) * 1000 && cur.cache_read < 0.5 * before && rewrote >= L.coldFloor) {
      out.push({ condition: "cold_resume", tokens: rewrote, detail: { gap_s: Math.round((cur.at - prev.at) / 1000), rewritten: rewrote } })
    }
  }
  return out
}

// §6 as warnings: the rules that fire for the newly accepted requests, at most once per Agent per 30 minutes each. Pure.
// `large_context` fires once per level (the floor, then every MASP_OPT_CONTEXT_STEP above it) with no compaction between.
export function optRules(s: readonly RecentSample[], fromIndex: number, ctx: AssessContext, now: number, warned: Readonly<Record<string, number>>, opt: OptState, horizonMs = 30 * 60_000): { rule: UsageRule; detail: Record<string, number | string> }[] {
  const fired = new Map<UsageRule, Record<string, number | string>>()
  const due = (rule: UsageRule) => !fired.has(rule) && !(now - (warned[rule] ?? -Infinity) < ctx.limits.repeatS * 1000)
  for (let i = Math.max(0, fromIndex); i < s.length; i++) {
    if (now - s[i]!.at > horizonMs) continue
    for (const h of conditionsAt(s, i, ctx)) {
      if (h.condition === "large_context") continue
      if (due(h.condition)) fired.set(h.condition, h.detail)
    }
  }
  const newest = s.at(-1)
  if (newest && newest.kind === "turn" && now - newest.at <= horizonMs) {
    // The floor moves with the Agent's growth (T* is recomputed on every request), so levels are counted from the floor only for
    // the first announcement in a context; after it, the next one is a full step above the level already announced. Counting
    // every level from the moving floor announced seven in eight minutes for one session (observed 2026-11-19).
    const c = contextOf(newest), step = ctx.limits.contextStep
    const level = opt.level === 0 ? nextLevel(c, ctx.floor, step) : c >= opt.level + step ? opt.level + Math.floor((c - opt.level) / step) * step : opt.level
    if (level > opt.level) fired.set("large_context", { context: contextOf(newest), level, floor: ctx.floor })
  }
  return [...fired].map(([rule, detail]) => ({ rule, detail }))
}

// The highest level at or below `context`: the floor, floor + step, …; 0 below the floor.
export const nextLevel = (context: number, floor: number, step: number): number => (context < floor ? 0 : floor + Math.floor((context - floor) / step) * step)

// §8.1: the compaction floor. MainSpace suggests no compaction below `share × window` (owner decision); above it, the
// cost-optimal threshold T* = C0 + sqrt(2·K·g/r) governs when it is higher. K is the one-time cost of a compaction: one warm
// read of the context, the summary as output, and the rewrite of the smaller context. Pure.
export function compactionFloor(p: { window: number; share: number; c0: number; growth: number | null; summary: number; weights: { read: number; write: number; output: number } | null; raise: number }): { floor: number; t_star: number | null } {
  const half = Math.round(p.share * p.window)
  if (!p.weights || !p.growth || p.growth <= 0) return { floor: half, t_star: null }
  const { read: r, write: w, output: o } = p.weights
  let t = Math.max(half, p.c0 + 1)
  for (let k = 0; k < 4; k++) t = p.c0 + Math.sqrt((2 * (r * t + o * p.summary + w * p.c0) * p.growth) / r)
  const tStar = Math.round(t + p.raise)
  return { floor: Math.max(half, tStar), t_star: tStar }
}

// The Agent's normal growth per request: the average rise in context over its newest requests with no compaction. Pure.
export function growthOf(s: readonly RecentSample[]): number | null {
  const run = s.slice(lastCompactionBefore(s, s.length - 1) + 1).filter(x => x.kind === "turn")
  if (run.length < 3) return null
  const rise = contextOf(run.at(-1)!) - contextOf(run[0]!)
  return rise > 0 ? rise / (run.length - 1) : null
}

// §9.1: the cache model. Warm until the newest request plus its lifetime, less 30 seconds. An Agent with no usage reported is
// cold with an unknown cost, and the fixed delivery rules apply to it. Pure.
export function cacheState(state: { last_at: number | null; last_context: number; cache_ttl_s: number | null } | undefined, now: number, defaultTtlS: number): AgentCache {
  const ttl = state?.cache_ttl_s ?? defaultTtlS
  if (!state || state.last_at === null) return { warm: false, warm_until: null, ttl_s: ttl, cold_cost: null }
  const until = state.last_at + ttl * 1000 - 30_000
  return { warm: now < until, warm_until: until, ttl_s: ttl, cold_cost: state.last_context }
}

// §14: the measured rollout. Each thread is in group 0 or 1 by its Agent id; only group 1 gets the Agent-facing channels.
export const optGroup = (agentID: string): 0 | 1 => (createHash("sha256").update(agentID).digest()[0]! & 1) as 0 | 1
export const optChannels = (agentID: string, rollout: OptLimits["rollout"]): boolean => rollout === "all" || (rollout === "half" && optGroup(agentID) === 1)

// The rules that may send the Agent a notice (§7.2); the others reach the owner only.
export const NOTICE_RULES: readonly UsageRule[] = ["large_context", "small_steps", "fan_out", "output_heavy"]

// §7.2: whether a notice for `rule` may go to this Agent now. At most one per rule and three per context, 30 minutes apart;
// never to a subagent (its context is discarded); none in group 0 of a rollout; none when notices are off. Pure.
export function planOptNotice(opt: OptState, rule: UsageRule, a: { subagent: boolean; channels: boolean; enabled: boolean; now: number; gapMs?: number }): boolean {
  if (!a.enabled || !a.channels || a.subagent || !NOTICE_RULES.includes(rule)) return false
  if (opt.notices.rules.includes(rule) || opt.notices.count >= 3) return false
  if (a.now - opt.notices.at < (a.gapMs ?? 30 * 60_000)) return false
  // An Agent that has just lost detail to a compaction is left to rebuild it (§8.1).
  if (rule === "large_context" && opt.compactions > 0 && opt.since < 40) return false
  return true
}

const k = (n: unknown) => `${Math.max(1, Math.round(Number(n) / 1000))}k`
const NOT_REASONING = "Nothing about your task needs to change, and this does not limit your reasoning or your checks."

// The fixed wording of each notice, with the Agent's own rounded numbers only: no other Agent, no content, no price. Pure.
export function noticeText(rule: UsageRule, d: Record<string, number | string>): string {
  if (rule === "large_context") return `Your conversation is about ${k(d.context)} tokens and each step re-reads all of it. ${NOT_REASONING} At your next stopping point, save your task, state and next step to your private memory (masp_field_set with subspace_id "self": task, state, next) and tell your user the session is ready to compact. No reply to this notice is needed.`
  if (rule === "small_steps") return `Your last ${d.requests} steps each re-read your whole conversation (about ${k(d.context)} tokens) to add little to it. ${NOT_REASONING} Run independent searches and reads in one step rather than one per step. No reply to this notice is needed.`
  if (rule === "fan_out") return `${d.subagents} of your subagents ran in the last 10 minutes and together read about ${Math.round(Number(d.input) / 1e6)}M tokens. ${NOT_REASONING} Give any further subagent one narrow task and ask it for conclusions only. No reply to this notice is needed.`
  return `Your recent steps each wrote about ${k(d.output_per_request)} tokens beyond your reasoning, over twice your usual. Your reasoning is not what this is about. Where you are rewriting files whole or repeating earlier output, edit in place and refer to it instead. No reply to this notice is needed.`
}
