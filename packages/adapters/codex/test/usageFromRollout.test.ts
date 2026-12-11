import { turnFromRollout } from "../src/steps.js"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { CHECKPOINT_TEXT, ROOM_MARK } from "@masp/adapter-core"
import { findRollout, usageFromRollout } from "../src/usage.js"

// Record shapes as Codex 0.16x writes them (checked on the owner's rollouts, 2026-11-14), text removed.
const meta = JSON.stringify({ timestamp: "2026-11-15T06:10:51.000Z", type: "session_meta", payload: { id: "t", model_provider: "openai", cli_version: "0.166.0" } })
const turn = (id: string, model: string) => JSON.stringify({ timestamp: "2026-11-15T06:10:52.000Z", type: "turn_context", payload: { turn_id: id, model, cwd: "C:/x" } })
const usage = (response: string, turnID: string, input: number, cached: number, output: number, reasoning: number) => JSON.stringify({
  timestamp: "2026-11-15T06:10:56.826Z", type: "token_usage_record",
  payload: { thread_id: "t", turn_id: turnID, response_id: response, usage: { input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: 0, output_tokens: output, reasoning_output_tokens: reasoning, total_tokens: input + output }, thread_token_usage: { input_tokens: 99 } },
})
const count = JSON.stringify({ timestamp: "2026-11-15T06:10:57.000Z", type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 1 } } } })

describe("usageFromRollout", () => {
  it("one sample per response: cached input taken out of input, reasoning kept inside output, the model of its turn", () => {
    const lines = [meta, turn("turn_1", "gpt-6.1-sol"), usage("resp_1", "turn_1", 28_184, 26_880, 231, 161), count, turn("turn_2", "gpt-6.1-mini"), usage("resp_2", "turn_2", 1_000, 0, 50, 0), "{broken"]
      .map((text, i) => ({ offset: i * 100, text }))
    expect(usageFromRollout(lines, { provider: "unknown", model: "fallback" })).toEqual([
      { key: "resp_1", start: 200, sample: { at: Date.parse("2026-11-15T06:10:56.826Z"), provider: "openai", model: "gpt-6.1-sol", input: 1_304, cache_write: 0, cache_read: 26_880, output: 231, reasoning: 161, kind: "turn" } },
      { key: "resp_2", start: 500, sample: { at: Date.parse("2026-11-15T06:10:56.826Z"), provider: "openai", model: "gpt-6.1-mini", input: 1_000, cache_write: 0, cache_read: 0, output: 50, reasoning: 0, kind: "turn" } },
    ])
    // LLD 12 §11.1: the context window Codex states for the turn goes with each later sample.
    const started = JSON.stringify({ timestamp: "2026-11-15T06:10:52.000Z", type: "event_msg", payload: { type: "task_started", turn_id: "turn_1", model_context_window: 258_400 } })
    expect(usageFromRollout([meta, started, usage("resp_1", "turn_1", 10, 0, 5, 0)].map((text, i) => ({ offset: i, text })), { provider: "openai", model: "m" })[0]!.sample.context_window).toBe(258_400)
    // A pass that starts after the thread's first lines uses what the registration knew.
    expect(usageFromRollout([{ offset: 0, text: usage("resp_3", "turn_9", 10, 0, 5, 0) }], { provider: "openai", model: "gpt-6.1" })[0]!.sample).toMatchObject({ provider: "openai", model: "gpt-6.1" })
  })

  // LLD 13 §7.2 (S3): a Stop continuation is a user message wrapping the hook's reason; the responses after a checkpoint's are MASP's.
  it("counts the responses after a checkpoint's hook prompt as checkpoint, up to the end of that turn", () => {
    const said = (text: string) => JSON.stringify({ timestamp: "2026-11-15T06:10:58.000Z", type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text }] } })
    // As Codex 0.167 records it: the turn ends with task_complete, and the user's next prompt starts one with task_started and
    // no user message record.
    const done = JSON.stringify({ timestamp: "2026-11-15T06:10:59.000Z", type: "event_msg", payload: { type: "task_complete", turn_id: "turn_1" } })
    const started = JSON.stringify({ timestamp: "2026-11-15T06:11:30.000Z", type: "event_msg", payload: { type: "task_started", turn_id: "turn_2", model_context_window: 475_000 } })
    const lines = [turn("turn_1", "m"), said("hi"), usage("r1", "turn_1", 10, 0, 5, 0), said('<hook_prompt hook_run_id="stop:2">' + CHECKPOINT_TEXT + "</hook_prompt>"), usage("r2", "turn_1", 10, 0, 5, 0), usage("r3", "turn_1", 10, 0, 5, 0), done, started, usage("r4", "turn_2", 10, 0, 5, 0)]
      .map((text, i) => ({ offset: i, text }))
    expect(usageFromRollout(lines, { provider: "openai", model: "m" }).map(r => r.sample.kind)).toEqual(["turn", "checkpoint", "checkpoint", "turn"])
    // LLD 14 §13.4: a Stop continuation carrying a continuous room's message is the room's, closed the same way.
    const room = [turn("turn_1", "m"), said("hi"), usage("q1", "turn_1", 10, 0, 5, 0), said('<hook_prompt hook_run_id="stop:2">[MASP subspace sub_1] hi ' + ROOM_MARK + "</hook_prompt>"), usage("q2", "turn_1", 10, 0, 5, 0), done, started, usage("q3", "turn_2", 10, 0, 5, 0)]
      .map((text, i) => ({ offset: i, text }))
    expect(usageFromRollout(room, { provider: "openai", model: "m" }).map(r => r.sample.kind)).toEqual(["turn", "room", "turn"])
  })

  it("finds a thread's rollout in the day folders around its start", () => {
    const home = mkdtempSync(join(tmpdir(), "masp-codex-"))
    try {
      const created = new Date(2026, 10, 14, 23, 50).getTime()
      const dir = join(home, "sessions", "2026", "11", "15")
      mkdirSync(dir, { recursive: true })
      const id = "01a1ddd4-75f3-7a03-8934-5a0cb32cda75"
      writeFileSync(join(dir, `rollout-2026-11-15T00-01-02-${id}.jsonl`), meta + "\n")
      writeFileSync(join(dir, "rollout-2026-11-15T00-01-02-01a1ddd4-0000-7a03-8934-5a0cb32cda75.jsonl"), meta + "\n")
      expect(findRollout(home, id, created)).toBe(join(dir, `rollout-2026-11-15T00-01-02-${id}.jsonl`))
      expect(findRollout(home, id, new Date(2026, 9, 1).getTime())).toBeUndefined()
    } finally { rmSync(home, { recursive: true, force: true }) }
  })
})

