import {
  ADDED_CONDITIONS, RECORD_ONLY_RULES, ROOM_BUDGET_WINDOW_MS, ROOM_UNATTENDED_TOKENS, USAGE_BUCKET_MS, UsageCondition, ZERO_USAGE, contextOf, measureOf, spaceOf, uncachedOf, usageWarningID,
  type AgentCache, type AgentIdle, type IdleAction, type AgentUsage, type HeldMessages, type UsageConditionGroup, type UsageConditions, type UsageGroup,
  type UsageMeasure, type UsageMetrics, type UsageReport, type UsageRows, type UsageRule, type UsageTotals, type UsageWarning,
  type Platform, type UsageStatus,
} from "@masp/shared"
import { DEFAULT_OPT_LIMITS, DEFAULT_USAGE_LIMITS, type OptLimits, type UsageLimits } from "../config.js"
import type { AgentRow, Repository, UsageStateRow, UsageWarningRow } from "../db/repository.js"
import type { Ledger } from "./ledger.js"
import type { Viewer } from "./viewer.js"
import { budgetSince, roomBudgetWarning, warnedKey } from "./rooms.js"
import type { RoomBudgetRoom } from "./dispatch.js"
import {
  cacheState, compactionFloor, conditionsAt, growthOf, longStopDue, noticeText, optChannels, optGroup, optRules, parseOpt, planOptNotice, regrowthOf,
  type OptState, type RecentSample,
} from "./optimize.js"
import { CACHE_TTL_LONG_S, COMPACTION_SUMMARY_TOKENS } from "@masp/shared"

export type { RecentSample } from "./optimize.js"

// LLD 11: the tokens each Agent consumed, from the samples its adapter read out of the host's own record. Everything here is
// for the owner, with one exception from LLD 12 §7.2: an optimization notice, a `system` dispatch with `wake: false`, to the
// Agent a rule fired for, with that Agent's own numbers only. Nothing here writes to an Agent row, a room or the roster.

const W = USAGE_BUCKET_MS
const RECENT_MAX = 20
// A rule judges only requests this recent, so history read late raises no warning about the past.
const RULE_HORIZON_MS = 30 * 60_000
// A rule fires at most once per Agent in this time.
const REPEAT_MS = 30 * 60_000
// Samples older than the session itself (history a host copied into a forked or resumed session's record) are not counted.
const COPIED_MARGIN_MS = 60_000
// §8.1 defaults before an Agent's first compaction: the context it would fall back to, and the summary's size.
const C0_DEFAULT = 80_000
const SUMMARY_DEFAULT = COMPACTION_SUMMARY_TOKENS

export interface BucketTotals { bucket: number; uncached: number; output: number; reasoning: number; requests: number }
export interface FiredRule { rule: UsageRule; detail: Record<string, number | string> }

// An optimization notice reaches the Agent through the ordinary dispatch path (LLD 12 §7.2).
export interface NoticeSink { create(agentID: string, text: string, rule: UsageRule): void }

const bucketOf = (at: number) => Math.floor(at / W) * W
const add = (a: UsageTotals, b: UsageTotals): UsageTotals => ({ requests: a.requests + b.requests, input: a.input + b.input, cache_write: a.cache_write + b.cache_write, cache_read: a.cache_read + b.cache_read, output: a.output + b.output, reasoning: a.reasoning + b.reasoning })
const totalsOf = (r: UsageTotals): UsageTotals => ({ requests: r.requests, input: r.input, cache_write: r.cache_write, cache_read: r.cache_read, output: r.output, reasoning: r.reasoning })
const sum = (rows: readonly UsageTotals[]): UsageTotals => rows.reduce((t, r) => add(t, totalsOf(r)), ZERO_USAGE)

// The three warning rules (LLD 11 §8), each judging one Agent against its own recent behaviour, in tokens. Pure.
export function usageWarnings(recent: readonly RecentSample[], buckets: readonly BucketTotals[], limits: UsageLimits, now: number, warned: Readonly<Record<string, number>>): FiredRule[] {
  const fired: FiredRule[] = []
  const due = (rule: UsageRule) => !(now - (warned[rule] ?? -Infinity) < REPEAT_MS)
  const live = recent.filter(s => now - s.at <= RULE_HORIZON_MS).sort((a, b) => a.at - b.at)

  // consumption_acceleration: the newest complete bucket against the Agent's own average over the buckets before it.
  const latestStart = bucketOf(now) - W
  const latest = buckets.find(b => b.bucket === latestStart)
  const before = buckets.filter(b => b.bucket < latestStart && b.bucket >= latestStart - 6 * W && b.requests > 0)
  if (due("consumption_acceleration") && latest && before.length >= 2) {
    for (const [measure, floor] of [["uncached", limits.accelFloorUncached], ["output", limits.accelFloorOutput]] as const) {
      const average = before.reduce((s, b) => s + b[measure], 0) / before.length
      if (latest[measure] >= floor && latest[measure] > limits.accelFactor * average) {
        fired.push({ rule: "consumption_acceleration", detail: { measure, latest: latest[measure], average: Math.round(average), factor: limits.accelFactor, bucket: latestStart } })
        break
      }
    }
  }

  // context_growth: over the newest 10 requests with no compaction among them, the prompt grew by more than the limit.
  if (due("context_growth")) {
    const lastCompaction = live.map(s => s.kind).lastIndexOf("compaction")
    const run = live.slice(lastCompaction + 1).slice(-10)
    if (run.length >= 2) {
      const growth = contextOf(run.at(-1)!) - contextOf(run[0]!)
      if (growth > limits.growthTokens) fired.push({ rule: "context_growth", detail: { growth, from: contextOf(run[0]!), to: contextOf(run.at(-1)!), requests: run.length } })
    }
  }

  // cache_miss: twice in the window, a request read less than half of the previous prompt from the cache although the prompt
  // did not shrink, came within five minutes, and the cache had been working before. A request on another model than the one
  // before it is a model switch (LLD 12), not a cache fault.
  if (due("cache_miss")) {
    let misses = 0, worked = false, uncached = 0, context = 0
    for (let i = 1; i < live.length; i++) {
      const prev = live[i - 1]!, cur = live[i]!
      worked ||= prev.cache_read > 0
      if (!worked || prev.kind !== "turn" || cur.kind !== "turn" || cur.at - prev.at >= 5 * 60_000) continue
      if (prev.model && cur.model && prev.model !== cur.model) continue
      if (contextOf(cur) >= contextOf(prev) && cur.cache_read < 0.5 * contextOf(prev)) { misses++; uncached = uncachedOf(cur); context = contextOf(cur) }
    }
    if (misses >= 2) fired.push({ rule: "cache_miss", detail: { misses, uncached, context } })
  }
  return fired
}

