import type { Logger } from "./log.js"
import type { PluginHost, SessionCreatedEvent } from "./types.js"

const RESUBSCRIBE_DELAY_MS = 5_000

export class SessionWatcher {
  private readonly controller = new AbortController()

  constructor(
    private readonly host: Pick<PluginHost, "event">,
    private readonly log: Logger,
  ) {}

  start(onSession: (event: SessionCreatedEvent["data"]) => void): void {
    const { signal } = this.controller
    const loop = async () => {
      while (!signal.aborted) {
        try {
          for await (const event of this.host.event.subscribe({ types: ["session.created"], signal })) {
            if (event.type === "session.created" && event.data?.sessionID) onSession(event.data)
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
