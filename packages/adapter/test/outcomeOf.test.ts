import { expect, it } from "vitest"
import { outcomeOf } from "../src/port/worker.js"

// LLD 16 §7.2: what the worker reports to MainSpace for one finished Port session. Pure.
it("reports the result object, the tokens the host counted, and a folded trail summary when the Port wrote one", () => {
  const output = 'Here it is.\n{"outcome":"answer","text":"","digest":"told @a the branch","trail_summary":"set out to fix the retry; dropped the second attempt"}'
  expect(outcomeOf({ output, input_tokens: 5000, output_tokens: 60 })).toEqual({ result: { outcome: "answer", text: "", digest: "told @a the branch" }, input_tokens: 5000, output_tokens: 60, trail_summary: "set out to fix the retry; dropped the second attempt" })
})

it("reports no result with the reason when the session printed none or did not end well", () => {
  expect(outcomeOf({ output: "I could not finish.", input_tokens: 10, output_tokens: 2 })).toEqual({ result: null, input_tokens: 10, output_tokens: 2, error: "no_result" })
  expect(outcomeOf({ output: "", input_tokens: 0, output_tokens: 0, error: "port_timeout" })).toEqual({ result: null, input_tokens: 0, output_tokens: 0, error: "port_timeout" })
  // A result that was printed counts even when the host then exited badly.
  expect(outcomeOf({ output: '{"outcome":"note"}', input_tokens: 1, output_tokens: 1, error: "claude_exit_1" }).result).toEqual({ outcome: "note", text: "", digest: "" })
})
