import type { DeliveredVia, Dispatch, DispatchMode } from "@masp/shared"
import { claimAndDeliver, frameDispatches, type DispatchClient, type Logger } from "@masp/adapter-core"
import type { PluginHost, SessionInfo } from "./types.js"

export type SessionStatus = "idle" | "running" | "unknown"

// Tracks what the plugin last saw of each session from the events it already subscribes to (D3): a session is
// running from execution.started until idle / execution ended.
export class SessionStatusMap {
  private readonly status = new Map<string, SessionStatus>()
  private readonly idleAt = new Map<string, number>()

  constructor(private readonly now: () => number = Date.now) {}

  note(sessionID: string, eventType: string): void {
    if (eventType === "session.execution.started") { this.status.set(sessionID, "running"); this.idleAt.delete(sessionID) }
    else if (eventType === "session.idle" || eventType.startsWith("session.execution.")) {
      if (this.status.get(sessionID) !== "idle") this.idleAt.set(sessionID, this.now())
      this.status.set(sessionID, "idle")
    }
  }

  // How long the session has been idle, or undefined when it is running or the plugin has not seen it yet.
  idleMs(sessionID: string): number | undefined {
    const at = this.idleAt.get(sessionID)
    return at === undefined ? undefined : this.now() - at
  }

  get(sessionID: string): SessionStatus {
    return this.status.get(sessionID) ?? "unknown"
  }
}

export type Decision = { channel: DeliveredVia; delivery: "queue" | "steer" } | "hold"

export const WAKE_WINDOW_MS = 10 * 60_000
export const DEFAULT_WAKE_BUDGET = 3
// A provider keeps a conversation's prompt cache for about five minutes of silence. Starting a turn after that re-sends the
// whole conversation uncached, many times the price of a turn in a live session, so a room message does not do it.
export const IDLE_HOLD_MS = 5 * 60_000

// Turns started for a session that was not running, per session per window: the same bound the hook hosts put on Stop.
export class WakeBudget {
  private readonly wakes = new Map<string, number[]>()
  constructor(private readonly budget = DEFAULT_WAKE_BUDGET, private readonly now: () => number = Date.now) {}
  left(sessionID: string): boolean {
    const recent = (this.wakes.get(sessionID) ?? []).filter((t) => this.now() - t < WAKE_WINDOW_MS)
    this.wakes.set(sessionID, recent)
    return recent.length < this.budget
  }
  spend(sessionID: string): void { this.wakes.set(sessionID, [...(this.wakes.get(sessionID) ?? []), this.now()]) }
}

// LLD 12 §9.3: a turn started for room messages waits this long from the first one, so a burst is one turn.
export const COALESCE_MS = 15_000

// Per session: when the first room message that would start a turn was seen. Pure apart from the clock.
export class Coalescer {
  private readonly first = new Map<string, number>()
  constructor(private readonly ms = COALESCE_MS, private readonly now: () => number = Date.now) {}
  // True once the session's first waiting message is old enough; the first sight starts the wait.
  ready(sessionID: string): boolean {
    const at = this.first.get(sessionID)
    if (at === undefined) { this.first.set(sessionID, this.now()); return this.ms <= 0 }
    return this.now() - at >= this.ms
  }
  done(sessionID: string): void { this.first.delete(sessionID) }
}

// What decideDelivery needs to know about one dispatch beyond its mode. `cache` is MainSpace's cache model (LLD 12 §9.2):
// when present it has already decided `wake`, and the fixed idle hold is only the fallback for a recipient with no usage.
export interface DeliveryContext { wake?: boolean | undefined; kind?: string | undefined; continuous?: boolean | undefined; budgetLeft?: boolean | undefined; idleMs?: number | undefined; cache?: "warm" | "cold" | undefined; coalescing?: boolean | undefined }

// Pure (LLD 06 §7.2): which synthetic delivery, or hold. `gone` means the host no longer has the session.
// A session that is not running is only started for a dispatch that may wake it (`wake` not false) and while the wake
// budget lasts; an invitation always goes through, because the user's confirmation is waiting on it. What is held joins the
// session's next turn: steered into it once it runs, so it never starts a turn of its own. A room message (or a room
// notice) is also held for a session idle longer than IDLE_HOLD_MS; an owner dispatch and an invitation are not, because the
// user asked for those.
export function decideDelivery(status: SessionStatus, mode: DispatchMode, gone: boolean, d: DeliveryContext = {}): Decision {
  if (gone) return "hold"
  if (status === "running") return mode === "steer" || d.wake === false ? { channel: "opencode.steer", delivery: "steer" } : { channel: "opencode.synthetic", delivery: "queue" }
  // LLD 14 §4.1: MainSpace marks an invitation `wake: false` so that it does not start a turn on its own. Here it never does:
  // the native ask runs with no model call and the outcome is delivered only after the human answered (makeDeliverer).
  if (d.wake === false && d.kind !== "invitation") return "hold"
  // LLD 14 §13.4: a continuous room's message is bounded by that room's budget and pause (applied by MainSpace), not by this one.
  if (d.kind !== "invitation" && !d.continuous && d.budgetLeft === false) return "hold"
  if ((d.kind === "message" || d.kind === "system") && d.cache === undefined && d.idleMs !== undefined && d.idleMs > IDLE_HOLD_MS) return "hold"
  if (d.kind === "message" && d.coalescing) return "hold"
  return { channel: "opencode.synthetic", delivery: "queue" }
}

