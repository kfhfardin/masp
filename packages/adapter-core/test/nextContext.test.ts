import { expect, it } from "vitest"
import type { RosterView } from "@masp/shared"
import { nextContext, rebuildsContext } from "../src/roster.js"

const self = { agent_id: "agt_me", handle: "@claude-0001", platform: "claude-code", kind: "thread", parent_handle: null, space: { key: "c:/app", name: "app" }, directory: "C:/app", title: null, summary: null, model: null, presence: "online", last_seen: 0, seen_ago_s: 0 } as const
const view = (over: Partial<NonNullable<RosterView["subspaces"]>> | undefined, etag = "x"): RosterView => ({
  etag, generated_at: 0, window_min: 10, total_agents: 1, active: [self],
  ...(over ? { subspaces: { total: 0, mine: [], invited: [], ...over } } : {}),
})

it("gives the whole block once per context and nothing afterwards, whatever changes in the roster or the rooms", () => {
  const first = nextContext(undefined, view(undefined), "agt_me")
  expect(first.text).toContain("[MASP] You are @claude-0001")
  expect(first.mark).toEqual({ given: true })
  const room = { subspace_id: "sub_a", purpose: "Review", others: ["@peer"], unread: 3, secrets_waiting: ["token"], owner: false, requests_pending: 0 }
  // Roster changes, unread counts, a new invitation and a waiting secret add nothing: the last two arrive as their own frames.
  expect(nextContext(first.mark, view({ total: 1, mine: [room], invited: [{ subspace_id: "sub_b", purpose: "Join us", by: "@owner" }] }, "y"), "agt_me").text).toBeUndefined()
})

it("gives the whole block again when the context is rebuilt or a recovery digest is due", () => {
  const mark = { given: true }
  expect(nextContext(mark, view(undefined), "agt_me", { force: true }).text).toContain("[MASP] You are @claude-0001")
  const recovery = view({ self: { notes: 1, fields: [], vault: [], recovery: "[MASP recovery — your own notes]" } })
  expect(nextContext(mark, recovery, "agt_me").text).toContain("[MASP recovery — your own notes]")
  expect(rebuildsContext("startup") && rebuildsContext("clear") && rebuildsContext("fork") && rebuildsContext("compact") && rebuildsContext(undefined)).toBe(true)
  expect(rebuildsContext("resume")).toBe(false)
})
