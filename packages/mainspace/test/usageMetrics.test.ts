import { describe, expect, it } from "vitest"
import { USAGE_BUCKET_MS, ZERO_USAGE, type UsageTotals } from "@masp/shared"
import { usageMetrics, type MetricsRow } from "../src/services/usage.js"

const W = USAGE_BUCKET_MS
const current = 1_800_000_000_000 - (1_800_000_000_000 % W)
const t = (over: Partial<UsageTotals>): UsageTotals => ({ ...ZERO_USAGE, requests: 1, ...over })
const at = (agent_id: string, back: number, totals: UsageTotals): MetricsRow => ({ agent_id, bucket: current - back * W, totals })

describe("usageMetrics", () => {
  it("ranks the top ten by the chosen measure and the growth by the newest complete bucket against the Agent's own average", () => {
    const rows: MetricsRow[] = [
      // big: large and steady.
      ...[5, 4, 3, 2, 1].map(b => at("big", b, t({ input: 500_000, output: 10_000 }))),
      // fast: small, then sped up in the newest complete bucket.
      at("fast", 5, t({ input: 10_000 })), at("fast", 3, t({ input: 10_000 })), at("fast", 1, t({ input: 400_000, output: 1_000 })),
      // open: only the bucket still running; it is drawn as partial and not judged as growth.
      at("open", 0, t({ input: 900_000 })),
      // two rows of one bucket (two models) add up.
      at("big", 1, t({ cache_read: 1 })),
    ]
    const m = usageMetrics(rows, current, 6, "uncached")
    expect(m.top.map(a => a.agent_id)).toEqual(["big", "open", "fast"])
    expect(m.top[0]!.totals).toMatchObject({ requests: 6, input: 2_500_000, cache_read: 1 })
    expect(m.growth.map(a => a.agent_id)).toEqual(["fast"])                    // big is large but not faster than before
    const fast = m.growth[0]!
    expect(fast).toMatchObject({ latest: 400_000, average: 5_000, growth: 395_000 })
    expect(fast.series.map(s => s.bucket)).toEqual([5, 4, 3, 2, 1, 0].map(b => current - b * W))
    expect(fast.series.map(s => s.value)).toEqual([10_000, 0, 10_000, 0, 400_000, 0])
    expect(fast.series.at(-1)!.partial).toBe(true)
    expect(m.totals.input).toBe(2_500_000 + 420_000 + 900_000)
    // Another measure ranks differently.
    expect(usageMetrics(rows, current, 6, "output").top.map(a => a.agent_id)).toEqual(["big", "fast"])
  })

  it("keeps ten of each", () => {
    const rows = Array.from({ length: 14 }, (_, i) => at(`agt_${String(i).padStart(2, "0")}`, 1, t({ output: 1000 + i })))
    const m = usageMetrics(rows, current, 6, "output")
    expect(m.top).toHaveLength(10)
    expect(m.top[0]!.agent_id).toBe("agt_13")
    expect(m.growth).toHaveLength(10)
  })
})