export interface MetricsRow { agent_id: string; bucket: number; totals: UsageTotals }

// The Metrics panel (LLD 11 §10) from the 10-minute rows of the period: the ten Agents that consumed most, and the ten whose
// consumption rose most (the newest complete bucket minus their average over the earlier buckets of the period). Pure.
export function usageMetrics(rows: readonly MetricsRow[], current: number, buckets: number, measure: UsageMeasure) {
  const starts = Array.from({ length: buckets }, (_, i) => current - (buckets - 1 - i) * W)
  const byAgent = new Map<string, Map<number, UsageTotals>>()
  for (const r of rows) {
    const series = byAgent.get(r.agent_id) ?? new Map<number, UsageTotals>()
    series.set(r.bucket, add(series.get(r.bucket) ?? ZERO_USAGE, r.totals))
    byAgent.set(r.agent_id, series)
  }
  const agents = [...byAgent].map(([agent_id, series]) => {
    const totals = sum([...series.values()])
    const values = starts.map(bucket => ({ bucket, value: measureOf(series.get(bucket) ?? ZERO_USAGE, measure), partial: bucket === current }))
    const complete = values.filter(v => !v.partial)
    const latest = complete.at(-1)?.value ?? 0
    const earlier = complete.slice(0, -1)
    const average = earlier.length ? earlier.reduce((s, v) => s + v.value, 0) / earlier.length : 0
    return { agent_id, totals, value: measureOf(totals, measure), series: values, latest, average, growth: latest - average }
  })
  return {
    top: agents.filter(a => a.value > 0).sort((a, b) => b.value - a.value || a.agent_id.localeCompare(b.agent_id)).slice(0, 10),
    growth: agents.filter(a => a.growth > 0).sort((a, b) => b.growth - a.growth || a.agent_id.localeCompare(b.agent_id)).slice(0, 10),
    totals: sum(agents.map(a => a.totals)),
  }
}

export interface ConditionInput { agent_id: string; condition: string; requests: number; tokens: number }
export interface GroupInput { agent_id: string; platform: Platform; group: number; totals: UsageTotals; cold_resumes: number }

// LLD 12 §12.1 and §14: the condition rows grouped by one key, and the two rollout groups compared per host. Exact sums of
// recorded tokens; conditions are shown side by side and never added into one total. Pure.
export function conditionsOf(rows: readonly ConditionInput[], keyOf: (r: ConditionInput) => [string, string], groups: readonly GroupInput[] = []): { rows: UsageConditions["rows"]; groups: NonNullable<UsageConditions["groups"]>; masp: { added: number; returns: number; late: number } } {
  const out = new Map<string, UsageConditions["rows"][number]>()
  const masp = { added: 0, returns: 0, late: 0 }
  for (const r of rows) {
    if (ADDED_CONDITIONS.includes(r.condition as UsageCondition)) masp.added += r.tokens
    if (r.condition === "pause_return") masp.returns += r.requests
    if (r.condition === "pause_late") masp.late += r.requests
    const parsed = UsageCondition.safeParse(r.condition)
    if (!parsed.success) continue
    const [key, label] = keyOf(r)
    const id = `${key}|${parsed.data}`
    const row = out.get(id) ?? { key, label, condition: parsed.data, requests: 0, tokens: 0 }
    row.requests += r.requests; row.tokens += r.tokens
    out.set(id, row)
  }
  const byGroup = new Map<string, { platform: Platform; group: number; agents: Set<string>; totals: UsageTotals; cold: number }>()
  for (const g of groups) {
    const id = `${g.platform}|${g.group}`
    const row = byGroup.get(id) ?? { platform: g.platform, group: g.group, agents: new Set<string>(), totals: ZERO_USAGE, cold: 0 }
    row.agents.add(g.agent_id); row.totals = add(row.totals, g.totals); row.cold += g.cold_resumes
    byGroup.set(id, row)
  }
  return {
    masp,
    rows: [...out.values()].sort((a, b) => b.tokens - a.tokens || a.key.localeCompare(b.key)),
    groups: [...byGroup.values()].sort((a, b) => a.platform.localeCompare(b.platform) || a.group - b.group).map(g => ({
      platform: g.platform, group: g.group, agents: g.agents.size, requests: g.totals.requests,
      reread_per_new: uncachedOf(g.totals) > 0 ? Math.round((10 * g.totals.cache_read) / uncachedOf(g.totals)) / 10 : null,
      average_context: g.totals.requests ? Math.round(contextOf(g.totals) / g.totals.requests) : 0,
      output_per_request: g.totals.requests ? Math.round(g.totals.output / g.totals.requests) : 0,
      cold_resumes: g.cold,
    })),
  }
}

// A compaction marker (no tokens) within two minutes of a compaction request the host recorded is the same compaction.
const DOUBLED_MS = 120_000
const isMarker = (x: RecentSample) => x.kind === "compaction" && contextOf(x) + x.output === 0
export function withoutDoubledMarkers(s: readonly RecentSample[]): RecentSample[] {
  const real = s.filter(x => x.kind === "compaction" && !isMarker(x))
  return s.filter(x => !isMarker(x) || !real.some(r => Math.abs(r.at - x.at) <= DOUBLED_MS))
}

export type RecordOutcome = { cursor: number } | { conflict: number }

export class UsageService {
  private cache: { key: string; at: number; value: UsageMetrics } | undefined
  private notices: NoticeSink | undefined

  constructor(
    private readonly repo: Repository,
    private readonly ledger: Ledger,
    private readonly clock: () => number = Date.now,
    private readonly limits: UsageLimits = DEFAULT_USAGE_LIMITS,
    private readonly opt: OptLimits = DEFAULT_OPT_LIMITS,
  ) {}

  // LLD 14 §13.4: the continuous-room budget per Agent and 24 hours (MASP_ROOM_UNATTENDED_TOKENS); DispatchService holds at twice it.
  private roomBudget = ROOM_UNATTENDED_TOKENS
  private roomBudgetOf: ((agentID: string) => readonly RoomBudgetRoom[]) | undefined
  useRoomBudget(tokens: number, of?: (agentID: string) => readonly RoomBudgetRoom[]): void { this.roomBudget = tokens; this.roomBudgetOf = of }