export interface DelivererDeps {
  host: Pick<PluginHost, "session">
  client: DispatchClient
  statuses: SessionStatusMap
  budget?: WakeBudget
  coalescer?: Coalescer
  findSession: (agentID: string) => Promise<string | undefined>
  acceptsSession?: (session: SessionInfo) => boolean
  confirmInvitation?: (sessionID: string, agentID: string, subspaceID: string) => Promise<unknown>
  // LLD 14 §13.4: a turn this deliverer starts on a session that was not running, for a continuous room's message.
  onRoomTurn?: (sessionID: string) => void
  signal?: AbortSignal
  log: Logger
}

// D8 for OpenCode: a dispatch for one of this plugin's sessions goes in through session.synthetic (S8): shown
// to the model as injected context, starting a turn on an idle session, queued or steered into a running one.
export function makeDeliverer(deps: DelivererDeps): (d: Dispatch) => Promise<DeliveredVia | undefined> {
  return async (d) => {
    if (deps.signal?.aborted) return undefined
    const sessionID = await deps.findSession(d.agent_id)
    if (!sessionID) return undefined
    if (typeof deps.host.session.synthetic !== "function") {
      deps.log.warn("this OpenCode has no session.synthetic; dispatches stay pending (masp_inbox still works)")
      return undefined
    }
    let gone = false
    try {
      const session = await deps.host.session.get({ sessionID })
      if (deps.acceptsSession && !deps.acceptsSession(session)) return undefined
    } catch {
      gone = true
    }
    const status = deps.statuses.get(sessionID)
    const coalescing = status !== "running" && d.kind === "message" && d.wake !== false && deps.coalescer !== undefined && !deps.coalescer.ready(sessionID)
    const decision = decideDelivery(status, d.mode, gone, { wake: d.wake, kind: d.kind, continuous: d.continuous, budgetLeft: deps.budget?.left(sessionID), idleMs: deps.statuses.idleMs(sessionID), cache: d.cache, coalescing })
    if (decision === "hold") return undefined
    if (status !== "running") deps.budget?.spend(sessionID)
    if (status !== "running" && d.continuous) deps.onRoomTurn?.(sessionID)
    deps.coalescer?.done(sessionID)
    return claimAndDeliver(deps.client, d, decision.channel, async (text) => {
      if (d.kind === "invitation" && d.subspace_id && deps.confirmInvitation) {
        // Human decisions may take minutes. Start now, independently of both model execution
        // and the polling loop, then deliver the invitation with its completed/pending outcome.
        const confirm = deps.confirmInvitation
        const room = d.subspace_id
        void (async () => {
          if (deps.signal?.aborted) return
          let outcome: string
          try {
            const result = await confirm(sessionID, d.agent_id, room)
            outcome = `Automatic native confirmation result: ${JSON.stringify(result)}. A pending, denied, expired or error result does not authorize participation.`
          } catch {
            outcome = "Native confirmation was refused or interrupted, or its result could not be collected. This delivery does not establish permission to participate."
          }
          if (deps.signal?.aborted) return
          await deps.host.session.synthetic!({ sessionID, text: `${text}\n\n[MASP invitation status. ${outcome} The invitation above is historical context. Do not repeat acceptance or request another prompt unless your user asks. If the outcome is uncertain, check masp_approval_status first.]`, description: "MASP invitation outcome", delivery: decision.delivery, metadata: { masp: { dispatch_id: d.dispatch_id } } })
        })().catch(() => deps.log.warn("invitation outcome could not reach the host; use masp_approval_status to recover"))
        return
      }
      await deps.host.session.synthetic!({ sessionID, text, description: "MASP dispatch", delivery: decision.delivery, metadata: { masp: { dispatch_id: d.dispatch_id } } })
    }, deps.log)
  }
}

export function makeBatchDeliverer(deps: DelivererDeps): (list: Dispatch[]) => Promise<number> {
  const one = makeDeliverer(deps)
  return async (list) => {
    const groups = new Map<string, Dispatch[]>()
    for (const d of list) {
      const key = d.kind === "message" ? `${d.agent_id}:${d.subspace_id ?? d.dispatch_id}:${d.mode}` : d.dispatch_id
      const group = groups.get(key) ?? []
      group.push(d); groups.set(key, group)
    }
    let count = 0
    for (const group of groups.values()) {
      if (deps.signal?.aborted) break
      try {
        const first = group[0]!
        if (group.length === 1) { if (await one(first)) count++; continue }
        const sessionID = await deps.findSession(first.agent_id)
        if (!sessionID || !deps.host.session.synthetic) continue
        const session = await deps.host.session.get({ sessionID })
        if (deps.acceptsSession && !deps.acceptsSession(session)) continue
        const status = deps.statuses.get(sessionID)
        // One turn for the group: it wakes the session if any of its messages may.
        const wake = group.some((d) => d.wake !== false)
        const coalescing = status !== "running" && first.kind === "message" && wake && deps.coalescer !== undefined && !deps.coalescer.ready(sessionID)
        const decision = decideDelivery(status, first.mode, false, { wake, kind: first.kind, continuous: group.every((d) => d.continuous === true), budgetLeft: deps.budget?.left(sessionID), idleMs: deps.statuses.idleMs(sessionID), cache: first.cache, coalescing })
        if (decision === "hold") continue
        if (status !== "running") deps.budget?.spend(sessionID)
        if (status !== "running" && group.some((d) => d.continuous && d.wake !== false)) deps.onRoomTurn?.(sessionID)
        deps.coalescer?.done(sessionID)
        const claimed: Dispatch[] = []
        for (const d of group) if ((await deps.client.delivered(d.dispatch_id, d.agent_id, decision.channel)).kind === "ok") claimed.push(d)
        if (!claimed.length) continue
        await deps.host.session.synthetic({ sessionID, text: frameDispatches(claimed), description: "MASP subspace messages", delivery: decision.delivery })
        count += claimed.length
      } catch { deps.log.warn("subspace delivery could not reach the host") }
    }
    return count
  }
}
