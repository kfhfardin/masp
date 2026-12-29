import { z } from "zod"
import { Platform } from "./register.js"

// LLD 11: the model tokens each Agent consumes, as its host recorded them. Tokens only, never money. Nothing here ever
// reaches a model: the figures are for the owner (dashboard, CLI, local notice), not for any Agent.

// The resolution of the stored breakdown, the growth chart and the acceleration rule.
export const USAGE_BUCKET_MS = 10 * 60_000
// At most this many samples in one report; a host pass never produces more.
export const USAGE_BATCH_MAX = 500

const count = z.number().int().nonnegative().max(1e10)

// What a request was. LLD 13 §8: `keepalive` and `closeout` mark the requests of turns MASP itself caused (a keep-alive, a
// close-out's checkpoint, a `Stop` checkpoint), so the report counts them apart and the added-token budget can be kept.
// `checkpoint`: the requests of a Stop checkpoint on Claude Code or Codex (LLD 13 §7.2).
// `room` (LLD 14 §13.4): a request of a turn MASP started or continued for a continuous room's message.
export const SampleKind = z.enum(["turn", "compaction", "keepalive", "closeout", "checkpoint", "room"])
export type SampleKind = z.infer<typeof SampleKind>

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
  kind: SampleKind.default("turn"),
  // LLD 12 §11.1: sent only when the host records it. The lifetime of the cache this request wrote to, and the model's window.
  cache_ttl_s: z.number().int().positive().max(86_400).optional(),
  context_window: z.number().int().positive().max(1e8).optional(),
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

// LLD 11 §8 and LLD 12 §6. `model_switch` and `cold_resume` record what already happened; they raise no notice.
export const UsageRule = z.enum([
  "consumption_acceleration", "context_growth", "cache_miss",
  "large_context", "small_steps", "fan_out", "model_switch", "cold_resume", "cache_expiring", "partial_cache", "output_heavy",
  // LLD 13 §7.2 Codex step 5: the user stopped for longer than the warm window and nothing compacted the large conversation.
  "long_stop",
  // LLD 14 §13.4: an Agent's continuous-room turns reached its 24-hour budget (warned, goes on), or twice it (its room messages
  // no longer start turns until the window moves on or its user starts one).
  "room_budget", "room_budget_held",
])
export type UsageRule = z.infer<typeof UsageRule>
// The rules whose warning is only a record for the report and the usage page: no desktop notice.
export const RECORD_ONLY_RULES: readonly UsageRule[] = ["model_switch", "cold_resume"]

// LLD 12 §12.1: what a request counted under while a condition held. Exact sums of recorded tokens, never an estimate.
// LLD 13 §8: `keepalive`, `closeout` and `checkpoint` count MASP's own requests; `pause_return` and `pause_late` count the first request
// after a pause long enough for a keep-alive, by whether it came inside the warm window. Their share is how often returns
// inside the window happen (§5.1), measured from recorded requests only.
// LLD 17 §13: what the registry of rules and skills adds to contexts, so its cost is measured and not assumed. Each counts
// the text MASP put in front of a model, as about four characters a token: the rules for everything and the skill index
// of a new context, a rule's text at its case, a call held back for a rule, a pointer to a section, a section read (served
// or injected), the rules a served section cites, a call held back for a required section, a conflict's line, a task's answer
// (its rules and its skill cards; one request each time a task is stated) and the line that asks for a task once (§8.1).
// LLD 17 §7.8 adds a skill served whole, the cards after a compaction, a report and the line that asks for one.
export const REGISTRY_CONDITIONS = ["rule_always", "rule_trigger", "rule_enforce", "skill_index", "skill_hint", "skill_read", "skill_cite", "skill_block", "registry_conflict", "task_find", "task_nudge", "skill_whole", "skill_resume", "skill_report", "skill_remind"] as const
export const UsageCondition = z.enum(["large_context", "small_steps", "partial_cache", "cold_resume", "model_switch", "output_heavy", "keepalive", "closeout", "checkpoint", "pause_return", "pause_late", "room", "port", "port_trail", "port_wake", "work_order", "item_status", "board_auto", "board_post", "board_read", "board_say", ...REGISTRY_CONDITIONS])
export type UsageCondition = z.infer<typeof UsageCondition>
// The conditions that count MASP's own requests: the added tokens of the budget (LLD 13 §5.2).
export const ADDED_CONDITIONS: readonly UsageCondition[] = ["keepalive", "closeout", "checkpoint"]
// Everything MASP itself spends, as it is recorded: its own requests, its Ports, the turns it wakes by resuming a session,
// work orders and the board. LLD 16 §7.6 holds the extreme wake against this.
export const MASP_CONDITIONS: readonly UsageCondition[] = [...ADDED_CONDITIONS, "port", "port_wake", "work_order", "board_read", "board_say", ...REGISTRY_CONDITIONS]