  // LLD 12 §7.2: where optimization notices go. Without a sink the rules still write their warnings.
  sendNoticesTo(sink: NoticeSink): void { this.notices = sink }

  agentRow(id: string): AgentRow | undefined { return this.repo.getAgent(id) }

  // Whether this Agent's context block carries the working rules (LLD 12 §7.1, §14).
  workingRules(agentID: string): boolean { return optChannels(agentID, this.opt.rollout) }

  // The cache model of one Agent (LLD 12 §9.1). Derived, never stored.
  cacheOf(agentID: string): AgentCache {
    const s = this.repo.getUsageState(agentID)
    const cache = cacheState(s ? { last_at: s.last_at, last_context: s.last_context, cache_ttl_s: s.cache_ttl_s ?? null } : undefined, this.clock(), this.opt.cacheTtlDefaultS)
    // LLD 14 §13.8 rule 3: Claude Code records each request's cache lifetime; on Codex and OpenCode the lifetime is LLD 12's
    // measured value, so it is stated once a request is recorded.
    return { ...cache, ttl_stated: s?.cache_ttl_s != null || (s !== undefined && this.repo.getAgent(agentID)?.platform !== "claude-code") }
  }

  // A report from the Agent's adapter. Counted only when it starts at the cursor MainSpace holds, so the same request is never
  // counted twice, whoever read it and however often. Touches no Agent column: presence, titles and rosters stay as they are.
  record(agent: AgentRow, report: UsageReport): RecordOutcome {
    return this.repo.transaction(() => {
      const now = this.clock()
      const state = this.repo.getUsageState(agent.id)
      const cursor = state?.cursor ?? 0
      if (report.cursor !== cursor) return { conflict: cursor }
      const floor = agent.host_created_at - COPIED_MARGIN_MS
      const accepted = report.samples.filter(s => s.at >= floor)
      for (const s of accepted) {
        this.repo.addUsage({ agent_id: agent.id, bucket: bucketOf(s.at), provider: s.provider || "unknown", model: s.model || "unknown", requests: 1, input: s.input, cache_write: s.cache_write, cache_read: s.cache_read, output: s.output, reasoning: s.reasoning })
      }
      const previous = state ? JSON.parse(state.recent) as RecentSample[] : []
      // LLD 13 §8: MASP's own requests are counted in the totals and renew the cache model, but the rules judge the Agent's own
      // work only, so they stay out of the recent requests.
      const own = accepted.filter((s): s is typeof s & { kind: RecentSample["kind"] } => s.kind === "turn" || s.kind === "compaction")
      for (const s of accepted) if (s.kind === "keepalive" || s.kind === "closeout" || s.kind === "checkpoint" || s.kind === "room") this.repo.addUsageCondition({ agent_id: agent.id, bucket: bucketOf(s.at), condition: s.kind, requests: 1, tokens: contextOf(s) + s.output })
      const fresh: RecentSample[] = own.map(s => ({ at: s.at, input: s.input, cache_write: s.cache_write, cache_read: s.cache_read, output: s.output, kind: s.kind, reasoning: s.reasoning, model: s.model || undefined, ttl: s.cache_ttl_s }))
      this.countPauses(agent.id, previous, fresh, state?.cache_ttl_s ?? null)
      // A host that records its compaction request (OpenCode) also reports the compaction as activity, which leaves a marker
      // (`compacted`); the marker beside the recorded request is the same compaction and is dropped.
      const all = withoutDoubledMarkers([...previous, ...fresh].sort((a, b) => a.at - b.at))
      const recent = all.slice(-RECENT_MAX)
      const newest = recent.at(-1)
      const warned = state ? JSON.parse(state.warned) as Record<string, number> : {}
      // LLD 14 §13.4: the room budget's warnings are not optimization advice, so they are raised even with the rules switched off.
      if (accepted.some(s => s.kind === "room")) {
        // One warning per room the Agent is in, saying which room (owner, 2026-11-23), each counted from that room's own latest
        // approval by its owner Agent's user (§13.4), so approving one room does not move another room's warnings.
        for (const room of this.roomBudgetOf?.(agent.id) ?? []) {
          const about = { subspace_id: room.subspace_id, purpose: room.purpose.slice(0, 200), owner_handle: room.owner_handle }
          const fired = roomBudgetWarning(this.repo.sumConditionTokens(agent.id, "room", budgetSince(now, room.approvedAt)), this.roomBudget, warned, now, room.approvedAt, about)
          if (fired) { this.warn(agent, fired, now, warned); warned[warnedKey(fired.rule, room.subspace_id)] = now }
        }
      }
      const ats = accepted.map(s => s.at)
      const stated = accepted.map(s => s.context_window).filter((w): w is number => w !== undefined)
      const ttl = [...accepted].reverse().find(s => s.cache_ttl_s !== undefined)?.cache_ttl_s
      const next: UsageStateRow = {
        agent_id: agent.id, cursor: report.next,
        first_at: ats.length ? Math.min(state?.first_at ?? Infinity, ...ats) : state?.first_at ?? null,
        last_at: ats.length ? Math.max(state?.last_at ?? 0, ...ats) : state?.last_at ?? null,
        // After a compaction the context is small and not yet known: 0 until the next request, never the size the compaction read.
        last_context: newest && newest.kind === "turn" ? contextOf(newest) : 0,
        peak_context: Math.max(state?.peak_context ?? 0, ...accepted.map(contextOf)),
        recent: JSON.stringify(recent), warned: JSON.stringify(warned),
        cache_ttl_s: ttl ?? state?.cache_ttl_s ?? null,
        context_window: stated.length ? Math.max(state?.context_window ?? 0, ...stated) : state?.context_window ?? null,
        model: [...accepted].reverse().find(s => s.model)?.model ?? state?.model ?? null,
        opt: state?.opt ?? "{}",
      }
      const opt = parseOpt(next.opt)
      for (const s of accepted) if ((s.kind === "keepalive" || s.kind === "closeout" || s.kind === "checkpoint") && s.at >= (opt.masp?.at ?? 0)) opt.masp = { at: s.at, kind: s.kind }
      if (fresh.length > 0) {
        const turns = fresh.filter(s => s.kind === "turn")
        if (opt.c0 === null && turns[0]) opt.c0 = contextOf(turns[0])
        opt.since += turns.length
        // §8.1: the regrowth after the latest compaction, once its next 10 requests are in.
        if (opt.regrowth_due) {
          const ratio = regrowthOf(recent.slice(-Math.min(recent.length, opt.since)), opt.growth)
          if (ratio !== null) {
            opt.regrowth = [...opt.regrowth, Math.round(ratio * 100) / 100].slice(-10)
            if (ratio > this.opt.regrowthFactor) opt.raise += this.opt.regrowthStep
            opt.regrowth_due = false
          }
        }
        const ctx = { limits: this.opt, floor: this.floorOf(agent, next, opt, recent), ttlS: next.cache_ttl_s ?? this.opt.cacheTtlDefaultS, usualOutput: this.usualOutput(agent.id, recent, now) }
        // §12.1: every newly accepted request is counted under each condition it falls under. Judged over every sample of
        // this report (after the previous ones), not only the newest RECENT_MAX: one report can carry up to 500.
        const isFresh = new Set(fresh)
        for (let i = 0; i < all.length; i++) {
          if (!isFresh.has(all[i]!)) continue
          for (const h of conditionsAt(all, i, ctx)) this.repo.addUsageCondition({ agent_id: agent.id, bucket: bucketOf(all[i]!.at), condition: h.condition, requests: 1, tokens: h.tokens })
        }
        const firstNew = recent.findIndex(s => isFresh.has(s))
        if (this.limits.warnings) {
          const fired = [...usageWarnings(recent, this.bucketsOf(agent.id, now), this.limits, now, warned), ...optRules(recent, Math.max(0, firstNew), ctx, now, warned, opt, RULE_HORIZON_MS)]
          for (const f of fired) {
            if (f.rule === "large_context") opt.level = Number(f.detail.level)
            this.warn(agent, f, now, warned)
            this.planNotice(agent, f, opt, now)
          }
        }
      }
      next.warned = JSON.stringify(warned)
      next.opt = JSON.stringify(opt)
      this.repo.putUsageState(next)
      // After this subagent's own state is stored, so it counts among its parent's running subagents.
      if (fresh.length > 0 && this.limits.warnings && agent.parent_agent_id) this.fanOut(agent.parent_agent_id, now)
      return { cursor: report.next }
    })
  }

