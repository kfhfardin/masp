import { describe, expect, it } from "vitest"
import { summarize, titleFrom, transcriptID } from "../src/transcript.js"

// Record shapes as observed on Claude Code 2.1.281–2.1.308 (LLD §8.5).
const user = (ts: string, extra = "") =>
  `{"parentUuid":null,"isSidechain":false,"type":"user","uuid":"u1","timestamp":"${ts}","cwd":"C:\\\\Users\\\\ana\\\\src\\\\app","sessionId":"s1","version":"2.1.281","gitBranch":"main","entrypoint":"cli"${extra},"message":{"role":"user","content":"hi"}}`
const assistant = (ts: string, model: string) =>
  `{"type":"assistant","uuid":"a1","timestamp":"${ts}","message":{"model":"${model}","role":"assistant","content":[]},"requestId":"req_1"}`

describe("transcript.summarize", () => {
  it("takes cwd, created, version from the first user record, model from the first assistant, updated from the tail", () => {
    const head = [`{"type":"mode","mode":"normal","sessionId":"s1"}`, user("2026-09-23T20:03:29.609Z"), assistant("2026-09-23T20:03:31.000Z", "claude-haiku-4-5-20251001")]
    const tail = [assistant("2026-09-23T20:03:31.000Z", "claude-haiku-4-5-20251001"), `{"type":"system","timestamp":"2026-10-12T05:05:13.293Z"}`]
    expect(summarize(head, tail, { id: "s1", mtimeMs: 1_800_000_000_000 })).toEqual({
      id: "s1",
      directory: "C:\\Users\\ana\\src\\app",
      createdAt: Date.parse("2026-09-23T20:03:29.609Z"),
      updatedAt: Date.parse("2026-10-12T05:05:13.293Z"),
      version: "2.1.281",
      model: "claude-haiku-4-5-20251001",
    })
  })

  it("a custom title wins over the generated one; a subagent carries its parent; no timestamp in the tail falls back to mtime", () => {
    const head = [`{"type":"ai-title","aiTitle":"Previous session history","sessionId":"s1"}`, `{"type":"custom-title","customTitle":"Renamed by hand","sessionId":"s1"}`, user("2026-09-23T20:03:29.609Z")]
    const s = summarize(head, [`{"type":"queue-operation","operation":"dequeue"}`], { id: "a019f1f07beac46fc", parentID: "s1", mtimeMs: 1_800_000_000_123.7 })
    expect(s).toMatchObject({ id: "a019f1f07beac46fc", parentID: "s1", title: "Renamed by hand", updatedAt: 1_800_000_000_123 })
    expect(titleFrom([`{"type":"ai-title","aiTitle":"Only generated"}`])).toBe("Only generated")
    expect(titleFrom([user("2026-09-23T20:03:29.609Z")])).toBeUndefined()
  })

  it("an empty session (no record with a cwd) is nothing to show; malformed lines are skipped", () => {
    expect(summarize([`{"type":"mode","mode":"normal"}`, `{"type":"last-prompt","lastPrompt":"x"}`], [], { id: "s2", mtimeMs: 1 })).toBeUndefined()
    expect(summarize([`not json`, `{"type":"user","cwd":"/w"`, user("2026-09-23T20:03:29.609Z")], [], { id: "s3", mtimeMs: 1 })).toMatchObject({ id: "s3", directory: "C:\\Users\\ana\\src\\app" })
  })

  it("names: <uuid>.jsonl and agent-<id>.jsonl are transcripts; set-aside copies and other files are not", () => {
    expect(transcriptID("74120f79-767e-4696-a7b5-e5d479fe8f2c.jsonl")).toBe("74120f79-767e-4696-a7b5-e5d479fe8f2c")
    expect(transcriptID("agent-a019f1f07beac46fc.jsonl")).toBe("a019f1f07beac46fc")
    expect(transcriptID("74120f79.orphaned-1793000000-ab12.jsonl")).toBeUndefined()
    expect(transcriptID("74120f79.jsonl.superseded-1793000000")).toBeUndefined()
    expect(transcriptID("notes.txt")).toBeUndefined()
  })
})
