import type { ActivityClient } from "./client.js"
import type { Logger } from "./log.js"
import type { PluginStore } from "./store.js"

export interface ActivityDeps {
  client: ActivityClient
  store: PluginStore
  log: Logger
  now?: () => number
  // Reports for one session closer together than this are coalesced into the first one.
  throttleMs?: number
}

export const DEFAULT_THROTTLE_MS = 30_000

// Turns a stream of session events into at most one activity report per session per throttle window, addressed to
// the Agent the session was registered as. Sessions not (yet) registered are skipped: registration carries its
// own online event, and the next activity after registration will be reported. A title (session.renamed) is
// never throttled: it is rare and must not be dropped.
export class ActivityReporter {
  private readonly lastReported = new Map<string, number>()
  private readonly now: () => number
  private readonly throttleMs: number

  constructor(private readonly deps: ActivityDeps) {
    this.now = deps.now ?? Date.now
    this.throttleMs = deps.throttleMs ?? DEFAULT_THROTTLE_MS
  }

  // Returns true when a report was sent.
  async report(sessionID: string, title?: string): Promise<boolean> {
    const at = this.now()
    const last = this.lastReported.get(sessionID)
    if (title === undefined && last !== undefined && at - last < this.throttleMs) return false
    const agent = await this.deps.store.getAgent(sessionID)
    if (!agent) return false
    this.lastReported.set(sessionID, at)
    const ok = await this.deps.client.activity(agent.agentID, at, title)
    if (!ok) {
      this.lastReported.delete(sessionID)
      this.deps.log.debug(`activity report for ${sessionID} not delivered; will retry on the next event`)
    }
    return ok
  }
}
