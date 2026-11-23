import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { CHECKPOINT_TEXT, ROOM_MARK, UsageCursors, reportFile, usagePass, type UsageAnswer } from "@masp/adapter-core"
import type { UsageReport } from "@masp/shared"
import { usageFromTranscript } from "../src/transcript.js"

// Record shapes as Claude Code 2.1.3xx writes them (checked on the owner's transcripts, 2026-11-14), text removed.
const usage = (input: number, write: number, read: number, output: number, thinking = 0) =>
  ({ input_tokens: input, cache_creation_input_tokens: write, cache_read_input_tokens: read, output_tokens: output, output_tokens_details: { thinking_tokens: thinking }, cache_creation: { ephemeral_1h_input_tokens: write, ephemeral_5m_input_tokens: 0 } })
const assistant = (id: string, at: string, u: object, model = "claude-opus-5-5") =>
  JSON.stringify({ type: "assistant", isSidechain: false, timestamp: at, requestId: "req_" + id, message: { id, model, role: "assistant", content: [], usage: u } })
const user = () => JSON.stringify({ type: "user", timestamp: "2026-11-14T10:00:00.000Z", message: { role: "user", content: "x" } })

describe("usageFromTranscript", () => {
  it("counts each request once from its first record, with Claude Code's four input classes, and skips synthetic records", () => {
    const lines = [
      user(),
      assistant("msg_1", "2026-11-14T10:00:01.000Z", usage(2, 17_927, 39_200, 347, 40)),
      assistant("msg_1", "2026-11-14T10:00:02.000Z", usage(2, 17_927, 39_200, 347, 40)),   // the same request, another content block
      user(),
      assistant("msg_2", "2026-11-14T10:00:05.000Z", usage(3, 234, 351_610, 3_020, 1_007), "claude-haiku-5-5"),
      assistant("msg_3", "2026-11-14T10:00:06.000Z", usage(0, 0, 0, 0), "<synthetic>"),
      "{not json",
    ].map((text, i) => ({ offset: i * 1000, text }))
    expect(usageFromTranscript(lines)).toEqual([
      { key: "msg_1", start: 1000, sample: { at: Date.parse("2026-11-14T10:00:02.000Z"), provider: "anthropic", model: "claude-opus-5-5", input: 2, cache_write: 17_927, cache_read: 39_200, output: 347, reasoning: 40, kind: "turn", cache_ttl_s: 3600 } },
      { key: "msg_2", start: 4000, sample: { at: Date.parse("2026-11-14T10:00:05.000Z"), provider: "anthropic", model: "claude-haiku-5-5", input: 3, cache_write: 234, cache_read: 351_610, output: 3_020, reasoning: 1_007, kind: "turn", cache_ttl_s: 3600 } },
    ])
  })

  // LLD 13 §7.2: the requests after a checkpoint's Stop feedback are MASP's, up to the next prompt; tool results do not end them.
  it("counts the requests of a Stop checkpoint as checkpoint, up to the next user prompt", () => {
    const feedback = JSON.stringify({ type: "user", message: { role: "user", content: "Stop hook feedback:\n" + CHECKPOINT_TEXT } })
    const result = JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "ok" }] } })
    const lines = [user(), assistant("a", "2026-11-14T10:00:01.000Z", usage(1, 0, 10, 1)), feedback, assistant("b", "2026-11-14T10:00:02.000Z", usage(1, 0, 10, 1)), result,
      assistant("c", "2026-11-14T10:00:03.000Z", usage(1, 0, 10, 1)), user(), assistant("d", "2026-11-14T10:00:04.000Z", usage(1, 0, 10, 1))].map((text, i) => ({ offset: i, text }))
    expect(usageFromTranscript(lines).map(r => r.sample.kind)).toEqual(["turn", "checkpoint", "checkpoint", "turn"])
    // LLD 14 §13.4: a turn started with a continuous room's message (a Stop block or the rewake hook) is `room` up to the next prompt.
    const roomTurn = JSON.stringify({ type: "user", message: { role: "user", content: "Stop hook feedback:\n[MASP subspace sub_1 \"x\" · message] hi [End of message. " + ROOM_MARK + " This room continues]" } })
    const roomLines = [user(), assistant("g", "2026-11-14T10:00:07.000Z", usage(1, 0, 10, 1)), roomTurn, assistant("h", "2026-11-14T10:00:08.000Z", usage(1, 0, 10, 1)), result, assistant("i", "2026-11-14T10:00:09.000Z", usage(1, 0, 10, 1)), user(), assistant("j", "2026-11-14T10:00:10.000Z", usage(1, 0, 10, 1))].map((text, i) => ({ offset: i, text }))
    expect(usageFromTranscript(roomLines).map(r => r.sample.kind)).toEqual(["turn", "room", "room", "turn"])
    // A file read that quotes the mark is ordinary work, not a checkpoint (review of PR #10, 2026-11-21).
    const quoted = JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "r", content: "docs: " + CHECKPOINT_TEXT }] } })
    const work = [user(), quoted, assistant("e", "2026-11-14T10:00:05.000Z", usage(1, 0, 10, 1)), quoted, assistant("f", "2026-11-14T10:00:06.000Z", usage(1, 0, 10, 1))].map((text, i) => ({ offset: i, text }))
    expect(usageFromTranscript(work).map(r => r.sample.kind)).toEqual(["turn", "turn"])
  })

  // LLD 12 §11.1: the lifetime of the larger part of the request's cache writes; none when it wrote nothing to the cache.
  it("states the cache lifetime Claude Code recorded for the request", () => {
    const with5m = { ...usage(1, 900, 10, 1), cache_creation: { ephemeral_1h_input_tokens: 100, ephemeral_5m_input_tokens: 800 } }
    const lines = [assistant("a", "2026-11-14T10:00:01.000Z", with5m), assistant("b", "2026-11-14T10:00:02.000Z", usage(1, 0, 10, 1))].map((text, i) => ({ offset: i, text }))
    const [a, b] = usageFromTranscript(lines)
    expect(a!.sample.cache_ttl_s).toBe(300)
    expect(b!.sample.cache_ttl_s).toBeUndefined()
  })

  it("over a file: a pass that may not have seen all of the last request leaves it for the next one, and nothing is counted twice", async () => {
    const dir = mkdtempSync(join(tmpdir(), "masp-usage-"))
    try {
      const file = join(dir, "session.jsonl")
      writeFileSync(file, [user(), assistant("msg_1", "2026-11-14T10:00:01.000Z", usage(1, 10, 100, 5))].join("\n") + "\n")
      // The watcher during a turn: msg_1 may get more records, so it waits.
      expect(usagePass(file, 0, usageFromTranscript, { final: false })?.samples).toEqual([])
      appendFileSync(file, assistant("msg_1", "2026-11-14T10:00:02.000Z", usage(1, 10, 100, 5)) + "\n" + assistant("msg_2", "2026-11-14T10:00:03.000Z", usage(2, 0, 120, 6)) + "\n" + '{"type":"assistant","message":{"id":"msg_3"')   // a half-written line
      const during = usagePass(file, 0, usageFromTranscript, { final: false })!
      expect(during.samples.map(s => s.output)).toEqual([5])               // msg_2 is the last one seen: held back
      // A half-written line means the host is still writing, even at a Stop: msg_2 waits, since that line could be part of it.
      expect(usagePass(file, during.next, usageFromTranscript, { final: true })!.samples).toEqual([])
      appendFileSync(file, ',"model":"claude-opus-5-5","usage":{"output_tokens":7}}}\n')
      const after = usagePass(file, during.next, usageFromTranscript, { final: true })!
      expect(after.samples.map(s => s.output)).toEqual([6, 7])
      // A pass cut by the byte limit counts a lone request rather than stall on it.
      const first = Buffer.byteLength(user()) + 1, record = Buffer.byteLength(assistant("msg_1", "2026-11-14T10:00:01.000Z", usage(1, 10, 100, 5))) + 1
      expect(usagePass(file, first, usageFromTranscript, { final: false, maxBytes: record + 10 })!.samples.map(s => s.output)).toEqual([5])
      // A file the host replaced with a shorter one is not read.
      expect(usagePass(file, 10_000_000, usageFromTranscript, { final: true })).toBeUndefined()

      // Through the reporter: MainSpace holds the cursor, so a wrong local hint is corrected and a repeat counts nothing.
      let held = 0
      const sent: UsageReport[] = []
      const client = { usage: async (_agent: string, r: UsageReport): Promise<UsageAnswer> => { sent.push(r); if (r.cursor !== held) return { expected: held }; held = r.next; return { cursor: held } } }
      const cursors = new UsageCursors(join(dir, "cursors"))
      cursors.set("ses", 999)                                              // a stale hint
      expect(await reportFile(client, cursors, "ses", "agt_x", file, usageFromTranscript, { final: true })).toBe(3)
      expect(sent.map(r => r.cursor)).toEqual([999, 0])
      expect(await reportFile(client, cursors, "ses", "agt_x", file, usageFromTranscript, { final: true })).toBe(0)
      expect(sent).toHaveLength(2)                                         // nothing new: no request at all
      expect(await reportFile({ usage: async () => { throw new Error("down") } }, cursors, "ses", "agt_x", file, usageFromTranscript, { final: true })).toBe(0)

      // The host replaces the file with a shorter one: MainSpace confirms its cursor, so the record is noted for doctor and
      // nothing is counted; once the file has grown past the cursor again, reading resumes and the note clears.
      const counted = held
      writeFileSync(file, assistant("msg_9", "2026-11-14T11:00:00.000Z", usage(1, 0, 1, 1)) + "\n")
      expect(await reportFile(client, cursors, "ses", "agt_x", file, usageFromTranscript, { final: true }, () => 42)).toBe(0)
      expect(held).toBe(counted)
      expect(cursors.read("ses")).toMatchObject({ cursor: counted, replaced: { at: 42, path: file } })
      appendFileSync(file, Array.from({ length: 12 }, (_, i) => assistant("msg_r" + i, "2026-11-14T11:00:01.000Z", usage(1, 0, 1, 1))).join("\n") + "\n")
      expect(await reportFile(client, cursors, "ses", "agt_x", file, usageFromTranscript, { final: true })).toBeGreaterThan(0)
      expect(cursors.read("ses")?.replaced).toBeUndefined()
      // A hint larger than the file that MainSpace does not hold is simply wrong: reading goes on from MainSpace's cursor.
      cursors.set("ses", 10_000_000)
      expect(await reportFile(client, cursors, "ses", "agt_x", file, usageFromTranscript, { final: true })).toBe(0)
      expect(cursors.read("ses")).toEqual({ cursor: held })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
