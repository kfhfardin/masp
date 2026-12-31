import { BACKOFF_BASE_MS, BACKOFF_MAX_MS } from "./defaults.js"
import { TOOLS_CONTRACT, type RegisterRequest } from "@masp/shared"
import type { RegisterClient } from "./client.js"
import type { Logger } from "./log.js"
import type { AdapterStore } from "./store.js"

// "timers": a long-lived adapter retries on its own with exponential backoff.
// "next-drain": a per-event adapter leaves the request pending; drain() at its next invocation retries it.
export type RetryMode = "timers" | "next-drain"

export interface QueueDeps {
  client: RegisterClient
  store: AdapterStore
  log: Logger
  retry?: RetryMode | undefined
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
  random?: () => number
}

const MAX_DELAY_MS = BACKOFF_MAX_MS

// Durable, sequential registration with retry. A request is persisted under pending/<id> before the first
// attempt and removed only on success or on a permanent (400) rejection; nothing is ever abandoned.
interface Item {
  req: RegisterRequest
  n: number
}

export class RegistrationQueue {
  private readonly timers = new Map<string, unknown>()
  private readonly queue: Item[] = []
  private sending = false
  private stopped = false
  private readonly retry: RetryMode
  private readonly now: () => number
  private readonly setTimer: (fn: () => void, ms: number) => unknown
  private readonly clearTimer: (handle: unknown) => void
  private readonly random: () => number

  constructor(private readonly deps: QueueDeps) {
    this.retry = deps.retry ?? "timers"
    this.now = deps.now ?? Date.now
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
    this.clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>))
    this.random = deps.random ?? Math.random
  }

  async enqueue(req: RegisterRequest): Promise<void> {
    await this.deps.store.setPending(req.host_session_id, req)
    this.push(req, 0)
  }

  // Re-attempts everything pending. With a budget, resolves when the budget elapses even if items remain
  // (they stay pending for the next drain); without one, resolves once the pending items have been pushed.
  async drain(budgetMs?: number): Promise<number> {
    const pending = await this.deps.store.scanPending()
    for (const req of pending) this.push(req, 0)
    if (budgetMs !== undefined) await this.idle(budgetMs)
    return pending.length
  }

  stop(): void {
    this.stopped = true
    for (const h of this.timers.values()) this.clearTimer(h)
    this.timers.clear()
    this.queue.length = 0
  }

  // LLD 15 §6.1: MainSpace learns which tools a session has only from a live registration. A session this adapter already
  // holds, registered by backfill or by an earlier release, says so once when it runs live with this release's tools: the
  // Agent stays the same and only its tools are recorded (the start rules of LLD 17 depend on them).
  async claimTools(req: RegisterRequest): Promise<void> {
    const rec = await this.deps.store.getAgent(req.host_session_id)
    if (!rec || req.origin !== "live" || Number(rec.meta?.toolsContract ?? 0) >= TOOLS_CONTRACT) return
    if ((await this.deps.client.register(req)).kind !== "ok") return
    const now = await this.deps.store.getAgent(req.host_session_id)
    if (now) await this.deps.store.setAgent(req.host_session_id, { ...now, meta: { ...now.meta, toolsContract: TOOLS_CONTRACT } })
  }

  // Exposed for the unit test; everything else goes through enqueue/drain.
  async attempt(req: RegisterRequest, n: number): Promise<void> {
    if (this.stopped) return
    const out = await this.deps.client.register(req)
    if (out.kind === "ok") {
      const existing = await this.deps.store.getAgent(req.host_session_id)
      const meta = req.origin === "live" ? { ...existing?.meta, toolsContract: TOOLS_CONTRACT } : existing?.meta
      await this.deps.store.setAgent(req.host_session_id, {
        agentID: out.value.agent_id,
        registeredAt: this.now(),
        ...(meta ? { meta } : {}),
      })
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
    if (this.retry === "next-drain") return   // stays in pending/; the next drain() picks it up
    const handle = this.setTimer(() => {
      this.timers.delete(req.host_session_id)
      this.push(req, n + 1)
    }, this.delay(n))
    this.timers.set(req.host_session_id, handle)
  }

  delay(n: number): number {
    const base = Math.min(MAX_DELAY_MS, BACKOFF_BASE_MS * 2 ** n)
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

  // Resolves when nothing is queued or in flight (timers waiting to retry do not count), or when the budget
  // elapses. Used by setup, per-event adapters and tests.
  async idle(budgetMs?: number): Promise<void> {
    const deadline = budgetMs === undefined ? Infinity : Date.now() + budgetMs
    while ((this.sending || this.queue.length > 0) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5))
  }
}
