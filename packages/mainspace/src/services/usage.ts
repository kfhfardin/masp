import {
  USAGE_BUCKET_MS, ZERO_USAGE, contextOf, measureOf, spaceOf, uncachedOf, usageWarningID,
  type AgentUsage, type UsageGroup, type UsageMeasure, type UsageMetrics, type UsageReport, type UsageRows, type UsageRule,
  type UsageTotals, type UsageWarning, type Platform, type UsageStatus,
} from "@masp/shared"
import { DEFAULT_USAGE_LIMITS, type UsageLimits } from "../config.js"
import type { AgentRow, Repository, UsageWarningRow } from "../db/repository.js"
import type { Ledger } from "./ledger.js"

// LLD 11: the tokens each Agent consumed, from the samples its adapter read out of the host's own record. Everything here is
// for the owner. Nothing here writes to an Agent row, a dispatch, a room or the roster, so no Agent's conversation can change
// because of it (LLD 11 §7).

const W = USAGE_BUCKET_MS
const RECENT_MAX = 20
// A rule judges only requests this recent, so history read late raises no warning about the past.
const RULE_HORIZON_MS = 30 * 60_000
// A rule fires at most once per Agent in this time.
const REPEAT_MS = 30 * 60_000
// Samples older than the session itself (history a host copied into a forked or resumed session's record) are not counted.
const COPIED_MARGIN_MS = 60_000

