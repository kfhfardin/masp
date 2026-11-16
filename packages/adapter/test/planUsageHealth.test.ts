import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import type { UsageStatus } from "@masp/shared"
import { planUsageHealth, replacedRecords } from "../src/install/usage-health.js"

const status = (active: number, reporting: number, last: number | null = null): UsageStatus =>
  ({ platform: "claude-code", as_of: 1_800_000_000_000, window_ms: 86_400_000, active_agents: active, reporting_agents: reporting, last_usage_at: last })

describe("planUsageHealth", () => {
  it("names a host whose active sessions reported no usage in a day, and stays quiet otherwise", () => {
    expect(planUsageHealth(status(3, 2, 5), [])).toEqual({ status: "reporting", active_agents: 3, reporting_agents: 2, last_usage_at: 5 })
    expect(planUsageHealth(status(0, 0), [])).toEqual({ status: "idle", active_agents: 0, reporting_agents: 0, last_usage_at: null })
    const silent = planUsageHealth(status(4, 0, 7), [])
    expect(silent).toMatchObject({ status: "silent", active_agents: 4, reporting_agents: 0, last_usage_at: 7 })
    expect(silent.note).toContain("4 session(s) were active in the last day and none reported token usage")
    expect(planUsageHealth(undefined, [])).toEqual({ status: "unavailable" })
  })

  it("lists records the host replaced, whatever the status, from the adapters' cursor files", () => {
    const data = mkdtempSync(join(tmpdir(), "masp-health-"))
    try {
      mkdirSync(join(data, "claude-code", "usage"), { recursive: true })
      writeFileSync(join(data, "claude-code", "usage", encodeURIComponent("ses-1") + ".json"), JSON.stringify({ cursor: 900, replaced: { at: 11, size: 40, path: "C:/t/ses-1.jsonl" } }))
      writeFileSync(join(data, "claude-code", "usage", "ses-2.json"), JSON.stringify({ cursor: 50 }))
      mkdirSync(join(data, "codex", "threads", "store", "thread-1", "usage"), { recursive: true })
      writeFileSync(join(data, "codex", "threads", "store", "thread-1", "usage", "rollout.json"), JSON.stringify({ cursor: 70, replaced: { at: 12, size: 3, path: "C:/r/rollout.jsonl" } }))
      const found = replacedRecords(data)
      expect(found).toEqual([
        { platform: "claude-code", key: "ses-1", path: "C:/t/ses-1.jsonl", at: 11, size: 40, cursor: 900 },
        { platform: "codex", key: "thread-1", path: "C:/r/rollout.jsonl", at: 12, size: 3, cursor: 70 },
      ])
      const claude = planUsageHealth(status(2, 1, 9), found.filter(r => r.platform === "claude-code"))
      expect(claude).toMatchObject({ status: "reporting", replaced: [{ key: "ses-1", path: "C:/t/ses-1.jsonl", at: 11 }] })
      expect(claude.note).toContain("1 record(s) were replaced by the host")
      expect(planUsageHealth(undefined, found.filter(r => r.platform === "codex"))).toMatchObject({ status: "unavailable", replaced: [{ key: "thread-1" }] })
      expect(planUsageHealth(status(2, 0), found.filter(r => r.platform === "claude-code")).note).toMatch(/none reported token usage.*replaced by the host/)
    } finally { rmSync(data, { recursive: true, force: true }) }
  })
})