  // LLD 13 §5.1: each new request of the Agent's own that follows a pause long enough for a keep-alive is counted as a return
  // inside the warm window or after it. Its share is how often a keep-alive would have saved a rewrite.
  private countPauses(agentID: string, previous: readonly RecentSample[], fresh: readonly RecentSample[], ttlS: number | null): void {
    const life = ((ttlS ?? this.opt.cacheTtlDefaultS) - this.opt.idle.margin_s) * 1000
    if (life <= 0) return
    let before = previous.filter(s => s.kind === "turn").at(-1)
    for (const s of [...fresh].sort((a, b) => a.at - b.at)) {
      if (s.kind !== "turn") { before = undefined; continue }
      const gap = before ? s.at - before.at : 0
      if (before && gap >= life) {
        const condition = gap < this.opt.idle.window_s * 1000 ? "pause_return" : "pause_late"
        this.repo.addUsageCondition({ agent_id: agentID, bucket: bucketOf(s.at), condition, requests: 1, tokens: contextOf(s) })
      }
      before = s
    }
  }

  // GET /v1/agents/{id}/idle (LLD 13 §5): what an adapter needs to plan the Agent's idle period. Read-only.
  idleOf(agent: AgentRow): AgentIdle {
    const now = this.clock()
    const state = this.repo.getUsageState(agent.id)
    const opt = parseOpt(state?.opt ?? "{}")
    const recent = state ? JSON.parse(state.recent) as RecentSample[] : []
    const shape = { context_window: state?.context_window ?? null, model: state?.model ?? null, cache_ttl_s: state?.cache_ttl_s ?? null }
    const own = this.repo.listUsageConditions({ from: 0, to: bucketOf(now) + W, agentIDs: [agent.id] })
    const sum = (rows: typeof own, c: UsageCondition, field: "requests" | "tokens") => rows.filter(r => r.condition === c).reduce((t, r) => t + r[field], 0)
    const platforms = new Map<string, string | undefined>()
    const platformOf = (id: string) => { if (!platforms.has(id)) platforms.set(id, this.repo.getAgent(id)?.platform); return platforms.get(id) }
    const host = this.repo.listUsageConditions({ from: bucketOf(now - 30 * 24 * 3_600_000), to: bucketOf(now) + W })
      .filter(r => (r.condition === "pause_return" || r.condition === "pause_late") && platformOf(r.agent_id) === agent.platform)
    const consumed = this.repo.listUsage({ from: 0, to: bucketOf(now) + W, agentIDs: [agent.id] }).reduce((t, r) => t + contextOf(r) + r.output, 0)
    const newest = recent.at(-1)
    return {
      last_kind: opt.masp && opt.masp.at >= (newest?.at ?? 0) ? opt.masp.kind : newest?.kind ?? "turn",
      cache: this.cacheOf(agent.id),
      context: state?.last_context ?? 0,
      window: this.windowOf(agent, shape),
      floor: Math.round(this.floorOf(agent, shape, opt, recent)),
      subagent: agent.parent_agent_id !== null || agent.kind === "subagent",
      consumed,
      added: ADDED_CONDITIONS.reduce((t, c) => t + sum(own, c, "tokens"), 0),
      returns: sum(own, "pause_return", "requests"), late: sum(own, "pause_late", "requests"),
      host_returns: sum(host, "pause_return", "requests"), host_late: sum(host, "pause_late", "requests"),
      weights: this.weightsOf(shape),
      settings: this.opt.idle,
    }
  }

  // POST /v1/agents/{id}/idle (LLD 13 §9): one idle action for the ledger, with its outcome and no content.
  idleAction(agent: AgentRow, action: IdleAction): void {
    this.ledger.append({ type: action.action === "keepalive" ? "agent.kept_warm" : action.action === "checkpoint" ? "agent.checkpointed" : "agent.closed_out", actor: "system", subject_kind: "agent", subject_id: agent.id, now: this.clock(), payload: { outcome: action.outcome, ...(action.reason ? { reason: action.reason } : {}) } })
  }

