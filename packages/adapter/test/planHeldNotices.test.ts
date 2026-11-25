import { expect, it } from "vitest"
import { planHeldNotices } from "../src/notify/held.js"

// LLD 12 §9.6: one notice per recipient per 30 minutes, with metadata only.
it("notifies each recipient once per 30 minutes with metadata only", () => {
  const now = 1_800_000_000_000
  const held = [{ agent_id: "agt_1", agent_handle: "@codex-1", count: 3, oldest_at: now - 300_000 }, { agent_id: "agt_2", agent_handle: "@claude-2", count: 1, oldest_at: now - 200_000 }]
  const first = planHeldNotices(held, { agt_2: now - 60_000, agt_old: now - 3_600_000 }, now)
  expect(first.notices).toEqual([{ agent_id: "agt_1", title: "MASP room messages waiting", body: "3 room messages are waiting for @codex-1. Any prompt there delivers them." }])
  expect(first.shown).toEqual({ agt_1: now, agt_2: now - 60_000 })
  expect(planHeldNotices(held, first.shown, now + 60_000).notices).toEqual([])
  expect(planHeldNotices(held, first.shown, now + 31 * 60_000).notices.map(n => n.agent_id)).toEqual(["agt_1", "agt_2"])
})

// LLD 14 §13.8: where to go, what the next prompt re-reads when the cache has expired, and once only after the host ended it.
it("names the host, title and space, states the cold cost, and shows an ended session once until it resumes", () => {
  const now = 1_800_000_000_000
  const ended = [{ agent_id: "agt_1", agent_handle: "@claude-1", count: 1, oldest_at: now - 300_000, title: "LLD 14 review", space: "masp", cold_cost: 401_500, ended: true }]
  const first = planHeldNotices(ended, {}, now, "claude-code")
  expect(first.notices[0]!.body).toBe("1 room message is waiting for @claude-1 (Claude Code · \"LLD 14 review\" in masp). Any prompt there delivers it. Its cache has expired, so the next prompt re-reads 402k tokens.")
  expect(planHeldNotices(ended, first.shown, now + 3 * 60 * 60_000, "claude-code").notices).toEqual([])
  const resumed = [{ ...ended[0]!, ended: false, cold_cost: null }]
  const again = planHeldNotices(resumed, planHeldNotices(ended, first.shown, now + 3 * 60 * 60_000).shown, now + 3 * 60 * 60_000, "claude-code")
  expect(again.notices[0]!.body).toBe("1 room message is waiting for @claude-1 (Claude Code · \"LLD 14 review\" in masp). Any prompt there delivers it.")
})
