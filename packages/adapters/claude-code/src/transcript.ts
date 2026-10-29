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