  // The host compacted this Agent's context (LLD 09 activity report). The per-context parts of the optimization state start
  // again; the size the context had reached teaches MainSpace the window when the host did not state it (§8.1).
  compacted(agentID: string): void {
    this.repo.transaction(() => {
      const state = this.repo.getUsageState(agentID)
      if (!state) return
      const opt = parseOpt(state.opt)
      const recent = JSON.parse(state.recent) as RecentSample[]
      opt.growth = growthOf(recent) ?? opt.growth
      opt.compactions++; opt.since = 0; opt.c0 = null; opt.level = 0; opt.pending = null; opt.regrowth_due = opt.growth !== null
      opt.notices = { count: 0, at: opt.notices.at, rules: [] }
      const marker: RecentSample = { at: this.clock(), input: 0, cache_write: 0, cache_read: 0, output: 0, kind: "compaction" }
      // The size the context had reached teaches the window: the largest of the recent requests, as the newest may already be
      // the host's own compaction request.
      const reached = Math.max(state.last_context, ...recent.map(contextOf))
      this.repo.putUsageState({ ...state, recent: JSON.stringify(withoutDoubledMarkers([...recent, marker]).slice(-RECENT_MAX)), last_context: 0, context_window: Math.max(state.context_window ?? 0, reached) || null, opt: JSON.stringify(opt) })
    })
  }

  // The timer of LLD 12 §6 and §8.1: a large_context notice held for a pause is sent once requests have stopped, and
  // cache_expiring is raised for an Agent whose long cache is about to run out with a large context. Owner channels only,
  // apart from the held notice, which is the Agent's own.
  sweep(): number {
    const now = this.clock()
    let changed = 0
    for (const state of this.repo.listUsageStatesSince(now - 4 * 3_600_000)) {
      const agent = this.repo.getAgent(state.agent_id)
      if (!agent || state.last_at === null) continue
      const lastAt = state.last_at
      this.repo.transaction(() => {
        const current = this.repo.getUsageState(state.agent_id) ?? state
        const opt = parseOpt(current.opt), warned = JSON.parse(current.warned) as Record<string, number>
        const before = JSON.stringify(opt)
        if (opt.pending && now - lastAt >= this.opt.pauseS * 1000) {
          const pending = opt.pending
          opt.pending = null
          this.sendNotice(agent, pending.rule, pending.detail, opt, now)
        }
        const ttl = current.cache_ttl_s ?? this.opt.cacheTtlDefaultS
        const expires = lastAt + ttl * 1000
        if (this.limits.warnings && ttl >= this.opt.expiryMinTtlS && now >= expires - this.opt.expiryLeadS * 1000 && now < expires && opt.expiring_for !== lastAt
          && current.last_context >= this.floorOf(agent, current, opt, JSON.parse(current.recent) as RecentSample[])) {
          opt.expiring_for = lastAt
          this.warn(agent, { rule: "cache_expiring", detail: { context: current.last_context, expires_in_s: Math.round((expires - now) / 1000), ttl_s: ttl } }, now, warned)
        }
        const recent = JSON.parse(current.recent) as RecentSample[]
        if (this.limits.warnings && longStopDue({
          now, last_at: lastAt, last_own: recent.at(-1), seen_at: agent.last_seen, masp_at: opt.masp?.at ?? null, context: current.last_context, floor: this.floorOf(agent, current, opt, recent),
          ttl_s: ttl, long_ttl_s: this.opt.expiryMinTtlS, window_s: this.opt.idle.window_s, subagent: agent.parent_agent_id !== null || agent.kind === "subagent", done_for: opt.long_stop_for,
        })) {
          const own = recent.at(-1)!.at
          opt.long_stop_for = own
          this.warn(agent, { rule: "long_stop", detail: { context: current.last_context, idle_s: Math.round((now - own) / 1000) } }, now, warned)
        }
        if (JSON.stringify(opt) === before) return
        this.repo.putUsageState({ ...current, warned: JSON.stringify(warned), opt: JSON.stringify(opt) })
        changed++
      })
    }
    return changed
  }

  private warn(agent: AgentRow, fired: FiredRule, now: number, warned: Record<string, number>): void {
    const row: UsageWarningRow = { id: usageWarningID(), agent_id: agent.id, rule: fired.rule, detail: JSON.stringify(fired.detail), created_at: now, notified_at: null }
    this.repo.insertUsageWarning(row)
    this.ledger.append({ type: "usage.warning", actor: "system", subject_kind: "agent", subject_id: agent.id, now, payload: { warning_id: row.id, rule: fired.rule, ...fired.detail } })
    warned[fired.rule] = now
  }

  // §7.2 and §8.1: whether the rule's notice goes to the Agent, now or (large_context) at the next pause.
  private planNotice(agent: AgentRow, fired: FiredRule, opt: OptState, now: number): void {
    if (!this.allowed(agent, opt, fired.rule, now)) return
    if (fired.rule === "large_context") opt.pending = { rule: fired.rule, detail: fired.detail }
    else this.sendNotice(agent, fired.rule, fired.detail, opt, now)
  }

  private allowed(agent: AgentRow, opt: OptState, rule: UsageRule, now: number): boolean {
    return planOptNotice(opt, rule, { subagent: agent.parent_agent_id !== null || agent.kind === "subagent", channels: this.workingRules(agent.id), enabled: this.opt.notices && this.notices !== undefined, now, gapMs: this.opt.repeatS * 1000 })
  }

  private sendNotice(agent: AgentRow, rule: UsageRule, detail: Record<string, number | string>, opt: OptState, now: number): void {
    if (!this.notices || !this.allowed(agent, opt, rule, now)) return
    this.notices.create(agent.id, noticeText(rule, detail), rule)
    opt.notices = { count: opt.notices.count + 1, at: now, rules: [...opt.notices.rules, rule] }
  }

