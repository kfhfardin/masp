import { describe, expect, it } from "vitest"
import type { RosterView } from "@masp/shared"
import { buildSystemPart } from "../src/context.js"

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
