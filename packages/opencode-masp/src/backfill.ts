import type { RegistrationBuilder } from "./builder.js"
import type { Logger } from "./log.js"
import type { RegistrationQueue } from "./queue.js"
import type { PluginStore } from "./store.js"
import type { PluginHost, SessionInfo } from "./types.js"

export interface BackfillDeps {
  host: Pick<PluginHost, "session">
  store: PluginStore
  builder: RegistrationBuilder
  queue: RegistrationQueue
  log: Logger
  now?: () => number
}

// Registers every session OpenCode knows about, all projects, oldest first. Safe to run on every start:
// sessions already in agents/ or pending/ are skipped. backfillDone is written only after a complete listing.
export class Backfill {
  constructor(private readonly deps: BackfillDeps) {}

  async run(): Promise<number> {
    const sessions = await this.listAll()
    sessions.sort((a, b) => a.time.created - b.time.created || a.id.localeCompare(b.id))

    let enqueued = 0
    for (const s of sessions) {
      if (await this.deps.store.getAgent(s.id)) continue
      if (await this.deps.store.getPending(s.id)) continue
      await this.deps.queue.enqueue(this.deps.builder.build(s, "backfill"))
      enqueued++
    }
    await this.deps.store.setBackfillDone((this.deps.now ?? Date.now)(), enqueued)
    return enqueued
  }

  // No directory filter: every project. Two passes because the default listing may exclude archived sessions.
  private async listAll(): Promise<SessionInfo[]> {
    const seen = new Map<string, SessionInfo>()
    for (const archived of [undefined, true] as const) {
      let cursor: string | undefined
      do {
        const page = await this.deps.host.session.list({ limit: 100, cursor, archived })
        for (const s of page.data) seen.set(s.id, s)
        cursor = page.cursor?.next ?? undefined
      } while (cursor)
    }
    return [...seen.values()]
  }
}
