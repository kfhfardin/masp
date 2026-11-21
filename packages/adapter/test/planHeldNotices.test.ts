import { expect, it } from "vitest"
import { planHeldNotices } from "../src/notify/held.js"

// LLD 12 §9.6: one notice per recipient per 30 minutes, with a handle and a count only.
it("notifies each recipient once per 30 minutes with metadata only", () => {
  const now = 1_800_000_000_000
  const held = [{ agent_id: "agt_1", agent_handle: "@codex-1", count: 3, oldest_at: now - 300_000 }, { agent_id: "agt_2", agent_handle: "@claude-2", count: 1, oldest_at: now - 200_000 }]
  const first = planHeldNotices(held, { agt_2: now - 60_000, agt_old: now - 3_600_000 }, now)
  expect(first.notices).toEqual([{ agent_id: "agt_1", title: "MASP room messages waiting", body: "3 room messages are waiting for @codex-1. They reach it with its next turn." }])
  expect(first.shown).toEqual({ agt_1: now, agt_2: now - 60_000 })
  expect(planHeldNotices(held, first.shown, now + 60_000).notices).toEqual([])
  expect(planHeldNotices(held, first.shown, now + 31 * 60_000).notices.map(n => n.agent_id)).toEqual(["agt_1", "agt_2"])
})
