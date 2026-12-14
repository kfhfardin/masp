import { CACHE_TTL_DEFAULT_S, CACHE_TTL_LONG_S } from "@masp/shared"
import { CHECKPOINT_MARK, ROOM_MARK, type LineAt, type UsageRecord } from "@masp/adapter-core"
import type { TranscriptSummary } from "./types.js"

// Pure parsing of Claude Code transcript records (one JSON object per line). Record shapes verified on
// Claude Code 2.1.281–2.1.308 (LLD §8.5):
//   {"type":"user","cwd":"C:\\…","sessionId":"…","timestamp":"2026-09-23T20:03:29.609Z","version":"2.1.281",…}
//   {"type":"assistant","message":{"model":"claude-haiku-4-5-20251001",…},"timestamp":"…",…}
//   {"type":"ai-title","aiTitle":"Previous session history","sessionId":"…"}
//   {"type":"custom-title","customTitle":"…","sessionId":"…"}            (a /rename; wins over ai-title)
// Subagent transcripts carry isSidechain: true and agentId; their file sits under <session>/subagents/.

interface Rec {
  type?: unknown
  cwd?: unknown
  timestamp?: unknown
  version?: unknown
  message?: { model?: unknown } | undefined
  aiTitle?: unknown
  customTitle?: unknown
  title?: unknown
}

export function parseRecords(lines: readonly string[]): Rec[] {
  const out: Rec[] = []
  for (const line of lines) {
    if (!line.startsWith("{")) continue
    try {
      const v: unknown = JSON.parse(line)
      if (typeof v === "object" && v !== null) out.push(v as Rec)
    } catch {
      // a truncated last line of the head window, or a line being written: skip
    }
  }
  return out
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v.length > 0 ? v : undefined)
const ms = (v: unknown): number | undefined => {
  const t = typeof v === "string" ? Date.parse(v) : typeof v === "number" ? v : NaN
  return Number.isFinite(t) ? Math.trunc(t) : undefined
}

// The title Claude Code gave the session, if any: a user rename beats the generated one.
export function titleFrom(head: readonly string[]): string | undefined {
  const recs = parseRecords(head)
  const custom = recs.find((r) => r.type === "custom-title")
  const ai = recs.find((r) => r.type === "ai-title")
  return str(custom?.customTitle) ?? str(custom?.title) ?? str(ai?.aiTitle) ?? str(ai?.title)
}

export function firstTimestampFrom(head: readonly string[]): number | undefined {
  for (const r of parseRecords(head)) {
    const t = ms(r.timestamp)
    if (t !== undefined) return t
  }
  return undefined
}

// Session (or subagent) transcript file names: <uuid>.jsonl or agent-<id>.jsonl. Set-aside copies are skipped.
export function transcriptID(fileName: string): string | undefined {
  if (!fileName.endsWith(".jsonl")) return undefined
  if (/\.orphaned-|\.superseded-/.test(fileName)) return undefined
  const base = fileName.slice(0, -".jsonl".length)
  if (base.length === 0 || base.includes(".")) return undefined
  return base.startsWith("agent-") ? base.slice("agent-".length) : base
}

export interface FileFacts {
  id: string
  parentID?: string | undefined
  mtimeMs: number
}

// Distils one transcript from its first lines, its last lines and the file facts. Undefined for an empty
// session (no record carries a working directory): nothing to show for it.
export function summarize(head: readonly string[], tail: readonly string[], facts: FileFacts): TranscriptSummary | undefined {
  const recs = parseRecords(head)
  const first = recs.find((r) => str(r.cwd) !== undefined)
  if (!first) return undefined
  const createdAt = recs.map((r) => ms(r.timestamp)).find((t): t is number => t !== undefined) ?? Math.trunc(facts.mtimeMs)
  const lastTs = parseRecords(tail).map((r) => ms(r.timestamp)).filter((t): t is number => t !== undefined).at(-1)
  const model = recs.find((r) => r.type === "assistant" && str(r.message?.model))?.message?.model
  const summary: TranscriptSummary = {
    id: facts.id,
    directory: str(first.cwd)!,
    createdAt,
    updatedAt: Math.max(createdAt, lastTs ?? Math.trunc(facts.mtimeMs)),
  }
  if (facts.parentID) summary.parentID = facts.parentID
  const version = str(first.version)
  if (version) summary.version = version
  if (typeof model === "string") summary.model = model
  const title = titleFrom(head)
  if (title) summary.title = title
  return summary
}

