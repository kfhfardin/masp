import { expect, it } from "vitest"
import { turnFromRollout } from "../src/steps.js"

// LLD 16 §7.3: what a Codex thread did in its last turn, from the tail of its rollout. Pure.
const line = (text: object, offset: number) => ({ offset, text: JSON.stringify(text) })

it("takes the steps and the text after the last turn's start, and nothing of a tool's output", () => {
  const lines = [
    line({ type: "response_item", payload: { type: "function_call", name: "shell", arguments: JSON.stringify({ command: ["cat", "old.txt"] }) } }, 0),
    line({ type: "event_msg", payload: { type: "task_started" } }, 1),
    line({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "the user's words" }] } }, 2),
    line({ type: "response_item", payload: { type: "function_call", name: "shell", arguments: JSON.stringify({ command: ["npm", "test"] }) } }, 3),
    line({ type: "response_item", payload: { type: "function_call_output", output: "a token in the output" } }, 4),
    line({ type: "response_item", payload: { type: "local_shell_call", status: "failed", action: { command: ["git", "push"] } } }, 5),
    line({ type: "response_item", payload: { type: "function_call", name: "apply_patch", arguments: JSON.stringify({ path: "src/retry.ts" }) } }, 6),
    line({ type: "response_item", payload: { type: "function_call", name: "masp_subspace_say", arguments: "{" } }, 7),
    { offset: 8, text: '{"type":"response_item","payload":{"type":"mess' },
    line({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Tests pass; pushed nothing." }] } }, 9),
  ]
  expect(turnFromRollout(lines)).toEqual({
    steps: [{ kind: "command", target: "npm test" }, { kind: "command", target: "git push", failed: true }, { kind: "edit", target: "src/retry.ts" }, { kind: "masp" }],
    texts: ["Tests pass; pushed nothing."],
  })
  expect(turnFromRollout([])).toEqual({ steps: [], texts: [] })
})
