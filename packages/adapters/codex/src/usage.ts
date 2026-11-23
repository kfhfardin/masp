import { readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { CHECKPOINT_MARK, ROOM_MARK, UsageCursors, reportFile, type LineAt, type UsageClient, type UsageRecord } from "@masp/adapter-core"
import { Thread, hostID } from "./identity.js"
import { clientFor, nativeThreads, threadDir, threadStore, type Enrollment } from "./state.js"

// LLD 11: the token counts Codex recorded for each model response in a thread's rollout file. Read after the hook's output is
// written; prints nothing; never writes the thread's Agent record.

// Rollout records verified on Codex 0.16x (2026-11-14): `token_usage_record` per response with `response_id`, `turn_id` and
// `usage` whose `input_tokens` includes `cached_input_tokens` and whose `output_tokens` includes `reasoning_output_tokens`;
// `turn_context` names the model of a turn; `session_meta` the provider. Each response is one line. **Core.**
interface Rec { type?: unknown; timestamp?: unknown; payload?: { model?: unknown; model_provider?: unknown; turn_id?: unknown; response_id?: unknown; usage?: Record<string, unknown> } }
const n = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.trunc(v) : 0)
const str = (v: unknown): string | undefined => (typeof v === "string" && v.length > 0 ? v : undefined)

export function usageFromRollout(lines: readonly LineAt[], fallback: { provider: string; model: string }): UsageRecord[] {
  const out: UsageRecord[] = []
  const models = new Map<string, string>()
  let provider = fallback.provider, model = fallback.model
  // LLD 12 §11.1: Codex states the model's context window on each turn's start and token count (`model_context_window`).
  let window: number | undefined
  // LLD 13 §7.2: a Stop continuation is recorded as a user message "<hook_prompt …>reason</hook_prompt>" (S3, Codex 0.167). The
  // responses after the checkpoint's, up to the end of that turn, are the checkpoint's (kind `checkpoint`). The turn's end is
  // what closes it: a user's own prompt is not recorded as such a message, so waiting for one counted the next turn's
  // requests as the checkpoint's (observed 2026-11-19: 8 requests counted for a checkpoint of 3).
  // LLD 14 §13.4: a Stop continuation carrying a continuous room's message is the room's (kind `room`), closed the same way.
  let checkpoint = false, room = false
  for (const { offset, text } of lines) {
    if (!text.startsWith("{")) continue
    if (text.includes('"type":"response_item"') && text.includes('"role":"user"')) { checkpoint = text.includes(CHECKPOINT_MARK); room = !checkpoint && text.includes(ROOM_MARK); continue }
    if ((checkpoint || room) && text.includes('"type":"event_msg"') && (text.includes('"type":"task_complete"') || text.includes('"type":"task_started"'))) checkpoint = room = false
    const stated = text.includes('"model_context_window"') ? /"model_context_window":(\d+)/.exec(text) : null
    if (stated) window = Number(stated[1])
    const kind = text.includes('"token_usage_record"') ? "usage" : text.includes('"turn_context"') ? "turn" : text.includes('"session_meta"') ? "meta" : undefined
    if (!kind) continue
    let r: Rec
    try { r = JSON.parse(text) as Rec } catch { continue }
    const p = r.payload
    if (!p) continue
    if (r.type === "session_meta") provider = str(p.model_provider) ?? provider
    else if (r.type === "turn_context") { model = str(p.model) ?? model; const turn = str(p.turn_id); if (turn) models.set(turn, model) }
    else if (r.type === "token_usage_record" && p.usage && str(p.response_id)) {
      const u = p.usage, cached = n(u.cached_input_tokens), written = n(u.cache_write_input_tokens)
      const at = typeof r.timestamp === "string" ? Date.parse(r.timestamp) : NaN
      out.push({
        key: str(p.response_id)!, start: offset,
        sample: {
          at: Number.isFinite(at) ? at : 0, provider: provider.slice(0, 64), model: (models.get(str(p.turn_id) ?? "") ?? model).slice(0, 128),
          input: Math.max(0, n(u.input_tokens) - cached - written), cache_write: written, cache_read: cached,
          output: n(u.output_tokens), reasoning: n(u.reasoning_output_tokens), kind: checkpoint ? "checkpoint" : room ? "room" : "turn",
          ...(window && window > 0 && window <= 1e8 ? { context_window: window } : {}),
        },
      })
    }
  }
  return out
}