// GET /v1/usage/conditions (LLD 12 §12.3).
export const UsageConditionGroup = z.enum(["agent", "condition", "model", "space"])
export type UsageConditionGroup = z.infer<typeof UsageConditionGroup>
export const UsageConditions = z.object({
  from: z.number().int(),
  to: z.number().int(),
  group: UsageConditionGroup,
  rows: z.array(z.object({ key: z.string(), label: z.string(), condition: UsageCondition, requests: count, tokens: count })),
  // §12.2: per model and host, so the owner sees output and the reasoning share. No advice.
  models: z.array(z.object({ platform: Platform, provider: z.string(), model: z.string(), requests: count, average_context: count, output_per_request: count, reasoning_share: z.number().nullable() })),
  // §14: the two rollout groups compared, per host; absent when no rollout is running.
  groups: z.array(z.object({ platform: Platform, group: z.number().int(), agents: count, requests: count, reread_per_new: z.number().nullable(), average_context: count, output_per_request: count, cold_resumes: count })).optional(),
  // LLD 13 §8: over the period, the tokens of MASP's own requests against everything consumed (the budget's share, §5.2), and
  // the pauses after which the user came back inside the warm window or after it. Exact sums of recorded tokens.
  masp: z.object({ added: count, consumed: count, budget_pct: z.number().nonnegative(), returns: count, late: count }).optional(),
})
export type UsageConditions = z.infer<typeof UsageConditions>

// GET /v1/agents/{id}/cache (LLD 12 §9.1): derived, never stored. `cold_cost` is the context a cold request would rewrite.
export const AgentCache = z.object({
  warm: z.boolean(),
  warm_until: z.number().int().nullable(),
  ttl_s: z.number().int(),
  cold_cost: z.number().int().nullable(),
  // LLD 14 §13.8 rule 3: the lifetime is the host's own record (Claude Code per request; Codex and OpenCode LLD 12's measured
  // value), not the default for a host that records it and has not yet.
  ttl_stated: z.boolean().optional(),
})
export type AgentCache = z.infer<typeof AgentCache>

// LLD 13 §5. The settings of the idle plan, held by MainSpace and given to every adapter, so every host plans alike.
export const IdleSettings = z.object({
  window_s: z.number().int().positive(),          // MASP_WARM_WINDOW_S
  margin_s: z.number().int().positive(),          // MASP_KEEPALIVE_MARGIN_S
  min_context: z.number().int().nonnegative(),    // MASP_IDLE_MIN_CONTEXT
  keepalive: z.boolean(),                         // MASP_KEEPALIVE
  closeout: z.boolean(),                          // MASP_CLOSEOUT
  checkpoint: z.boolean(),                        // MASP_CHECKPOINT
  budget_pct: z.number().nonnegative().max(100),  // MASP_ADDED_BUDGET_PCT
})
export type IdleSettings = z.infer<typeof IdleSettings>

// GET /v1/agents/{id}/idle (LLD 13 §5): what an adapter needs to plan one Agent's idle period. The owner, or the adapter
// credential of the Agent's own host; never an Agent. Tokens only. `returns` and `late` are the Agent's own counts of
// requests after a pause, inside and after the window; `host_returns` and `host_late` the same for its host.
export const AgentIdle = z.object({
  // What the newest request was: after a compaction or a request MASP caused, the session is not eligible again (A1c).
  last_kind: SampleKind,
  cache: AgentCache,
  context: count,
  window: count,
  floor: count,
  subagent: z.boolean(),
  consumed: count,
  added: count,
  returns: count,
  late: count,
  host_returns: count,
  host_late: count,
  weights: z.object({ read: z.number(), write: z.number(), output: z.number() }).nullable(),
  settings: IdleSettings,
})
export type AgentIdle = z.infer<typeof AgentIdle>

// POST /v1/agents/{id}/idle (LLD 13 §9): one idle action and how it ended, for the ledger. The adapter only; no content.
export const IdleAction = z.object({
  action: z.enum(["keepalive", "closeout", "checkpoint"]),
  outcome: z.enum(["done", "skipped", "aborted", "failed"]),
  reason: z.string().max(40).regex(/^[a-z_]+$/).optional(),
})
export type IdleAction = z.infer<typeof IdleAction>

// GET /v1/usage/held?platform= (LLD 12 §9.6): recipients on one host with a room message held longer than the notice delay.
// Metadata only: a handle and a count, never room content.
// LLD 14 §13.8 (amends §9.6): only messages addressed to the Agent that MASP will not deliver itself; where to go (the host, the
// session's title as the caller may see it, the space); the context a prompt would re-read when the cache has expired; and
// whether the host ended the session (the notice is then shown once).
export const HeldMessages = z.object({ held: z.array(z.object({
  agent_id: z.string(), agent_handle: z.string(), count: count, oldest_at: z.number().int(),
  title: z.string().nullable().optional(), space: z.string().nullable().optional(), cold_cost: z.number().int().nullable().optional(), ended: z.boolean().optional(),
})) })
export type HeldMessages = z.infer<typeof HeldMessages>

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
  recent: z.array(z.object({ at: z.number().int(), input: count, cache_write: count, cache_read: count, output: count, kind: SampleKind })),
  last_context: z.number().int(),
  peak_context: z.number().int(),
  subagents: z.array(z.object({ ...AgentLabel, totals: UsageTotals })),
  with_subagents: UsageTotals,
  warnings: z.array(UsageWarning),
  // LLD 12 §12.4: the cache line and the conditions of the period.
  cache: AgentCache.optional(),
  conditions: z.array(z.object({ condition: UsageCondition, requests: count, tokens: count })).optional(),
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
