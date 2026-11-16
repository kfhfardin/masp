import { z } from "zod"
import { Platform } from "./register.js"

// LLD 11: the model tokens each Agent consumes, as its host recorded them. Tokens only, never money. Nothing here ever
// reaches a model: the figures are for the owner (dashboard, CLI, local notice), not for any Agent.

// The resolution of the stored breakdown, the growth chart and the acceleration rule.
export const USAGE_BUCKET_MS = 10 * 60_000
// At most this many samples in one report; a host pass never produces more.
export const USAGE_BATCH_MAX = 500

const count = z.number().int().nonnegative().max(1e10)

// One model request. `input` is the uncached input only: input neither read from nor written to the cache.
export const UsageSample = z.object({
  at: z.number().int().nonnegative(),
  provider: z.string().max(64),
  model: z.string().max(128),
  input: count,
  cache_write: count,
  cache_read: count,
  output: count,                // reasoning included
  reasoning: count,             // the reasoning part of output; 0 when the host does not say
  kind: z.enum(["turn", "compaction"]).default("turn"),
})
export type UsageSample = z.infer<typeof UsageSample>

// The samples found in the host's record between `cursor` and `next` (a byte offset in a transcript or rollout file, or
// an event sequence number). MainSpace holds the cursor and accepts a report only when `cursor` is the one it holds, so a
// request is never counted twice whoever reads the record.
export const UsageReport = z.object({
  cursor: z.number().int().nonnegative(),
  next: z.number().int().nonnegative(),
  samples: z.array(UsageSample).max(USAGE_BATCH_MAX),
}).refine((r) => r.next >= r.cursor, { message: "next must not be before cursor", path: ["next"] })
export type UsageReport = z.infer<typeof UsageReport>

export const UsageReportResponse = z.object({ cursor: z.number().int().nonnegative() })
export type UsageReportResponse = z.infer<typeof UsageReportResponse>
// 409: the report did not start where MainSpace's cursor is; read again from `expected`.
export const UsageCursorConflict = z.object({ error: z.literal("USAGE_CURSOR"), expected: z.number().int().nonnegative() })

export const UsageTotals = z.object({
  requests: count,
  input: count,
  cache_write: count,
  cache_read: count,
  output: count,
  reasoning: count,
})
export type UsageTotals = z.infer<typeof UsageTotals>
export const ZERO_USAGE: UsageTotals = { requests: 0, input: 0, cache_write: 0, cache_read: 0, output: 0, reasoning: 0 }

export const UsageMeasure = z.enum(["total", "uncached", "output"])
export type UsageMeasure = z.infer<typeof UsageMeasure>

// The input the provider processed as new (uncached input and cache writes); the whole prompt; and a measure of the totals.
export const uncachedOf = (t: Pick<UsageTotals, "input" | "cache_write">): number => t.input + t.cache_write
export const contextOf = (t: Pick<UsageTotals, "input" | "cache_write" | "cache_read">): number => t.input + t.cache_write + t.cache_read
export function measureOf(t: UsageTotals, measure: UsageMeasure): number {
  return measure === "uncached" ? uncachedOf(t) : measure === "output" ? t.output : contextOf(t) + t.output
}
// Of all input, the share read from the cache; null with no input.
export const cacheHitOf = (t: UsageTotals): number | null => (contextOf(t) === 0 ? null : t.cache_read / contextOf(t))

export const UsageRule = z.enum(["consumption_acceleration", "context_growth", "cache_miss"])
export type UsageRule = z.infer<typeof UsageRule>

export const UsageWarning = z.object({
  warning_id: z.string(),
  agent_id: z.string(),
  agent_handle: z.string(),
  platform: Platform,
  rule: UsageRule,
  detail: z.record(z.union([z.number(), z.string()])),
  created_at: z.number().int(),
  notified_at: z.number().int().nullable(),
})
export type UsageWarning = z.infer<typeof UsageWarning>
export const UsageWarningList = z.object({ warnings: z.array(UsageWarning) })
export type UsageWarningList = z.infer<typeof UsageWarningList>

const AgentLabel = {
  agent_id: z.string(),
  handle: z.string(),
  title: z.string().nullable(),
  platform: Platform,
  parent_agent_id: z.string().nullable(),
}

// One 10-minute bucket of one Agent. `partial` marks the bucket still open.
export const UsageBucket = UsageTotals.extend({ bucket: z.number().int(), partial: z.boolean() })
export type UsageBucket = z.infer<typeof UsageBucket>

// GET /v1/usage/metrics: the Metrics panel in one answer (LLD 11 §10).
export const UsageMetrics = z.object({
  as_of: z.number().int(),
  period_ms: z.number().int(),
  measure: UsageMeasure,
  // The ten Agents that consumed most in the period.
  top: z.array(z.object({ ...AgentLabel, totals: UsageTotals, last_context: z.number().int() })),
  // The ten Agents whose consumption rose most: the newest complete bucket against their own average before it.
  growth: z.array(z.object({ ...AgentLabel, growth: z.number(), latest: z.number(), average: z.number(), series: z.array(z.object({ bucket: z.number().int(), value: z.number(), partial: z.boolean() })), warned_at: z.array(z.number().int()) })),
  totals: UsageTotals,
})
export type UsageMetrics = z.infer<typeof UsageMetrics>

// GET /v1/usage: totals grouped by one key over a time range.
export const UsageGroup = z.enum(["agent", "model", "platform", "space", "bucket", "hour"])
export type UsageGroup = z.infer<typeof UsageGroup>
export const UsageRows = z.object({
  from: z.number().int(),
  to: z.number().int(),
  group: UsageGroup,
  rows: z.array(UsageTotals.extend({ key: z.string(), label: z.string() })),
  totals: UsageTotals,
})
export type UsageRows = z.infer<typeof UsageRows>

// GET /v1/agents/{id}/usage: one Agent's usage page.
export const AgentUsage = z.object({
  ...AgentLabel,
  first_at: z.number().int().nullable(),
  last_at: z.number().int().nullable(),
  totals: UsageTotals,
  models: z.array(UsageTotals.extend({ provider: z.string(), model: z.string() })),
  series: z.array(UsageBucket),
  recent: z.array(z.object({ at: z.number().int(), input: count, cache_write: count, cache_read: count, output: count, kind: z.enum(["turn", "compaction"]) })),
  last_context: z.number().int(),
  peak_context: z.number().int(),
  subagents: z.array(z.object({ ...AgentLabel, totals: UsageTotals })),
  with_subagents: UsageTotals,
  warnings: z.array(UsageWarning),
})
export type AgentUsage = z.infer<typeof AgentUsage>

// GET /v1/usage/status?platform=: whether a host's Agents are reporting usage, for `masp-adapter doctor` (LLD 11 §14).
// `active_agents` were seen in the last day; `reporting_agents` are those of them with a request counted in that day.
export const UsageStatus = z.object({
  platform: Platform,
  as_of: z.number().int(),
  window_ms: z.number().int(),
  active_agents: z.number().int().nonnegative(),
  reporting_agents: z.number().int().nonnegative(),
  last_usage_at: z.number().int().nullable(),
})
export type UsageStatus = z.infer<typeof UsageStatus>