// LLD 16 §7.3: what a Codex thread did in its last turn, from the tail of its rollout. Pure.
const rolloutLine = (text: object, offset: number) => ({ offset, text: JSON.stringify(text) })

it("takes the steps and the text after the last turn's start, and nothing of a tool's output", () => {
  const lines = [
    rolloutLine({ type: "response_item", payload: { type: "function_call", name: "shell", arguments: JSON.stringify({ command: ["cat", "old.txt"] }) } }, 0),
    rolloutLine({ type: "event_msg", payload: { type: "task_started" } }, 1),
    rolloutLine({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "the user's words" }] } }, 2),
    rolloutLine({ type: "response_item", payload: { type: "function_call", name: "shell", arguments: JSON.stringify({ command: ["npm", "test"] }) } }, 3),
    rolloutLine({ type: "response_item", payload: { type: "function_call_output", output: "a token in the output" } }, 4),
    rolloutLine({ type: "response_item", payload: { type: "local_shell_call", status: "failed", action: { command: ["git", "push"] } } }, 5),
    rolloutLine({ type: "response_item", payload: { type: "function_call", name: "apply_patch", arguments: JSON.stringify({ path: "src/retry.ts" }) } }, 6),
    rolloutLine({ type: "response_item", payload: { type: "function_call", name: "masp_subspace_say", arguments: "{" } }, 7),
    { offset: 8, text: '{"type":"response_item","payload":{"type":"mess' },
    rolloutLine({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Tests pass; pushed nothing." }] } }, 9),
  ]
  expect(turnFromRollout(lines)).toEqual({
    steps: [{ kind: "command", target: "npm test" }, { kind: "command", target: "git push", failed: true }, { kind: "edit", target: "src/retry.ts" }, { kind: "masp" }],
    texts: ["Tests pass; pushed nothing."],
  })
  expect(turnFromRollout([])).toEqual({ steps: [], texts: [] })
})
