import { describe, expect, it } from "vitest"
import type { RosterView } from "@masp/shared"
import { buildSystemPart, repeatAnchor } from "../src/context.js"

const view: RosterView = {
  etag: 'W/"1"', generated_at: 0, window_min: 10, total_agents: 2,
  active: [{
    agent_id: "agt_me", handle: "@opencode-7f3a", platform: "opencode", kind: "thread", parent_handle: null, space: { key: "c:/src/app", name: "app" },
    directory: "C:/src/app", title: null, summary: null, model: null, presence: "online", last_seen: 0, seen_ago_s: 0,
  }],
}
const tools = { read: {}, write: {} }
const user = (text: string) => ({ role: "user" as const, content: [{ type: "text", text }] })
const assistant = (text: string) => ({ role: "assistant" as const, content: [{ type: "text", text }] })

describe("buildSystemPart", () => {
  it("injects the table on a primary request and never reports the user's words", () => {
    const d = buildSystemPart({ tools, messages: [user("Fix the login redirect\nmore detail"), assistant("ok"), user("now add a regression test")] }, "agt_me", view)
    expect(d.part?.type).toBe("text")
    expect(d.part?.text.split("\n")[0]).toBe('[MASP] You are @opencode-7f3a (agt_me) on OpenCode, in space "app" (C:/src/app).')
    expect(Object.keys(d)).toEqual(["part"])
    expect(d.part?.text).not.toContain("regression test")
  })

  it("auxiliary requests (no tools) get nothing; no table means no part", () => {
    expect(buildSystemPart({ tools: {}, messages: [user("title me")] }, "agt_me", view)).toEqual({})
    expect(buildSystemPart({ tools, messages: [user("hello")] }, "agt_me", undefined)).toEqual({})
  })
})

// The block repeated on the turn that first carried it (the host's compaction and generate requests are built without the
// context hook): the same bytes on the same turn, once, and nothing when the request does not reach that turn.
describe("repeatAnchor", () => {
  const user = (text: string) => ({ role: "user", content: [{ type: "text", text }] })
  it("puts the anchor text on its user turn, once, and reports a request that does not reach it", () => {
    const messages = [user("first"), { role: "assistant", content: [] }, user("second")]
    expect(repeatAnchor(messages as never, { turn: 1, text: "[MASP] block" })).toBe(true)
    expect(repeatAnchor(messages as never, { turn: 1, text: "[MASP] block" })).toBe(true)
    expect(messages[0]!.content).toEqual([{ type: "text", text: "first" }, { type: "text", text: "[MASP] block" }])
    expect(messages[2]!.content).toEqual([{ type: "text", text: "second" }])
    expect(repeatAnchor(messages as never, { turn: 3, text: "[MASP] block" })).toBe(false)
  })
})
