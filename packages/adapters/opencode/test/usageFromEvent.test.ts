import { describe, expect, it } from "vitest"
import { usageFromEvent } from "../src/usage.js"

// Event shapes from @opencode/client 2.2.0's generated types (SessionStepEnded, SessionCompactionEnded).
const step = (tokens: object, over: object = {}) => ({ id: "evt", created: 1_794_650_400_000, type: "session.step.ended", durable: { aggregateID: "ses_1", seq: 41, version: 1 }, data: { sessionID: "ses_1", assistantMessageID: "msg_1", finish: "stop", cost: 0.42, tokens }, ...over })
const model = { providerID: "anthropic", id: "claude-opus-5-5" }

describe("usageFromEvent", () => {
  it("one step's tokens in MASP's four classes, with reasoning counted inside output and OpenCode's cost ignored", () => {
    expect(usageFromEvent(step({ input: 12, output: 300, reasoning: 40, cache: { read: 50_000, write: 1_200 } }), model)).toEqual({
      seq: 41,
      sample: { at: 1_794_650_400_000, provider: "anthropic", model: "claude-opus-5-5", input: 12, cache_write: 1_200, cache_read: 50_000, output: 340, reasoning: 40, kind: "turn" },
    })
  })

  it("marks the compaction request, falls back to the event time without a sequence, and skips what carries no tokens", () => {
    const compaction = { type: "session.compaction.ended", created: 5, data: { sessionID: "ses_1", reason: "auto", text: "summary", tokens: { input: 9_000, output: 500, reasoning: 0, cache: { read: 0, write: 0 } } } }
    expect(usageFromEvent(compaction, undefined)).toMatchObject({ seq: 5, sample: { kind: "compaction", provider: "unknown", model: "unknown", input: 9_000, output: 500 } })
    expect(usageFromEvent(step({ input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }), model)).toBeUndefined()
    expect(usageFromEvent(step(undefined as unknown as object), model)).toBeUndefined()
    expect(usageFromEvent({ type: "session.idle", data: {} }, model)).toBeUndefined()
    expect(usageFromEvent(step({ input: -3, output: "x", cache: {} }), model)).toBeUndefined()
  })
})
