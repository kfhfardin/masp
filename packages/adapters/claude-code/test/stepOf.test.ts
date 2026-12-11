import { expect, it } from "vitest"
import { stepOf, textsFrom } from "../src/steps.js"

// LLD 16 §7.3: one finished Claude Code tool call as a step of the trail, and the text the model wrote. Pure.
it("keeps the kind, the path or the start of the command, and whether it failed; never the output", () => {
  expect(stepOf({ tool_name: "Edit", tool_input: { file_path: "src/retry.ts", old_string: "secret-old", new_string: "secret-new" }, tool_response: { success: true } })).toEqual({ kind: "edit", target: "src/retry.ts" })
  expect(stepOf({ tool_name: "Bash", tool_input: { command: "npm test -- retry" }, tool_response: { exit_code: 1, stdout: "a token in the output" } })).toEqual({ kind: "command", target: "npm test -- retry", failed: true })
  expect(stepOf({ tool_name: "Grep", tool_input: { pattern: "retryCount" } })).toEqual({ kind: "search", target: "retryCount" })
  expect(stepOf({ tool_name: "mcp__masp__masp_subspace_say", tool_input: { text: "hello" } })).toEqual({ kind: "masp" })
  expect(stepOf({ tool_input: {} })).toBeUndefined()
})

it("reads the model's own text from assistant records and skips what does not parse", () => {
  const lines = [
    JSON.stringify({ type: "user", uuid: "u1", message: { content: "the user's words" } }),
    JSON.stringify({ type: "assistant", uuid: "a1", message: { content: [{ type: "text", text: "Dropping the second retry: it doubles the load." }, { type: "tool_use", name: "Edit", input: {} }] } }),
    '{"type":"assistant","uuid":"a2","message":{"content":[{"type":"te',
    JSON.stringify({ type: "assistant", uuid: "a3", message: { content: [{ type: "thinking", thinking: "hidden" }] } }),
    JSON.stringify({ type: "assistant", uuid: "a4", message: { content: [{ type: "text", text: " Tests pass. " }] } }),
  ]
  expect(textsFrom(lines)).toEqual([{ id: "a1", text: "Dropping the second retry: it doubles the load." }, { id: "a4", text: "Tests pass." }])
})
