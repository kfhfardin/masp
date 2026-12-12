import { expect, it } from "vitest"
import { claudeSent } from "../src/port/worker.js"

// LLD 16 §7.6: whether the sender session of a live wake delivered the order, read from its stream of events. Pure.
const result = JSON.stringify({ type: "result", result: "", usage: { input_tokens: 4, cache_creation_input_tokens: 300, cache_read_input_tokens: 10000, output_tokens: 60 } })
const NL = String.fromCharCode(10)
const tool = (part: Record<string, unknown>) => JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", ...part }] } })

it("takes a tool result with no error as sent, and counts every input token the session read", () => {
  expect(claudeSent(["not json", tool({ content: "Message sent to the session" }), result].join(NL))).toEqual({ sent: true, input_tokens: 10304, output_tokens: 60 })
})

it("takes an error, an unreachable recipient, or no tool call at all as not sent", () => {
  expect(claudeSent([tool({ is_error: true, content: "boom" }), result].join(NL)).sent).toBe(false)
  expect(claudeSent([tool({ content: "No agent named 'uds:x' is reachable" }), result].join(NL)).sent).toBe(false)
  expect(claudeSent(result)).toEqual({ sent: false, input_tokens: 10304, output_tokens: 60 })
})
