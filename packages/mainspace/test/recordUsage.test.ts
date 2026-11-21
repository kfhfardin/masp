import { describe, expect, it } from "vitest"
import { LOCAL_PRINCIPAL_ID, USAGE_BUCKET_MS, type RegisterRequest, type UsageSample } from "@masp/shared"
import { SqliteRepository } from "../src/db/sqlite.js"
import { Ledger } from "../src/services/ledger.js"
import { RegistryService } from "../src/services/registry.js"
import { UsageService } from "../src/services/usage.js"
import { DEFAULT_OPT_LIMITS } from "../src/config.js"

const W = USAGE_BUCKET_MS
let now = 1_800_000_000_000

function setup() {
  const repo = SqliteRepository.open(":memory:")
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "ana", 0)
  const ledger = new Ledger(repo)
  const registry = new RegistryService(repo, ledger, () => now, 600_000)
  const usage = new UsageService(repo, ledger, () => now)
  const add = (id: string, over: Partial<RegisterRequest> = {}) => registry.register({
    platform: "claude-code", host_session_id: id, handle: `@claude-${id}`, directory: "C:/src/app", host_version: "2",
    host_created_at: now - 3_600_000, host_updated_at: now, origin: "live", idempotency_key: id, ...over,
  }).body.agent_id
  const sample = (at: number, over: Partial<UsageSample> = {}): UsageSample => ({ at, provider: "anthropic", model: "claude-opus-5-5", input: 10, cache_write: 100, cache_read: 1000, output: 50, reasoning: 5, kind: "turn", ...over })
  return { repo, registry, usage, add, sample, row: (id: string) => repo.getAgent(id)! }
}

