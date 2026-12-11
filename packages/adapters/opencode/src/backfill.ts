import { PORT_SESSION_TITLE } from "@masp/adapter-core"
import type { RegistrationBuilder } from "./builder.js"
import type { SessionLister } from "./lister.js"
import type { Logger, RegistrationQueue } from "@masp/adapter-core"
import type { PluginStore } from "./store.js"
import type { PluginHost, SessionInfo } from "./types.js"

export interface BackfillDeps {
  host: Pick<PluginHost, "session">
  store: PluginStore
  builder: RegistrationBuilder
  queue: RegistrationQueue
  log: Logger
  now?: () => number
  // Fallback when the runtime has no ctx.session.list (OpenCode < 2.2.0): the service's HTTP API (lister.ts).
  fallbackLister?: SessionLister | undefined
}

export class BackfillUnsupported extends Error {
  override readonly name = "BackfillUnsupported"
  constructor() {
    super("this OpenCode runtime has no session.list and no service registration to query; backfill needs OpenCode 2.2.0 or a running background service")
  }
}

// Registers every session OpenCode knows about, all projects, oldest first. Safe to run on every start:
// sessions already in agents/ or pending/ are skipped. backfillDone is written only after a complete listing.
export class Backfill {
  constructor(private readonly deps: BackfillDeps) {}

  private lister(): SessionLister | undefined {
    const native = this.deps.host.session.list
    if (typeof native === "function") return (input) => native(input)
    return this.deps.fallbackLister
  }

  supported(): boolean {
    return this.lister() !== undefined
  }

  async run(): Promise<number> {
    if (!this.supported()) throw new BackfillUnsupported()
    const sessions = await this.listAll()
    sessions.sort((a, b) => a.time.created - b.time.created || a.id.localeCompare(b.id))

    let enqueued = 0
    for (const s of sessions) {
      if (await this.deps.store.getAgent(s.id)) continue
      if (await this.deps.store.getPending(s.id)) continue
      // LLD 16 §7.2: a Port's own session is not a thread.
      if (s.title === PORT_SESSION_TITLE) continue
      await this.deps.queue.enqueue(this.deps.builder.build(s, "backfill"))
      enqueued++
    }
    await this.deps.store.setBackfillDone((this.deps.now ?? Date.now)(), enqueued)
    return enqueued
  }

  // No directory filter: every project. Two passes because the default listing may exclude archived sessions.
  private async listAll(): Promise<SessionInfo[]> {
    const list = this.lister()!
    const seen = new Map<string, SessionInfo>()
    for (const archived of [undefined, true] as const) {
      let cursor: string | undefined
      do {
        const page = await list({ limit: 100, cursor, archived })
        for (const s of page.data) seen.set(s.id, s)
        cursor = page.cursor?.next ?? undefined
      } while (cursor)
    }
    return [...seen.values()]
  }
}
