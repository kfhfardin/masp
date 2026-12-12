import { expect, it } from "vitest"
import { claudeSent } from "../src/port/worker.js"

// LLD 16 §19.6: whether the sender session of a live wake delivered the order: one SendMessage to the channel, with the
// text unchanged, whose result is not an error. Pure.
const NL = String.fromCharCode(10)
const TO = "uds:\\.\pipe\LOCAL\cc-msg-1", TEXT = "[MASP work order]" + NL + "{\"items\":[]}"
const result = JSON.stringify({ type: "result", result: "", usage: { input_tokens: 4, cache_creation_input_tokens: 300, cache_read_input_tokens: 10000, output_tokens: 60 } })
const use = (id: string, to: string, message: string, name = "SendMessage") => JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input: { to, message } }] } })
const answer = (id: string, is_error = false) => JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error, content: "done" }] } })

it("is delivered when the one call went to the channel with the text unchanged and did not fail; tokens are all it read", () => {
  expect(claudeSent(["not json", use("t1", TO, TEXT), answer("t1"), result].join(NL), TO, TEXT)).toEqual({ sent: true, input_tokens: 10304, output_tokens: 60 })
})

it("is not delivered for another recipient, an edited text, an error, a second call, or no call", () => {
  expect(claudeSent([use("t1", "uds:other", TEXT), answer("t1"), result].join(NL), TO, TEXT).sent).toBe(false)
  expect(claudeSent([use("t1", TO, "Hi, see the room"), answer("t1"), result].join(NL), TO, TEXT).sent).toBe(false)
  expect(claudeSent([use("t1", TO, TEXT), answer("t1", true), result].join(NL), TO, TEXT).sent).toBe(false)
  expect(claudeSent([use("t1", TO, TEXT), answer("t1"), use("t2", "uds:other", TEXT), answer("t2"), result].join(NL), TO, TEXT).sent).toBe(false)
  expect(claudeSent([use("t1", TO, TEXT), result].join(NL), TO, TEXT).sent).toBe(false)
  expect(claudeSent(result, TO, TEXT)).toEqual({ sent: false, input_tokens: 10304, output_tokens: 60 })
})