// LLD 11: the token counts Claude Code recorded for each model request. An assistant record carries `message.usage`, and one
// request is written as several records (one per content block) with the same `message.id` and the same figures, so a
// request is counted once, from its first record's offset. `<synthetic>` records are not requests. No text is read.
interface UsageRec {
  type?: unknown
  timestamp?: unknown
  message?: { id?: unknown; model?: unknown; usage?: { input_tokens?: unknown; cache_creation_input_tokens?: unknown; cache_read_input_tokens?: unknown; output_tokens?: unknown; output_tokens_details?: { thinking_tokens?: unknown }; cache_creation?: { ephemeral_5m_input_tokens?: unknown; ephemeral_1h_input_tokens?: unknown } } }
}
// LLD 12 §11.1: Claude Code records each request's cache writes by lifetime. The lifetime of the larger part is the cache's;
// none is stated when the request wrote nothing to the cache or the record has no breakdown.
const lifetimeOf = (c: { ephemeral_5m_input_tokens?: unknown; ephemeral_1h_input_tokens?: unknown } | undefined): number | undefined => {
  const short = tokens(c?.ephemeral_5m_input_tokens), long = tokens(c?.ephemeral_1h_input_tokens)
  return short === 0 && long === 0 ? undefined : long > short ? CACHE_TTL_LONG_S : CACHE_TTL_DEFAULT_S
}
const tokens = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.trunc(v) : 0)

// LLD 13 §7.2: a blocked Stop is recorded as a user record "Stop hook feedback:" followed by the reason; the requests
// after the checkpoint's reason, up to the next user record that is not a tool result, are the checkpoint's (kind `checkpoint`). Only that mark is
// looked for; no other text is read.
const isCheckpointFeedback = (text: string): boolean => {
  try {
    const content = (JSON.parse(text) as { message?: { content?: unknown } }).message?.content
    return typeof content === "string" && /^Stop hook feedback:\s*/.test(content) && content.replace(/^Stop hook feedback:\s*/, "").startsWith(CHECKPOINT_MARK)
  } catch { return false }
}
export function usageFromTranscript(lines: readonly LineAt[]): UsageRecord[] {
  const byID = new Map<string, UsageRecord>()
  let checkpoint = false, room = false
  for (const { offset, text } of lines) {
    if (text.startsWith("{") && text.includes('"type":"user"')) {
      // Only the Stop feedback record itself starts a checkpoint. A tool result that merely contains the mark (a file that
      // quotes it was read) is ordinary work and leaves the state as it was.
      if (text.includes(CHECKPOINT_MARK) && isCheckpointFeedback(text)) checkpoint = true
      else if (!text.includes('"tool_result"')) checkpoint = false
      // LLD 14 §13.4: a turn MASP started or continued with a continuous room's message (a Stop block or the rewake hook) is
      // the room's: its requests are `room` until the next record that is not a tool result.
      if (!text.includes('"tool_result"')) room = !checkpoint && text.includes(ROOM_MARK)
      continue
    }
    if (!text.startsWith("{") || !text.includes('"usage"')) continue
    let r: UsageRec
    try { r = JSON.parse(text) as UsageRec } catch { continue }
    const m = r.message, u = m?.usage
    if (r.type !== "assistant" || !u || typeof m?.id !== "string" || typeof m.model !== "string" || m.model === "<synthetic>") continue
    const sample = {
      at: ms(r.timestamp) ?? 0, provider: "anthropic", model: m.model.slice(0, 128),
      input: tokens(u.input_tokens), cache_write: tokens(u.cache_creation_input_tokens), cache_read: tokens(u.cache_read_input_tokens),
      output: tokens(u.output_tokens), reasoning: tokens(u.output_tokens_details?.thinking_tokens), kind: checkpoint ? "checkpoint" as const : room ? "room" as const : "turn" as const,
      ...(lifetimeOf(u.cache_creation) ? { cache_ttl_s: lifetimeOf(u.cache_creation) } : {}),
    }
    byID.set(m.id, { key: m.id, start: byID.get(m.id)?.start ?? offset, sample })
  }
  return [...byID.values()]
}