  // fan_out (§6): a thread whose subagents, at least the count of them, made requests in the same 10 minutes and together read
  // more than the floor. Raised on the parent thread, once per 30 minutes; the notice goes to the parent.
  private fanOut(parentID: string, now: number): void {
    const parent = this.repo.getAgent(parentID)
    const parentState = parent ? this.repo.getUsageState(parentID) : undefined
    if (!parent || !parentState) return
    const warned = JSON.parse(parentState.warned) as Record<string, number>
    if (now - (warned.fan_out ?? -Infinity) < this.opt.repeatS * 1000) return
    const children = this.repo.listChildAgents(parentID)
    const since = now - 10 * 60_000
    const running = children.filter(c => (this.repo.getUsageState(c.id)?.last_at ?? 0) >= since)
    if (running.length < this.opt.fanoutCount) return
    const input = this.repo.listUsage({ from: bucketOf(since), to: bucketOf(now) + W, agentIDs: running.map(c => c.id) }).reduce((t, r) => t + contextOf(r), 0)
    if (input <= this.opt.fanoutFloor) return
    const opt = parseOpt(parentState.opt)
    const fired: FiredRule = { rule: "fan_out", detail: { subagents: running.length, input } }
    this.warn(parent, fired, now, warned)
    this.planNotice(parent, fired, opt, now)
    this.repo.putUsageState({ ...parentState, warned: JSON.stringify(warned), opt: JSON.stringify(opt) })
  }

  // §8.1: the Agent's compaction floor, from its window (stated by the host, else learned from the host's own compactions of
  // that model, else the default) and its own growth.
  private floorOf(agent: AgentRow, state: Pick<UsageStateRow, "context_window" | "model" | "cache_ttl_s">, opt: OptState, recent: readonly RecentSample[]): number {
    return compactionFloor({ window: this.windowOf(agent, state), share: this.opt.compactFloorShare, c0: opt.c0 ?? C0_DEFAULT, growth: growthOf(recent), summary: SUMMARY_DEFAULT, weights: this.weightsOf(state), raise: opt.raise }).floor
  }

  private windowOf(agent: AgentRow, state: Pick<UsageStateRow, "context_window" | "model">): number {
    return state.context_window ?? (state.model ? this.repo.maxContextWindow(agent.platform, state.model) : null) ?? this.opt.windowDefault
  }

  // The weights of LLD 12 §8.1, with the heavier cache write of a one-hour cache.
  private weightsOf(state: Pick<UsageStateRow, "cache_ttl_s">): { read: number; write: number; output: number } | null {
    const w = this.opt.weights
    return w ? { read: w.read, write: (state.cache_ttl_s ?? 0) >= CACHE_TTL_LONG_S ? w.write1h : w.write, output: w.output } : null
  }

  // output_heavy's baseline: what the Agent wrote beyond its reasoning per request, over up to six earlier 10-minute buckets
  // before its newest 20 requests, at least two of them with requests.
  private usualOutput(agentID: string, recent: readonly RecentSample[], now: number): number | null {
    const start = bucketOf(recent[0]?.at ?? now)
    const earlier = this.bucketsOf(agentID, start, 6).filter(b => b.bucket < start && b.requests > 0)
    if (earlier.length < 2) return null
    return earlier.reduce((t, b) => t + (b.output - b.reasoning) / b.requests, 0) / earlier.length
  }

  // The Agent's buckets of the last hour and the one before (or the `count` before `end`), summed over models.
  private bucketsOf(agentID: string, end: number, count = 8): BucketTotals[] {
    const map = new Map<number, BucketTotals>()
    for (const r of this.repo.listUsage({ from: bucketOf(end) - count * W, to: bucketOf(end) + W, agentIDs: [agentID] })) {
      const b = map.get(r.bucket) ?? { bucket: r.bucket, uncached: 0, output: 0, reasoning: 0, requests: 0 }
      b.uncached += uncachedOf(r); b.output += r.output; b.reasoning += r.reasoning; b.requests += r.requests
      map.set(r.bucket, b)
    }
    return [...map.values()]
  }

  private label(agent: AgentRow) {
    // The owner sees the Agent's own title (masp_describe), never the host's session title (privacy P1).
    return { agent_id: agent.id, handle: agent.handle, title: agent.agent_title, platform: agent.platform, parent_agent_id: agent.parent_agent_id }
  }

  private rootOf(id: string, memo: Map<string, string>): string {
    const known = memo.get(id)
    if (known) return known
    let current = this.repo.getAgent(id), guard = 0
    while (current?.parent_agent_id && guard++ < 32) {
      const parent = this.repo.getAgent(current.parent_agent_id)
      if (!parent) break
      current = parent
    }
    const root = current?.id ?? id
    memo.set(id, root)
    return root
  }

  // GET /v1/usage/metrics. Read-only; the answer is kept for five seconds so open dashboards cost one query between them.
  metrics(periodMs: number, measure: UsageMeasure, rollup: boolean): UsageMetrics {
    const now = this.clock()
    const key = `${periodMs}|${measure}|${rollup}`
    if (this.cache && this.cache.key === key && now - this.cache.at < 5_000) return this.cache.value
    const current = bucketOf(now), buckets = Math.max(2, Math.round(periodMs / W))
    const memo = new Map<string, string>()
    const rows = this.repo.listUsage({ from: current - (buckets - 1) * W, to: current + W }).map(r => ({ agent_id: rollup ? this.rootOf(r.agent_id, memo) : r.agent_id, bucket: r.bucket, totals: totalsOf(r) }))
    const result = usageMetrics(rows, current, buckets, measure)
    const agents = new Map<string, AgentRow>()
    const agentOf = (id: string) => { if (!agents.has(id)) { const a = this.repo.getAgent(id); if (a) agents.set(id, a) } return agents.get(id) }
    const warnings = this.repo.listUsageWarnings({ since: current - (buckets - 1) * W, limit: 1000 })
    const value: UsageMetrics = {
      as_of: now, period_ms: buckets * W, measure, totals: result.totals,
      top: result.top.flatMap(a => { const row = agentOf(a.agent_id); return row ? [{ ...this.label(row), totals: a.totals, last_context: this.repo.getUsageState(a.agent_id)?.last_context ?? 0 }] : [] }),
      growth: result.growth.flatMap(a => {
        const row = agentOf(a.agent_id)
        if (!row) return []
        const warned_at = warnings.filter(w => (rollup ? this.rootOf(w.agent_id, memo) : w.agent_id) === a.agent_id).map(w => w.created_at)
        return [{ ...this.label(row), growth: Math.round(a.growth), latest: a.latest, average: Math.round(a.average), series: a.series, warned_at }]
      }),
    }
    this.cache = { key, at: now, value }
    return value
  }

  // An Agent and every Agent below it.
  private family(id: string): string[] {
    const out = [id], queue = [id]
    while (queue.length && out.length < 10_000) for (const child of this.repo.listChildAgents(queue.shift()!)) { out.push(child.id); queue.push(child.id) }
    return out
  }