export interface RecentSample { at: number; input: number; cache_write: number; cache_read: number; output: number; kind: "turn" | "compaction" }
export interface BucketTotals { bucket: number; uncached: number; output: number; requests: number }
export interface FiredRule { rule: UsageRule; detail: Record<string, number | string> }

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
  // did not shrink, came within five minutes, and the cache had been working before.
  if (due("cache_miss")) {
    let misses = 0, worked = false, uncached = 0, context = 0
    for (let i = 1; i < live.length; i++) {
      const prev = live[i - 1]!, cur = live[i]!
      worked ||= prev.cache_read > 0
      if (!worked || prev.kind !== "turn" || cur.kind !== "turn" || cur.at - prev.at >= 5 * 60_000) continue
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

export type RecordOutcome = { cursor: number } | { conflict: number }

export class UsageService {
  private cache: { key: string; at: number; value: UsageMetrics } | undefined

  constructor(
    private readonly repo: Repository,
    private readonly ledger: Ledger,
    private readonly clock: () => number = Date.now,
    private readonly limits: UsageLimits = DEFAULT_USAGE_LIMITS,
  ) {}

  agentRow(id: string): AgentRow | undefined { return this.repo.getAgent(id) }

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
      const recent = [...previous, ...accepted.map(s => ({ at: s.at, input: s.input, cache_write: s.cache_write, cache_read: s.cache_read, output: s.output, kind: s.kind }))]
        .sort((a, b) => a.at - b.at).slice(-RECENT_MAX)
      const newest = recent.at(-1)
      const warned = state ? JSON.parse(state.warned) as Record<string, number> : {}
      const ats = accepted.map(s => s.at)
      const next = {
        agent_id: agent.id, cursor: report.next,
        first_at: ats.length ? Math.min(state?.first_at ?? Infinity, ...ats) : state?.first_at ?? null,
        last_at: ats.length ? Math.max(state?.last_at ?? 0, ...ats) : state?.last_at ?? null,
        last_context: newest ? contextOf(newest) : 0,
        peak_context: Math.max(state?.peak_context ?? 0, ...accepted.map(contextOf)),
        recent: JSON.stringify(recent), warned: JSON.stringify(warned),
      }
      if (this.limits.warnings && accepted.length > 0) {
        for (const fired of usageWarnings(recent, this.bucketsOf(agent.id, now), this.limits, now, warned)) {
          const row: UsageWarningRow = { id: usageWarningID(), agent_id: agent.id, rule: fired.rule, detail: JSON.stringify(fired.detail), created_at: now, notified_at: null }
          this.repo.insertUsageWarning(row)
          this.ledger.append({ type: "usage.warning", actor: "system", subject_kind: "agent", subject_id: agent.id, now, payload: { warning_id: row.id, rule: fired.rule, ...fired.detail } })
          warned[fired.rule] = now
        }
        next.warned = JSON.stringify(warned)
      }
      this.repo.putUsageState(next)
      return { cursor: report.next }
    })
  }

  // The Agent's buckets of the last hour and the one before, summed over models.
  private bucketsOf(agentID: string, now: number): BucketTotals[] {
    const map = new Map<number, BucketTotals>()
    for (const r of this.repo.listUsage({ from: bucketOf(now) - 8 * W, to: bucketOf(now) + W, agentIDs: [agentID] })) {
      const b = map.get(r.bucket) ?? { bucket: r.bucket, uncached: 0, output: 0, requests: 0 }
      b.uncached += uncachedOf(r); b.output += r.output; b.requests += r.requests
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

  // GET /v1/agents/{id}/usage: one Agent's page. The series covers `periodMs` back from now in 10-minute buckets.
  agent(agent: AgentRow, periodMs: number): AgentUsage {
    const now = this.clock(), current = bucketOf(now)
    const all = this.repo.listUsage({ from: 0, to: Number.MAX_SAFE_INTEGER, agentIDs: [agent.id] })
    const models = new Map<string, UsageTotals & { provider: string; model: string }>()
    for (const r of all) {
      const key = `${r.provider}/${r.model}`
      const m = models.get(key) ?? { provider: r.provider, model: r.model, ...ZERO_USAGE }
      models.set(key, { ...m, ...add(m, totalsOf(r)) })
    }
    const from = periodMs > 0 ? bucketOf(now - periodMs) + W : (all[0]?.bucket ?? current)
    const byBucket = new Map<number, UsageTotals>()
    for (const r of all) if (r.bucket >= from) byBucket.set(r.bucket, add(byBucket.get(r.bucket) ?? ZERO_USAGE, totalsOf(r)))
    const dense = (current - from) / W <= 7 * 24 * 6
    const starts = dense ? Array.from({ length: (current - from) / W + 1 }, (_, i) => from + i * W) : [...byBucket.keys()].sort((a, b) => a - b)
    const state = this.repo.getUsageState(agent.id)
    const totals = sum(all)
    const children = this.repo.listChildAgents(agent.id)
    const family = this.family(agent.id)
    return {
      ...this.label(agent),
      first_at: state?.first_at ?? null,
      last_at: state?.last_at ?? null,
      totals,
      models: [...models.values()].sort((a, b) => measureOf(b, "total") - measureOf(a, "total")),
      series: starts.map(bucket => ({ bucket, partial: bucket === current, ...(byBucket.get(bucket) ?? ZERO_USAGE) })),
      recent: state ? JSON.parse(state.recent) as RecentSample[] : [],
      last_context: state?.last_context ?? 0,
      peak_context: state?.peak_context ?? 0,
      subagents: children.map(c => ({ ...this.label(c), totals: sum(this.repo.listUsage({ from: 0, to: Number.MAX_SAFE_INTEGER, agentIDs: this.family(c.id) })) })),
      with_subagents: family.length > 1 ? sum(this.repo.listUsage({ from: 0, to: Number.MAX_SAFE_INTEGER, agentIDs: family })) : totals,
      warnings: this.repo.listUsageWarnings({ agentID: agent.id, limit: 50 }).map(w => this.warning(w, agent)),
    }
  }

  // Warnings, newest first. `platform` limits them to that host's Agents (an adapter's notice worker).
  warnings(opts: { unnotified?: boolean; platform?: string; limit?: number }): UsageWarning[] {
    const out: UsageWarning[] = []
    for (const w of this.repo.listUsageWarnings({ unnotified: opts.unnotified, limit: opts.limit ?? 100 })) {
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

