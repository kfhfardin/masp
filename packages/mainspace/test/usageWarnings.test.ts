import { describe, expect, it } from "vitest"
import { USAGE_BUCKET_MS } from "@masp/shared"
import { DEFAULT_USAGE_LIMITS } from "../src/config.js"
import { usageWarnings, type BucketTotals, type RecentSample } from "../src/services/usage.js"

const W = USAGE_BUCKET_MS
const now = 1_800_000_000_000 + 3 * 60_000          // three minutes into a bucket
const current = Math.floor(now / W) * W
const req = (minutesAgo: number, over: Partial<RecentSample> = {}): RecentSample => ({ at: now - minutesAgo * 60_000, input: 5, cache_write: 200, cache_read: 50_000, output: 400, kind: "turn", ...over })
const bucket = (back: number, uncached: number, output: number, requests = 4): BucketTotals => ({ bucket: current - back * W, uncached, output, requests })
const rules = (recent: RecentSample[], buckets: BucketTotals[] = [], warned: Record<string, number> = {}) => usageWarnings(recent, buckets, DEFAULT_USAGE_LIMITS, now, warned).map(f => f.rule)

describe("usageWarnings", () => {
  it("consumption_acceleration: the newest complete bucket against the Agent's own pace, above a floor", () => {
    const steady = [bucket(4, 100_000, 20_000), bucket(3, 100_000, 20_000), bucket(2, 100_000, 20_000)]
    expect(rules([], [...steady, bucket(1, 900_000, 20_000)])).toEqual(["consumption_acceleration"])
    expect(usageWarnings([], [...steady, bucket(1, 900_000, 20_000)], DEFAULT_USAGE_LIMITS, now, {})[0]!.detail).toMatchObject({ measure: "uncached", latest: 900_000, average: 100_000 })
    expect(usageWarnings([], [...steady, bucket(1, 100_000, 90_000)], DEFAULT_USAGE_LIMITS, now, {}).map(f => f.detail.measure)).toEqual(["output"])
    expect(rules([], [bucket(4, 10_000, 2_000), bucket(3, 10_000, 2_000), bucket(1, 150_000, 2_000)])).toEqual([])   // fast, but under the floor
    expect(rules([], [bucket(3, 100_000, 20_000), bucket(1, 900_000, 20_000)])).toEqual([])   // one earlier bucket is not a pace
    expect(rules([], [...steady, bucket(1, 250_000, 20_000)])).toEqual([])            // 2.5 times: not three
    expect(rules([], [...steady, bucket(0, 900_000, 20_000)])).toEqual([])            // the open bucket is not judged yet
    expect(rules([], [...steady, bucket(1, 900_000, 20_000)], { consumption_acceleration: now - 10 * 60_000 })).toEqual([])   // once in 30 minutes
  })

  it("context_growth: the prompt grew more than the limit over the newest requests since a compaction", () => {
    const grow = [0, 1, 2, 3, 4].map(i => req(10 - i, { cache_read: 20_000 + i * 20_000 }))
    expect(rules(grow)).toEqual(["context_growth"])
    expect(rules(grow.map(s => ({ ...s, cache_read: s.cache_read / 2 })))).toEqual([])
    // A compaction resets the run: only the requests after it are judged.
    expect(rules([...grow.slice(0, 4), req(5, { kind: "compaction", cache_read: 2_000 }), req(4, { cache_read: 5_000 }), req(3, { cache_read: 9_000 })])).toEqual([])
    // History older than 30 minutes is not judged.
    expect(rules(grow.map(s => ({ ...s, at: s.at - 3_600_000 })))).toEqual([])
  })

  it("cache_miss: twice, the cache stopped serving a prompt that did not shrink, after it had been working", () => {
    const working = [req(9), req(8)]
    const missed = [req(7, { cache_read: 0, input: 51_000 }), req(6, { cache_read: 0, input: 52_000 })]
    expect(rules([...working, ...missed])).toEqual(["cache_miss"])
    expect(rules([...working, missed[0]!])).toEqual([])                            // once may be a cache that expired
    expect(rules(missed.concat([req(5, { cache_read: 0, input: 53_000 })]))).toEqual([])   // a provider that never caches
    expect(rules([req(30, { at: now - 29 * 60_000 }), req(20, { cache_read: 0, input: 51_000 }), req(10, { cache_read: 0, input: 52_000 })])).toEqual([])   // over five minutes apart: an expired cache
    expect(rules([...working, ...missed], [], { cache_miss: now - 60_000 })).toEqual([])
  })
})