  // GET /v1/usage: totals over a time range, grouped by one key.
  rows(from: number, to: number, group: UsageGroup, root?: string): UsageRows {
    const usage = this.repo.listUsage({ from: bucketOf(from), to, agentIDs: root ? this.family(root) : undefined })
    const agents = new Map<string, AgentRow | undefined>()
    const agentOf = (id: string) => { if (!agents.has(id)) agents.set(id, this.repo.getAgent(id)); return agents.get(id) }
    const groups = new Map<string, { label: string; totals: UsageTotals }>()
    for (const r of usage) {
      const agent = agentOf(r.agent_id)
      const [key, label] = group === "agent" ? [r.agent_id, agent?.handle ?? r.agent_id]
        : group === "model" ? [`${r.provider}/${r.model}`, `${r.model} (${r.provider})`]
        : group === "platform" ? [agent?.platform ?? "unknown", agent?.platform ?? "unknown"]
        : group === "space" ? (agent ? [spaceOf(agent.directory).key, spaceOf(agent.directory).name] : ["unknown", "unknown"])
        : group === "hour" ? [String(Math.floor(r.bucket / 3_600_000) * 3_600_000), new Date(Math.floor(r.bucket / 3_600_000) * 3_600_000).toISOString()]
        : [String(r.bucket), new Date(r.bucket).toISOString()]
      const g = groups.get(key) ?? { label, totals: ZERO_USAGE }
      g.totals = add(g.totals, totalsOf(r))
      groups.set(key, g)
    }
    const rows = [...groups].map(([key, g]) => ({ key, label: g.label, ...g.totals }))
    rows.sort((a, b) => (group === "bucket" || group === "hour" ? Number(a.key) - Number(b.key) : measureOf(b, "total") - measureOf(a, "total")))
    return { from, to, group, rows, totals: sum(rows) }
  }

  // GET /v1/usage/conditions (LLD 12 §12.3): what each condition counted over the period, the per-model figures, and the two
  // rollout groups compared per host while a rollout runs.
  conditions(periodMs: number, group: UsageConditionGroup): UsageConditions {
    const now = this.clock(), from = periodMs > 0 ? bucketOf(now - periodMs) + W : 0, to = bucketOf(now) + W
    const agents = new Map<string, AgentRow | undefined>()
    const agentOf = (id: string) => { if (!agents.has(id)) agents.set(id, this.repo.getAgent(id)); return agents.get(id) }
    const states = new Map<string, UsageStateRow | undefined>()
    const stateOf = (id: string) => { if (!states.has(id)) states.set(id, this.repo.getUsageState(id)); return states.get(id) }
    const rows = this.repo.listUsageConditions({ from, to })
    const keyOf = (r: ConditionInput): [string, string] => {
      const a = agentOf(r.agent_id)
      if (group === "agent") return [r.agent_id, a?.handle ?? r.agent_id]
      if (group === "space") return a ? [spaceOf(a.directory).key, spaceOf(a.directory).name] : ["unknown", "unknown"]
      if (group === "model") { const m = stateOf(r.agent_id)?.model ?? "unknown"; return [`${a?.platform ?? "unknown"}/${m}`, `${m} (${a?.platform ?? "unknown"})`] }
      return [r.condition, r.condition]
    }
    const usage = this.repo.listUsage({ from, to })
    const models = new Map<string, { platform: Platform; provider: string; model: string; totals: UsageTotals }>()
    const perAgent = new Map<string, UsageTotals>()
    for (const r of usage) {
      const a = agentOf(r.agent_id)
      if (!a) continue
      const id = `${a.platform}|${r.provider}|${r.model}`
      const m = models.get(id) ?? { platform: a.platform, provider: r.provider, model: r.model, totals: ZERO_USAGE }
      m.totals = add(m.totals, totalsOf(r))
      models.set(id, m)
      perAgent.set(r.agent_id, add(perAgent.get(r.agent_id) ?? ZERO_USAGE, totalsOf(r)))
    }
    const cold = new Map<string, number>()
    for (const r of rows) if (r.condition === "cold_resume") cold.set(r.agent_id, (cold.get(r.agent_id) ?? 0) + r.requests)
    const groups: GroupInput[] = this.opt.rollout === "half" ? [...perAgent].flatMap(([id, totals]) => {
      const a = agentOf(id)
      return a && !a.parent_agent_id ? [{ agent_id: id, platform: a.platform, group: optGroup(id), totals, cold_resumes: cold.get(id) ?? 0 }] : []
    }) : []
    const out = conditionsOf(rows, keyOf, groups)
    return {
      from, to, group, rows: out.rows,
      models: [...models.values()].sort((a, b) => b.totals.requests - a.totals.requests).map(m => ({
        platform: m.platform, provider: m.provider, model: m.model, requests: m.totals.requests,
        average_context: m.totals.requests ? Math.round(contextOf(m.totals) / m.totals.requests) : 0,
        output_per_request: m.totals.requests ? Math.round(m.totals.output / m.totals.requests) : 0,
        reasoning_share: m.totals.output ? Math.round((100 * m.totals.reasoning) / m.totals.output) / 100 : null,
      })),
      ...(this.opt.rollout === "half" ? { groups: out.groups } : {}),
      masp: { ...out.masp, consumed: [...perAgent.values()].reduce((t, x) => t + contextOf(x) + x.output, 0), budget_pct: this.opt.idle.budget_pct },
    }
  }

