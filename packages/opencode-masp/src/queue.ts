import type { RegisterRequest } from "@masp/shared"
import type { RegisterClient } from "./client.js"
import type { Logger } from "./log.js"
import type { PluginStore } from "./store.js"

export interface QueueDeps {
  client: RegisterClient
  store: PluginStore
  log: Logger
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
  random?: () => number
}

const MAX_DELAY_MS = 30_000

// Durable, sequential registration with retry. A request is persisted under pending/<sessionID> before the
// first attempt and removed only on success or on a permanent (400) rejection; nothing is ever abandoned.
interface Item {
  req: RegisterRequest
  n: number
}

export class RegistrationQueue {
  private readonly timers = new Map<string, unknown>()
  private readonly queue: Item[] = []
  private sending = false
  private stopped = false
  private readonly now: () => number
  private readonly setTimer: (fn: () => void, ms: number) => unknown
  private readonly clearTimer: (handle: unknown) => void
  private readonly random: () => number

  constructor(private readonly deps: QueueDeps) {
    this.now = deps.now ?? Date.now
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
    this.clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>))
    this.random = deps.random ?? Math.random
  }

  async enqueue(req: RegisterRequest): Promise<void> {
    await this.deps.store.setPending(req.host_session_id, req)
    this.push(req, 0)
  }

  async drain(): Promise<number> {
    const pending = await this.deps.store.scanPending()
    for (const req of pending) this.push(req, 0)
    return pending.length
  }

  stop(): void {
    this.stopped = true
    for (const h of this.timers.values()) this.clearTimer(h)
    this.timers.clear()
    this.queue.length = 0
  }

  // Exposed for the unit test; everything else goes through enqueue/drain.
  async attempt(req: RegisterRequest, n: number): Promise<void> {
    if (this.stopped) return
    const out = await this.deps.client.register(req)
    if (out.kind === "ok") {
      await this.deps.store.setAgent(req.host_session_id, { agentID: out.value.agent_id, registeredAt: this.now() })
      await this.deps.store.removePending(req.host_session_id)
      if (n > 0) this.deps.log.info(`registered ${req.host_session_id} as ${out.value.agent_id} after ${n} retries`)
      else this.deps.log.debug(`registered ${req.host_session_id} as ${out.value.agent_id}`)
      return
    }
    if (out.kind === "permanent") {
      this.deps.log.error(`registration rejected for ${req.host_session_id}`, out.issues)
      await this.deps.store.removePending(req.host_session_id)
      return
    }
    if (n === 0) this.deps.log.info(`MainSpace unreachable (${out.reason}); will retry ${req.host_session_id}`)
    const handle = this.setTimer(() => {
      this.timers.delete(req.host_session_id)
      this.push(req, n + 1)
    }, this.delay(n))
    this.timers.set(req.host_session_id, handle)
  }

  delay(n: number): number {
    const base = Math.min(MAX_DELAY_MS, 1_000 * 2 ** n)
    return Math.round(base * (0.8 + this.random() * 0.4))
  }

  private push(req: RegisterRequest, n: number): void {
    if (this.stopped) return
    this.queue.push({ req, n })
    void this.pump()
  }

  // One in flight at a time so backfill lands oldest-first and the server sees a parent before its children.
  private async pump(): Promise<void> {
    if (this.sending) return
    this.sending = true
    try {
      while (!this.stopped && this.queue.length > 0) {
        const { req, n } = this.queue.shift()!
        try {
          await this.attempt(req, n)
        } catch (e) {
          this.deps.log.warn(`attempt failed unexpectedly for ${req.host_session_id}`, e)
        }
      }
    } finally {
      this.sending = false
    }
  }

  // Resolves when nothing is queued or in flight (timers waiting to retry do not count). Used by setup and tests.
  async idle(): Promise<void> {
    while (this.sending || this.queue.length > 0) await new Promise((r) => setTimeout(r, 5))
  }
}
