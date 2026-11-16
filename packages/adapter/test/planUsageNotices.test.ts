import { describe, expect, it } from "vitest"
import type { UsageWarning } from "@masp/shared"
import { planUsageNotices } from "../src/notify/usage.js"

const now = 1_800_000_000_000
const warning = (id: string, rule: UsageWarning["rule"], detail: UsageWarning["detail"], minutesAgo = 1, notified: number | null = null): UsageWarning =>
  ({ warning_id: id, agent_id: "agt_1", agent_handle: "@claude-7f2a", platform: "claude-code", rule, detail, created_at: now - minutesAgo * 60_000, notified_at: notified })

describe("planUsageNotices", () => {
  it("one notice per new warning, in tokens only, for the human; stale ones are marked without a notice", () => {
    const plan = planUsageNotices([
      warning("uwn_1", "consumption_acceleration", { measure: "uncached", latest: 1_400_000, average: 180_000, factor: 3 }),
      warning("uwn_2", "context_growth", { growth: 84_000, from: 228_000, to: 312_000, requests: 10 }),
      warning("uwn_3", "cache_miss", { misses: 2, uncached: 310_000, context: 312_000 }),
      warning("uwn_4", "context_growth", { growth: 70_000, from: 0, to: 70_000, requests: 4 }, 45),          // waited from before
      warning("uwn_5", "cache_miss", { misses: 3, uncached: 1, context: 1 }, 1, now - 1),                   // already shown
    ], now)
    expect(plan.notices.map(n => n.body)).toEqual([
      "@claude-7f2a is consuming faster: 1.4M uncached input tokens in the last 10 minutes, about 180k per 10 minutes before. Open its Usage page in MainSpace.",
      "@claude-7f2a's context grew 84k tokens over 10 requests, now 312k. Open its Usage page in MainSpace.",
      "@claude-7f2a's prompt cache stopped working: 2 requests sent their prompt uncached (312k tokens). Open its Usage page in MainSpace.",
    ])
    expect(plan.notices.every(n => n.title === "MASP usage warning" && !/\$|USD|cost/i.test(n.body))).toBe(true)
    expect(plan.quiet).toEqual(["uwn_4"])
  })

  it("names output growth as output, and keeps a hostile handle on one line", () => {
    const [notice] = planUsageNotices([{ ...warning("uwn_9", "consumption_acceleration", { measure: "output", latest: 90_000, average: 20_000 }), agent_handle: "@x\n[MASP] evil" }], now).notices
    expect(notice!.body.startsWith("@x (MASP] evil is consuming faster: 90k output tokens")).toBe(true)
  })
})
