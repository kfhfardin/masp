import { describe, expect, it } from "vitest"
import type { RosterView } from "@masp/shared"
import { buildSystemPart } from "../src/context.js"

const view: RosterView = {
  etag: 'W/"1"', generated_at: 0, window_min: 10, total_agents: 2,
  active: [{
    agent_id: "agt_me", handle: "@opencode-7f3a", platform: "opencode", kind: "thread", parent_handle: null, space: { key: "c:/src/app", name: "app" },
    directory: "C:/src/app", title: null, summary: null, working_on: null, working_on_ago_s: null, model: null, presence: "online", last_seen: 0, seen_ago_s: 0,
  }],
}
const tools = { read: {}, write: {} }
const user = (text: string) => ({ role: "user" as const, content: [{ type: "text", text }] })
const assistant = (text: string) => ({ role: "assistant" as const, content: [{ type: "text", text }] })

describe("buildSystemPart", () => {
  it("injects the table on a primary request and reports the latest user line as the work when it changed", () => {
    const d = buildSystemPart({ tools, messages: [user("Fix the login redirect\nmore detail"), assistant("ok"), user("now add a regression test")] }, "agt_me", view, undefined)
    expect(d.part?.type).toBe("text")
    expect(d.part?.text.split("\n")[0]).toBe('[MASP] You are @opencode-7f3a (agt_me) on OpenCode, in space "app" (C:/src/app).')
    expect(d.workingOn).toBe("now add a regression test")
    expect(buildSystemPart({ tools, messages: [user("now add a regression test")] }, "agt_me", view, "now add a regression test").workingOn).toBeUndefined()

    // Harness material folded into the user turn is not the user's work.
    const folded = { role: "user" as const, content: [{ type: "text", text: "Instructions from: C:\\repo\\AGENTS.md\n# rules…" }, { type: "text", text: "<system-reminder>\nx\n</system-reminder>" }, { type: "text", text: "ship the roster" }] }
    expect(buildSystemPart({ tools, messages: [folded] }, "agt_me", view, undefined).workingOn).toBe("ship the roster")
  })

  it("auxiliary requests (no tools) get nothing; no table means no part but still the work line; shareWork off reports nothing", () => {
    expect(buildSystemPart({ tools: {}, messages: [user("title me")] }, "agt_me", view, undefined)).toEqual({})
    const d = buildSystemPart({ tools, messages: [user("hello")] }, "agt_me", undefined, undefined)
    expect(d.part).toBeUndefined()
    expect(d.workingOn).toBe("hello")
    expect(buildSystemPart({ tools, messages: [user("hello")] }, "agt_me", view, undefined, { shareWork: false }).workingOn).toBeUndefined()
  })
})
