import { expect, it } from "vitest"
import { planHeldNotices } from "../src/notify/held.js"

const now = 1_800_000_000_000

// LLD 12 §9.6 (owner, 2026-12-26): one notice for every host together, at most once per 30 minutes, with metadata only.
it("shows one notice for every due recipient, at most once per 30 minutes", () => {
  const held = [
    { agent_id: "agt_1", agent_handle: "@codex-1", count: 3, oldest_at: now - 300_000, platform: "codex" as const },
    { agent_id: "agt_2", agent_handle: "@claude-2", count: 1, oldest_at: now - 200_000, platform: "claude-code" as const },
    { agent_id: "agt_3", agent_handle: "@opencode-3", count: 2, oldest_at: now - 200_000, platform: "opencode" as const },
    { agent_id: "agt_4", agent_handle: "@claude-4", count: 1, oldest_at: now - 200_000, platform: "claude-code" as const },
  ]
  const first = planHeldNotices(held, { agt_old: now - 3_600_000 }, now)
  expect(first.notices).toEqual([{ title: "MASP room messages waiting", body: "7 room messages are waiting for 4 agents: @codex-1 (Codex), @claude-2 (Claude Code), @opencode-3 (OpenCode) and 1 more. A prompt in each session delivers its messages." }])
  expect(first.shown).toEqual({ "@last": now, agt_1: now, agt_2: now, agt_3: now, agt_4: now })
  // A recipient that is new within the 30 minutes waits for the next notice, and is named then.
  const later = [...held, { agent_id: "agt_5", agent_handle: "@codex-5", count: 1, oldest_at: now, platform: "codex" as const }]
  expect(planHeldNotices(later, first.shown, now + 60_000).notices).toEqual([])
  const next = planHeldNotices(later.slice(3), planHeldNotices(later, first.shown, now + 60_000).shown, now + 31 * 60_000)
  expect(next.notices[0]!.body).toBe("2 room messages are waiting for 2 agents: @claude-4 (Claude Code) and @codex-5 (Codex). A prompt in each session delivers its messages.")
})

// LLD 14 §13.8: one recipient alone: where to go, what the next prompt re-reads when the cache has expired, and once only after
// the host ended the session.
it("names the host, title and space, states the cold cost, and shows an ended session once until it resumes", () => {
  const ended = [{ agent_id: "agt_1", agent_handle: "@claude-1", count: 1, oldest_at: now - 300_000, title: "LLD 14 review", space: "masp", cold_cost: 401_500, ended: true, platform: "claude-code" as const }]
  const first = planHeldNotices(ended, { "@last": now - 60_000 }, now)                 // an ended session is told at once
  expect(first.notices[0]!.body).toBe("1 room message is waiting for @claude-1 (Claude Code · \"LLD 14 review\" in masp). Any prompt there delivers it. Its cache has expired, so the next prompt re-reads 402k tokens.")
  const after = planHeldNotices(ended, first.shown, now + 3 * 60 * 60_000)
  expect(after.notices).toEqual([])
  const again = planHeldNotices([{ ...ended[0]!, ended: false, cold_cost: null }], after.shown, now + 3 * 60 * 60_000)
  expect(again.notices[0]!.body).toBe("1 room message is waiting for @claude-1 (Claude Code · \"LLD 14 review\" in masp). Any prompt there delivers it.")
})
