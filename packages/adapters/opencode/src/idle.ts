import type { AgentIdle, IdleAction, SampleKind } from "@masp/shared"
import { CLOSEOUT_TEXT, KEEPALIVE_TEXT, idlePlan, type IdleStep, type Logger } from "@masp/adapter-core"
import type { PluginHost } from "./types.js"

// LLD 13 §6 on OpenCode: when work in a session stops, keep its cache warm through a short break with one keep-alive per
// cache lifetime, then close it out (the Agent saves its place, the host compacts) while the cache is still warm. The plan
// is `idlePlan`, the same for every host; this class only runs it. Every step is cancelled by any turn MASP did not start,
// and a turn MASP started never makes the session eligible again (A1c).

export type TurnOutcome = "ok" | "error" | "aborted"

export interface IdleDeps {
  host: { session: Pick<PluginHost["session"], "synthetic" | "compact" | "interrupt"> }
  client: { idle(agentID: string): Promise<AgentIdle | undefined>; idleAction(agentID: string, action: IdleAction): Promise<boolean> }
  agentOf(sessionID: string): Promise<string | undefined>
  isIdle(sessionID: string): boolean
  log: Logger
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
}

// A turn MASP started: which action, what the model has written, whether it called a tool it may not.
interface MaspTurn { step: IdleStep; agentID: string; started: boolean; enqueued: boolean; text: string; refused?: string }

interface State {
  outcome: TurnOutcome
  steps: IdleStep[]                 // what is left of this idle period's plan
  timer?: unknown
  turn?: MaspTurn | undefined
  lastWasMasp: boolean
  compacting: boolean
}

// The only tools a checkpoint may call: the Agent's own self-space (§6.2). OpenCode may prefix a namespace.
const CHECKPOINT_TOOLS = ["masp_field_set", "masp_subspace_say"]
const allowedInCheckpoint = (name: string) => CHECKPOINT_TOOLS.some(t => name === t || name.endsWith("." + t) || name.endsWith("_" + t))

export class IdleController {
  private readonly states = new Map<string, State>()
  private readonly now: () => number
  private readonly setTimer: (fn: () => void, ms: number) => unknown
  private readonly clearTimer: (handle: unknown) => void