// <CODEX_HOME>/sessions/YYYY/MM/DD/rollout-<local time>-<thread id>.jsonl. Only the day folders around the thread's start
// (local time, as Codex names them) are listed, so finding a thread's file costs three directory reads.
export function findRollout(home: string, threadID: string, createdAtMs: number): string | undefined {
  const suffix = `-${threadID}.jsonl`
  for (const offset of [0, -1, 1]) {
    const d = new Date(createdAtMs + offset * 86_400_000)
    const dir = join(home, "sessions", String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0"))
    try { const hit = readdirSync(dir).find(name => name.startsWith("rollout-") && name.endsWith(suffix)); if (hit) return join(dir, hit) } catch { /* no such day */ }
  }
  return undefined
}

const within = <T>(ms: number, work: Promise<T>): Promise<T | undefined> =>
  Promise.race([work, new Promise<undefined>(resolve => { const t = setTimeout(() => resolve(undefined), ms); t.unref?.() })])

async function meterThread(store: Enrollment, client: UsageClient, threadID: string, final: boolean, writtenSince?: number): Promise<number> {
  let thread: Thread
  try { thread = Thread.parse(JSON.parse(readFileSync(join(threadDir(store, threadID), "native.json"), "utf8"))) } catch { return 0 }
  const rec = await threadStore(store, threadID).getAgent(hostID(store.id, threadID))
  const path = rec ? findRollout(store.home, threadID, thread.createdAt * 1000) : undefined
  if (!rec || !path) return 0
  if (writtenSince !== undefined) { try { if (statSync(path).mtimeMs < writtenSince) return 0 } catch { return 0 } }
  const parse = (lines: readonly LineAt[]) => usageFromRollout(lines, { provider: thread.modelProvider, model: thread.model ?? "unknown" })
  return reportFile(client, new UsageCursors(join(threadDir(store, threadID), "usage")), "rollout", rec.agentID, path, parse, { final })
}

// After a turn or a subagent's run: one pass over that thread's rollout. Not on SessionEnd, whose hook has only 3 seconds
// and already reads the thread's metadata; the last turn was counted at its Stop.
export async function meterEvent(store: Enrollment, input: { hook_event_name: string; session_id: string; agent_id?: string | undefined }): Promise<void> {
  if (input.hook_event_name !== "Stop" && input.hook_event_name !== "SubagentStop") return
  const id = input.agent_id ?? input.session_id
  await within(3_000, meterThread(store, clientFor(store), id, true).catch(() => 0))
}

// The watcher's pass during long turns (LLD 11 §6.2): the rollouts of threads that had a hook event in the last 12 hours and
// were written in the last 10 minutes. Found through the thread's own folder (every hook event touches it), not through Codex's
// day folders: a rollout is filed under the day its thread was created, so a thread older than yesterday was never swept, its
// long turns were invisible and a missed pass at a Stop was never retried (observed 2026-11-19 on a four-day-old thread).
export async function sweepUsage(store: Enrollment, budgetMs = 9_000): Promise<number> {
  const deadline = Date.now() + budgetMs, since = Date.now() - 10 * 60_000, active = Date.now() - 12 * 3_600_000, client = clientFor(store)
  let reported = 0
  for (const id of nativeThreads(store)) {
    if (Date.now() > deadline) return reported
    try { if (statSync(threadDir(store, id)).mtimeMs < active) continue } catch { continue }
    reported += (await within(3_000, meterThread(store, client, id, false, since).catch(() => 0))) ?? 0
  }
  return reported
}
