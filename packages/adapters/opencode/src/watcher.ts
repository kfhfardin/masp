import type { Logger } from "@masp/adapter-core"
import type { PluginHost, SessionCreatedEvent, SessionRenamedEvent } from "./types.js"

const RESUBSCRIBE_DELAY_MS = 5_000

// Events that mean "this session just did something". Unknown names are ignored by OpenCode with a log line,
// so the list can be broader than any one version supports.
export const ACTIVITY_EVENTS = [
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.step.ended",
  "session.inbox.enqueued",
  "session.usage.updated",
  "session.idle",
  "session.status",
]

// LLD 13 §6: what the idle controller also needs to see of a turn MASP started (its tool calls and its reply). Not activity.
export const IDLE_EVENTS = ["session.tool.input.started", "session.tool.input.ended", "session.text.ended"]

export interface WatcherHandlers {
  // Every event of a session, as it came (LLD 13: the idle controller).
  onEvent?(sessionID: string, type: string, data: Record<string, unknown>): void
  onCreated(data: SessionCreatedEvent["data"]): void
  onRenamed(sessionID: string, title: string): void
  onActivity(sessionID: string, type: string): void
  // LLD 09: the host compacted this session; its next context carries the recovery digest.
  onCompacted?(sessionID: string): void
  // LLD 11: a model step (or the compaction request) ended, with its token counts. The event is passed as it came.
  onUsage?(sessionID: string, event: unknown): void
}

export class SessionWatcher {
  private readonly controller = new AbortController()

  constructor(
    private readonly host: Pick<PluginHost, "event">,
    private readonly log: Logger,
  ) {}

  start(handlers: WatcherHandlers): void {
    const { signal } = this.controller
    const loop = async () => {
      while (!signal.aborted) {
        try {
          for await (const event of this.host.event.subscribe({ types: ["session.created", "session.renamed", "session.compaction.ended", ...ACTIVITY_EVENTS, ...(handlers.onEvent ? IDLE_EVENTS : [])], signal })) {
            const sessionID = event.data?.sessionID
            if (!sessionID) continue
            if (event.type === "session.step.ended" || event.type === "session.compaction.ended") handlers.onUsage?.(sessionID, event)
            handlers.onEvent?.(sessionID, event.type, (event.data ?? {}) as Record<string, unknown>)
            if (IDLE_EVENTS.includes(event.type)) continue
            if (event.type === "session.created") handlers.onCreated((event as SessionCreatedEvent).data)
            else if (event.type === "session.renamed") handlers.onRenamed(sessionID, (event as SessionRenamedEvent).data.title)
            else if (event.type === "session.compaction.ended") handlers.onCompacted?.(sessionID)
            else handlers.onActivity(sessionID, event.type)
          }
        } catch (e) {
          if (signal.aborted) return
          this.log.warn("event stream failed; resubscribing", e)
        }
        if (signal.aborted) return
        this.log.warn("event stream ended; resubscribing")
        await new Promise((r) => setTimeout(r, RESUBSCRIBE_DELAY_MS))
      }
    }
    void loop()
  }

  stop(): void {
    this.controller.abort()
  }
}