describe("UsageService.record", () => {
  it("counts a report once, only from the cursor it holds, per model and 10-minute bucket, and changes nothing about the Agent", () => {
    const { repo, usage, add, sample, row } = setup()
    const a = add("aaaa")
    const before = JSON.stringify(row(a))
    const first = { cursor: 0, next: 800, samples: [sample(now - 60_000), sample(now - 30_000, { model: "claude-haiku-5-5" })] }
    expect(usage.record(row(a), first)).toEqual({ cursor: 800 })
    // The same report again (a hook re-run, the watcher and a Stop hook reading the same lines) is refused and counts nothing.
    expect(usage.record(row(a), first)).toEqual({ conflict: 800 })
    // So is one overlapping it.
    expect(usage.record(row(a), { cursor: 400, next: 1200, samples: [sample(now - 10_000)] })).toEqual({ conflict: 800 })
    expect(usage.record(row(a), { cursor: 800, next: 1500, samples: [sample(now - 5_000)] })).toEqual({ cursor: 1500 })

    const page = usage.agent(row(a), 3_600_000)
    expect(page.totals).toEqual({ requests: 3, input: 30, cache_write: 300, cache_read: 3000, output: 150, reasoning: 15 })
    expect(page.models.map(m => [m.model, m.requests])).toEqual([["claude-opus-5-5", 2], ["claude-haiku-5-5", 1]])
    expect(page.last_context).toBe(1110)
    // Presence, titles and everything else other Agents could see stay as they were.
    expect(JSON.stringify(row(a))).toBe(before)
    expect(repo.listEvents({ since: 0, limit: 100 }).filter(e => !e.type.startsWith("agent.") && !e.type.startsWith("subspace."))).toEqual([])
  })

  it("stores late history in its own past buckets without a warning, and skips history copied from before the session", () => {
    const { usage, add, sample, row, repo } = setup()
    const a = add("bbbb", { host_created_at: now - 5 * 3_600_000 })
    const old = Array.from({ length: 12 }, (_, i) => sample(now - 4 * 3_600_000 + i * 60_000, { input: 400_000, output: 90_000, cache_read: 0 }))
    const copied = sample(now - 6 * 3_600_000)
    expect(usage.record(row(a), { cursor: 0, next: 10, samples: [copied, ...old] })).toEqual({ cursor: 10 })
    const page = usage.agent(row(a), 24 * 3_600_000)
    expect(page.totals.requests).toBe(12)
    expect(page.series.filter(b => b.requests > 0).map(b => b.bucket)).toEqual([Math.floor((now - 4 * 3_600_000) / W) * W, Math.floor((now - 4 * 3_600_000) / W) * W + W])
    expect(page.warnings).toEqual([])
    expect(repo.listUsageWarnings({ limit: 10 })).toEqual([])
  })

  it("raises a warning for the owner as a row and a ledger event, never a dispatch, and keeps the subagent apart from its thread", () => {
    const { usage, add, sample, row, repo } = setup()
    const parent = add("cccc")
    const child = add("dddd", { host_parent_session_id: "cccc" })
    expect(row(child).parent_agent_id).toBe(parent)
    // The context grows by 80k tokens over a few requests.
    const growing = [0, 1, 2, 3].map(i => sample(now - 4 * 60_000 + i * 60_000, { cache_read: 10_000 + i * 26_000 }))
    usage.record(row(parent), { cursor: 0, next: 4, samples: growing })
    usage.record(row(child), { cursor: 0, next: 1, samples: [sample(now - 1000, { output: 7 })] })
    const warnings = usage.warnings({})
    expect(warnings.map(w => [w.agent_id, w.rule])).toEqual([[parent, "context_growth"]])
    expect(repo.listEvents({ since: 0, limit: 100 }).filter(e => e.type === "usage.warning")).toHaveLength(1)
    expect(repo.listDispatches({ limit: 100 })).toEqual([])
    const page = usage.agent(row(parent), 3_600_000)
    expect(page.totals.requests).toBe(4)
    expect(page.subagents.map(s => [s.agent_id, s.totals.output])).toEqual([[child, 7]])
    expect(page.with_subagents.requests).toBe(5)
    // The notice is shown once.
    expect(usage.warnings({ unnotified: true, platform: "claude-code" })).toHaveLength(1)
    expect(usage.notified(warnings[0]!.warning_id, "codex")).toBeUndefined()
    expect(usage.notified(warnings[0]!.warning_id, "claude-code")).toBe(true)
    expect(usage.notified(warnings[0]!.warning_id)).toBe(false)
    expect(usage.warnings({ unnotified: true })).toEqual([])
  })

  // LLD 12: conditions are counted per request, a notice reaches only the thread the rule fired for, and a compaction starts the
  // per-context limits again.
  it("counts conditions, sends one optimization notice to the thread and none to a subagent, and resets after a compaction", () => {
    const { repo, registry, add, sample, row } = setup()
    const sent: [string, string][] = []
    const usage = new UsageService(repo, new Ledger(repo), () => now, undefined, { ...DEFAULT_OPT_LIMITS, rollout: "all" })
    usage.sendNoticesTo({ create: (id, _text, rule) => { sent.push([id, rule]) } })
    const thread = add("eeee")
    const child = add("ffff", { host_parent_session_id: "eeee" })
    const quick = (n: number) => Array.from({ length: n }, (_, i) => sample(now - (n - i) * 5_000, { cache_read: 150_000, cache_write: 200, input: 10 }))
    usage.record(row(thread), { cursor: 0, next: 1, samples: quick(20) })
    usage.record(row(child), { cursor: 0, next: 1, samples: quick(20) })
    expect(sent).toEqual([[thread, "small_steps"]])
    const page = usage.agent(row(thread), 3_600_000)
    expect(page.conditions?.find(c => c.condition === "small_steps")).toEqual({ condition: "small_steps", requests: 1, tokens: 150_000 })
    expect(page.conditions?.find(c => c.condition === "large_context")?.requests).toBe(20)
    expect(usage.warnings({}).filter(w => w.rule === "small_steps").map(w => w.agent_id).sort()).toEqual([thread, child].sort())
    // The same rule in the same context sends nothing more; after a compaction the per-context count starts again.
    now += 31 * 60_000
    usage.record(row(thread), { cursor: 1, next: 2, samples: quick(20) })
    expect(sent).toHaveLength(1)
    usage.compacted(thread)
    expect(JSON.parse(repo.getUsageState(thread)!.opt!)).toMatchObject({ compactions: 1, since: 0, notices: { count: 0, rules: [] } })
    expect(registry.get(thread)).toBeDefined()
    // One report larger than the newest-20 window (a first pass over a long transcript) counts every one of its requests.
    const long = add("gggg")
    usage.record(row(long), { cursor: 0, next: 1, samples: quick(60) })
    const counted = usage.agent(row(long), 3_600_000).conditions
    expect(counted?.find(c => c.condition === "large_context")?.requests).toBe(60)
    expect(counted?.find(c => c.condition === "small_steps")?.requests).toBe(41)
  })

  // A host that records its compaction request (OpenCode) also reports the compaction as activity. One compaction, one record,
  // whichever arrives first; the context afterwards is unknown (0), never the size the compaction read; the window is learned.
  it("keeps one record of a compaction the host both recorded and reported, in either order", () => {
    const { repo, usage, add, sample, row } = setup()
    const recent = (id: string) => (JSON.parse(repo.getUsageState(id)!.recent) as { kind: string; cache_read: number }[]).filter(s => s.kind === "compaction")
    const first = add("cmp1"), second = add("cmp2")
    const turn = sample(now - 60_000, { cache_read: 600_000 }), compaction = sample(now - 5_000, { cache_read: 610_000, kind: "compaction" })
    usage.record(row(first), { cursor: 0, next: 1, samples: [turn, compaction] })
    usage.compacted(first)
    usage.record(row(second), { cursor: 0, next: 1, samples: [turn] })
    usage.compacted(second)
    usage.record(row(second), { cursor: 1, next: 2, samples: [compaction] })
    for (const id of [first, second]) {
      expect(recent(id).map(s => s.cache_read), id).toEqual([610_000])
      expect(repo.getUsageState(id)!.last_context, id).toBe(0)
      expect(repo.getUsageState(id)!.context_window, id).toBeGreaterThanOrEqual(600_000)
    }
  })
})
