import { USAGE_BATCH_MAX, type UsageSample } from "@masp/shared"
import type { AdapterStore, Logger, UsageClient } from "@masp/adapter-core"

// LLD 11: OpenCode reports each model step's tokens on its event stream (`session.step.ended`, and `session.compaction.ended`
// for the compaction request), which the plugin already receives. Read from the event; nothing is added to any request, and
// the cost OpenCode computes is ignored (tokens only, LLD 11 P5).

interface TokenInfo { input?: unknown; output?: unknown; reasoning?: unknown; cache?: { read?: unknown; write?: unknown } }
interface UsageEvent { type?: unknown; created?: unknown; durable?: { seq?: unknown }; data?: { tokens?: TokenInfo } }
const n = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.trunc(v) : 0)

// One step's sample and its position in the session's event sequence (the cursor MainSpace holds for this Agent). OpenCode
// 2.2.0 reports `tokens.input` without the cache and `tokens.output` without the reasoning, so output is the sum. **Core.**
export function usageFromEvent(value: unknown, model: { providerID: string; id: string } | undefined): { seq: number; sample: UsageSample } | undefined {
  const e = value as UsageEvent
  if (e?.type !== "session.step.ended" && e?.type !== "session.compaction.ended") return undefined
  const t = e.data?.tokens
  if (!t || typeof t !== "object") return undefined
  const at = typeof e.created === "number" && Number.isFinite(e.created) ? Math.trunc(e.created) : Date.now()
  const seq = typeof e.durable?.seq === "number" && Number.isFinite(e.durable.seq) ? Math.trunc(e.durable.seq) : at
  const reasoning = n(t.reasoning)
  const sample: UsageSample = {
    at, provider: (model?.providerID ?? "unknown").slice(0, 64), model: (model?.id ?? "unknown").slice(0, 128),
    input: n(t.input), cache_write: n(t.cache?.write), cache_read: n(t.cache?.read), output: n(t.output) + reasoning, reasoning,
    kind: e.type === "session.compaction.ended" ? "compaction" : "turn",
  }
  return sample.input + sample.cache_write + sample.cache_read + sample.output === 0 ? undefined : { seq, sample }
}

// Holds each session's samples and sends them when the session goes idle or every 30 seconds, never from inside a request.
// MainSpace holds the cursor: after a reload the first report learns it, and what was already counted is dropped. Not core.
export class UsageSender {
  private readonly pending = new Map<string, { seq: number; sample: UsageSample }[]>()
  private readonly cursors = new Map<string, number>()
  private readonly busy = new Map<string, Promise<void>>()
  private readonly timer: ReturnType<typeof setInterval>

  constructor(private readonly client: UsageClient, private readonly store: Pick<AdapterStore, "getAgent">, private readonly log: Logger, everyMs = 30_000) {
    this.timer = setInterval(() => { for (const id of [...this.pending.keys()]) void this.flush(id) }, everyMs)
    this.timer.unref?.()
  }

  add(sessionID: string, item: { seq: number; sample: UsageSample }): void {
    const list = this.pending.get(sessionID) ?? []
    list.push(item)
    if (list.length > 2_000) list.splice(0, list.length - 2_000)
    this.pending.set(sessionID, list)
  }

  // Sends are serialized per session, and a flush asked for while one is running runs after it, so a caller that awaits a
  // flush (LLD 13: the idle plan reads what was sent) never resumes before its samples went out.
  flush(sessionID: string): Promise<void> {
    const next = (this.busy.get(sessionID) ?? Promise.resolve()).then(() => this.send(sessionID))
    this.busy.set(sessionID, next)
    void next.finally(() => { if (this.busy.get(sessionID) === next) this.busy.delete(sessionID) })
    return next
  }

  private async send(sessionID: string): Promise<void> {
    try {
      const rec = await this.store.getAgent(sessionID)
      if (!rec) return
      for (let round = 0; round < 6; round++) {
        const cursor = this.cursors.get(sessionID) ?? 0
        const items = (this.pending.get(sessionID) ?? []).filter(i => i.seq > cursor).sort((a, b) => a.seq - b.seq)
        if (items.length === 0) { this.pending.delete(sessionID); return }
        const batch = items.slice(0, USAGE_BATCH_MAX)
        const answer = await this.client.usage(rec.agentID, { cursor, next: batch.at(-1)!.seq, samples: batch.map(i => i.sample) })
        if (!answer) { this.pending.set(sessionID, items); return }
        this.cursors.set(sessionID, "cursor" in answer ? answer.cursor : answer.expected)
        this.pending.set(sessionID, items)
      }
    } catch (e) { this.log.debug(`usage for ${sessionID} not reported`, e) }
  }

  async stop(): Promise<void> {
    clearInterval(this.timer)
    await Promise.all([...this.pending.keys()].map(id => this.flush(id)))
  }
}
