import type { ActivityClient } from "./client.js"
import type { Logger } from "./log.js"
import type { AdapterStore } from "./store.js"

export interface ActivityDeps {
  client: ActivityClient
  store: AdapterStore
  log: Logger
  now?: () => number
  // Reports for one session closer together than this are coalesced into the first one.
  throttleMs?: number
}

export const DEFAULT_THROTTLE_MS = 30_000

// Turns a stream of session events into at most one activity report per session per throttle window, addressed to
// the Agent the session was registered as. Sessions not (yet) registered are skipped: registration carries its
// own online event, and the next activity after registration will be reported. A title is never throttled: it
// is rare and must not be dropped. Throttle state lives in the store so a per-event adapter keeps it too.
export class ActivityReporter {
  private readonly now: () => number
  private readonly throttleMs: number

  constructor(private readonly deps: ActivityDeps) {
    this.now = deps.now ?? Date.now
    this.throttleMs = deps.throttleMs ?? DEFAULT_THROTTLE_MS
  }

  // Returns true when a report was sent. `force` bypasses the throttle for one-off signals (a session ending);
  // a title and a compaction (LLD 09: the next context carries the recovery digest) are never throttled either.
  // The user's own prompt text is never reported (LLD 09 §16).
  // `prompt` (LLD 12 §9.4): this activity is a new prompt from the user, which resets the waiting bound; never throttled.
  async report(hostSessionID: string, title?: string, opts: { force?: boolean; compacted?: boolean; prompt?: boolean; ended?: boolean } = {}): Promise<boolean> {
    const at = this.now()
    const agent = await this.deps.store.getAgent(hostSessionID)
    if (!agent) return false
    const last = await this.deps.store.getLastReported(hostSessionID)
    if (title === undefined && !opts.compacted && !opts.prompt && !opts.ended && !opts.force && last !== undefined && at - last < this.throttleMs) return false
    await this.deps.store.setLastReported(hostSessionID, at)
    const ok = await this.deps.client.activity(agent.agentID, at, title, opts.compacted, opts.prompt, opts.ended)
    if (!ok) {
      await this.deps.store.setLastReported(hostSessionID, undefined)
      this.deps.log.debug(`activity report for ${hostSessionID} not delivered; will retry on the next event`)
    }
    return ok
  }
}