  constructor(private readonly deps: IdleDeps) {
    this.now = deps.now ?? Date.now
    this.setTimer = deps.setTimer ?? ((fn, ms) => { const t = setTimeout(fn, ms); (t as { unref?: () => void }).unref?.(); return t })
    this.clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>))
  }

  private state(sessionID: string): State {
    let s = this.states.get(sessionID)
    if (!s) { s = { outcome: "ok", steps: [], lastWasMasp: false, compacting: false }; this.states.set(sessionID, s) }
    return s
  }

  // §8: the requests of a turn MASP started are marked, so the report counts them apart and the budget can be kept.
  kindOf(sessionID: string): SampleKind | undefined {
    const turn = this.states.get(sessionID)?.turn
    return turn?.started ? turn.step.action : undefined
  }

  // One event of the session, as the watcher received it. `data` is the event's data object.
  onEvent(sessionID: string, type: string, data?: { name?: unknown; text?: unknown }): void {
    const s = this.state(sessionID)
    // The first message queued after MASP's own is the user's (or a dispatch): a running keep-alive or checkpoint stops.
    if (type === "session.inbox.enqueued" && s.turn) {
      if (s.turn.enqueued) this.cancel(sessionID, s, "user")
      else s.turn.enqueued = true
      return
    }
    if (type === "session.execution.started") {
      if (s.compacting) return
      if (s.turn && !s.turn.started) { s.turn.started = true; return }
      // A turn MASP did not start: the user, a dispatch, anything. Everything pending is cancelled (A3).
      this.cancel(sessionID, s, "user")
      s.lastWasMasp = false
      return
    }
    if (type === "session.tool.input.started" && s.turn?.started && typeof data?.name === "string") {
      const name = data.name
      if (s.turn.step.action === "keepalive" || !allowedInCheckpoint(name)) this.abortTurn(sessionID, s, s.turn.step.action === "keepalive" ? "tool_call" : "foreign_tool")
      return
    }
    if (type === "session.text.ended" && s.turn?.started && typeof data?.text === "string") { s.turn.text += data.text; return }
    if (type === "session.execution.succeeded" || type === "session.execution.failed" || type === "session.execution.interrupted") {
      const outcome: TurnOutcome = type === "session.execution.succeeded" ? "ok" : type === "session.execution.failed" ? "error" : "aborted"
      if (s.turn?.started) void this.finish(sessionID, s, outcome)
      else if (!s.turn) s.outcome = outcome
      return
    }
    if (type === "session.idle" && !s.turn && !s.compacting && !s.timer) void this.plan(sessionID, s)
  }

  // The session went idle after a turn of its own: plan the idle period. After a MASP turn the rest of the plan continues.
  private async plan(sessionID: string, s: State): Promise<void> {
    if (s.lastWasMasp) { this.schedule(sessionID, s); return }
    const agentID = await this.deps.agentOf(sessionID)
    if (!agentID) return
    const idle = await this.deps.client.idle(agentID)
    if (!idle || s.turn || s.timer || !this.deps.isIdle(sessionID)) return
    const plan = idlePlan({ ended_at: this.now(), outcome: s.outcome, masp_turn: false, idle })
    if ("ineligible" in plan) return
    for (const k of plan.skipped) void this.deps.client.idleAction(agentID, { action: k.action, outcome: "skipped", reason: k.reason })
    s.steps = plan.steps
    this.schedule(sessionID, s)
  }

  private schedule(sessionID: string, s: State): void {
    const step = s.steps.shift()
    if (!step) return
    s.timer = this.setTimer(() => { s.timer = undefined; void this.run(sessionID, s, step) }, Math.max(0, step.at - this.now()))
  }

  // A step runs only on a session that is still idle, with nothing of MASP's already running (A3).
  private async run(sessionID: string, s: State, step: IdleStep): Promise<void> {
    const agentID = await this.deps.agentOf(sessionID)
    if (!agentID || s.turn || !this.deps.isIdle(sessionID) || typeof this.deps.host.session.synthetic !== "function") return
    if (step.action === "closeout" && typeof this.deps.host.session.compact !== "function") {
      void this.deps.client.idleAction(agentID, { action: "closeout", outcome: "skipped", reason: "no_compact" })
      return
    }
    s.turn = { step, agentID, started: false, enqueued: false, text: "" }
    s.lastWasMasp = true
    try {
      await this.deps.host.session.synthetic({ sessionID, text: step.action === "keepalive" ? KEEPALIVE_TEXT : CLOSEOUT_TEXT, description: step.action === "keepalive" ? "MASP keep-alive" : "MASP close-out", delivery: "queue", metadata: { masp: { idle: step.action } } })
    } catch {
      s.turn = undefined
      void this.deps.client.idleAction(agentID, { action: step.action, outcome: "failed", reason: "host" })
    }
  }

  private async finish(sessionID: string, s: State, outcome: TurnOutcome): Promise<void> {
    const turn = s.turn!
    s.turn = undefined
    const { action } = turn.step
    if (turn.refused || outcome !== "ok") {
      s.steps = []
      void this.deps.client.idleAction(turn.agentID, { action, outcome: turn.refused ? "failed" : outcome === "aborted" ? "aborted" : "failed", reason: turn.refused ?? outcome })
      return
    }
    if (action === "keepalive") {
      void this.deps.client.idleAction(turn.agentID, { action, outcome: "done" })
      return
    }
    // §6.2 A4: nothing is compacted unless the Agent said it saved.
    if (!/\bsaved\b/i.test(turn.text.trim().split(/\s+/).slice(-3).join(" "))) {
      s.steps = []
      void this.deps.client.idleAction(turn.agentID, { action, outcome: "failed", reason: "not_saved" })
      return
    }
    // The user may have come back during the checkpoint; then the conversation is left uncompacted.
    if (!this.deps.isIdle(sessionID)) { void this.deps.client.idleAction(turn.agentID, { action, outcome: "aborted", reason: "user" }); return }
    s.compacting = true
    try {
      await this.deps.host.session.compact!({ sessionID })
      void this.deps.client.idleAction(turn.agentID, { action, outcome: "done" })
    } catch {
      void this.deps.client.idleAction(turn.agentID, { action, outcome: "failed", reason: "compact" })
    } finally { s.compacting = false; s.steps = [] }
  }

  private abortTurn(sessionID: string, s: State, reason: string): void {
    if (!s.turn) return
    s.turn.refused = reason
    void this.deps.host.session.interrupt?.({ sessionID })?.catch(() => {})
  }

  // A3: a prompt cancels the pending step, and stops a keep-alive or checkpoint that is still running. A compaction that
  // has begun runs to completion.
  private cancel(sessionID: string, s: State, reason: string): void {
    if (s.timer !== undefined) { this.clearTimer(s.timer); s.timer = undefined }
    s.steps = []
    s.outcome = "ok"
    if (s.turn && !s.compacting) {
      const { agentID, step } = s.turn
      s.turn = undefined
      // `resume` lets the user's queued prompt run once MASP's turn has stopped.
      void this.deps.host.session.interrupt?.({ sessionID, resume: true })?.catch(() => {})
      void this.deps.client.idleAction(agentID, { action: step.action, outcome: "aborted", reason })
    }
  }

  stop(): void {
    for (const s of this.states.values()) if (s.timer !== undefined) this.clearTimer(s.timer)
    this.states.clear()
  }
}