  // GET /v1/usage/held?platform= (LLD 12 §9.6): recipients on one host with a room message held longer than the notice delay.
  // LLD 14 §13.8 (amends §9.6): only messages addressed to the recipient that MASP will not deliver itself (`useHeldFilter`,
  // DispatchService.heldNotice); where to go (the session's title as the viewer may see it, the space); what the next prompt
  // re-reads when the cache has expired; whether the host ended the session (`sessionEnded`, until it is active again).
  private heldFilter: (row: { agent_id: string; subspace_id: string; ref: string | null }) => boolean = () => true
  useHeldFilter(filter: (row: { agent_id: string; subspace_id: string; ref: string | null }) => boolean): void { this.heldFilter = filter }
  private readonly ended = new Map<string, number>()
  sessionEnded(agentID: string, at: number): void { this.ended.set(agentID, at) }
  held(platform: Platform, viewer: Viewer = "owner"): HeldMessages {
    const now = this.clock()
    const by = new Map<string, { count: number; oldest_at: number }>()
    for (const h of this.repo.listHeldRoomMessages(platform, now - this.opt.heldNoticeS * 1000)) {
      if (!this.heldFilter(h)) continue
      const g = by.get(h.agent_id) ?? { count: 0, oldest_at: h.created_at }
      by.set(h.agent_id, { count: g.count + 1, oldest_at: Math.min(g.oldest_at, h.created_at) })
    }
    return { held: [...by].flatMap(([id, g]) => {
      const a = this.repo.getAgent(id)
      if (!a) return []
      const cache = this.cacheOf(a.id)
      const title = viewer === "agent" ? a.agent_title ?? a.title : a.agent_title
      const endedAt = this.ended.get(a.id)
      return [{ agent_id: a.id, agent_handle: a.handle, count: g.count, oldest_at: g.oldest_at, title: title ?? null, space: spaceOf(a.directory).name || null,
        cold_cost: !cache.warm && cache.cold_cost ? cache.cold_cost : null, ended: endedAt !== undefined && endedAt >= a.last_seen }]
    }) }
  }

  // GET /v1/agents/{id}/usage: one Agent's page. Totals, models and the series all cover `periodMs` back from now (0: all).
  agent(agent: AgentRow, periodMs: number): AgentUsage {
    const now = this.clock(), current = bucketOf(now)
    const first = this.repo.listUsage({ from: 0, to: Number.MAX_SAFE_INTEGER, agentIDs: [agent.id] })[0]?.bucket ?? current
    const from = periodMs > 0 ? bucketOf(now - periodMs) + W : first
    const inPeriod = (ids: string[]) => this.repo.listUsage({ from, to: Number.MAX_SAFE_INTEGER, agentIDs: ids })
    const own = inPeriod([agent.id])
    const models = new Map<string, UsageTotals & { provider: string; model: string }>()
    for (const r of own) {
      const key = `${r.provider}/${r.model}`
      const m = models.get(key) ?? { provider: r.provider, model: r.model, ...ZERO_USAGE }
      models.set(key, { ...m, ...add(m, totalsOf(r)) })
    }
    const byBucket = new Map<number, UsageTotals>()
    for (const r of own) byBucket.set(r.bucket, add(byBucket.get(r.bucket) ?? ZERO_USAGE, totalsOf(r)))
    const dense = (current - from) / W <= 7 * 24 * 6
    const starts = dense ? Array.from({ length: (current - from) / W + 1 }, (_, i) => from + i * W) : [...byBucket.keys()].sort((a, b) => a - b)
    const state = this.repo.getUsageState(agent.id)
    const totals = sum(own)
    const children = this.repo.listChildAgents(agent.id)
    const family = this.family(agent.id)
    const conditions = new Map<string, { condition: UsageCondition; requests: number; tokens: number }>()
    for (const r of this.repo.listUsageConditions({ from, to: Number.MAX_SAFE_INTEGER, agentIDs: [agent.id] })) {
      const c = UsageCondition.safeParse(r.condition)
      if (!c.success) continue
      const row = conditions.get(c.data) ?? { condition: c.data, requests: 0, tokens: 0 }
      row.requests += r.requests; row.tokens += r.tokens
      conditions.set(c.data, row)
    }
    return {
      ...this.label(agent),
      first_at: state?.first_at ?? null,
      last_at: state?.last_at ?? null,
      totals,
      models: [...models.values()].sort((a, b) => measureOf(b, "total") - measureOf(a, "total")),
      series: starts.map(bucket => ({ bucket, partial: bucket === current, ...(byBucket.get(bucket) ?? ZERO_USAGE) })),
      recent: state ? (JSON.parse(state.recent) as RecentSample[]).map(s => ({ at: s.at, input: s.input, cache_write: s.cache_write, cache_read: s.cache_read, output: s.output, kind: s.kind })) : [],
      last_context: state?.last_context ?? 0,
      peak_context: state?.peak_context ?? 0,
      subagents: children.map(c => ({ ...this.label(c), totals: sum(inPeriod(this.family(c.id))) })),
      with_subagents: family.length > 1 ? sum(inPeriod(family)) : totals,
      warnings: this.repo.listUsageWarnings({ agentID: agent.id, limit: 50 }).map(w => this.warning(w, agent)),
      cache: this.cacheOf(agent.id),
      conditions: [...conditions.values()].sort((a, b) => b.tokens - a.tokens),
    }
  }

  // Warnings, newest first. `platform` limits them to that host's Agents (an adapter's notice worker). A notice worker asking
  // for the unnotified ones is not given the record-only rules (model_switch, cold_resume): they raise no desktop notice.
  warnings(opts: { unnotified?: boolean; platform?: string; limit?: number }): UsageWarning[] {
    const out: UsageWarning[] = []
    for (const w of this.repo.listUsageWarnings({ unnotified: opts.unnotified, limit: opts.limit ?? 100 })) {
      if (opts.unnotified && RECORD_ONLY_RULES.includes(w.rule as UsageRule)) continue
      const agent = this.repo.getAgent(w.agent_id)
      if (!agent || (opts.platform && agent.platform !== opts.platform)) continue
      out.push(this.warning(w, agent))
    }
    return out
  }

  // Whether a host's Agents are reporting usage: Agents seen in the last day, how many of them had a request counted in it, and
  // the newest counted request of any of the host's Agents. For `masp-adapter doctor`; read-only.
  status(platform: Platform): UsageStatus {
    const now = this.clock(), window = 24 * 3_600_000
    const s = this.repo.usageStatus(platform, now - window)
    return { platform, as_of: now, window_ms: window, active_agents: s.active, reporting_agents: s.reporting, last_usage_at: s.last }
  }

  // The one-time mark that a warning's local notice was shown.
  notified(id: string, platform?: string): boolean | undefined {
    const row = this.repo.getUsageWarning(id)
    if (!row) return undefined
    if (platform && this.repo.getAgent(row.agent_id)?.platform !== platform) return undefined
    return this.repo.markUsageWarningNotified(id, this.clock())
  }

  private warning(w: UsageWarningRow, agent: AgentRow): UsageWarning {
    return { warning_id: w.id, agent_id: w.agent_id, agent_handle: agent.handle, platform: agent.platform, rule: w.rule as UsageRule, detail: JSON.parse(w.detail) as Record<string, number | string>, created_at: w.created_at, notified_at: w.notified_at }
  }
}
