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
  client: {
    idle(agentID: string): Promise<AgentIdle | undefined>
    idleAction(agentID: string, action: IdleAction): Promise<boolean>
    // The Agent's own self-space, read to confirm the checkpoint saved (§6.2 A4).
    subspaceCall(name: string, input: Record<string, unknown>, agentID: string): Promise<unknown>
  }
  agentOf(sessionID: string): Promise<string | undefined>
  isIdle(sessionID: string): boolean
  log: Logger
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
}

// A turn MASP started: which action, when, what the model has written, the tools it called (by call id), whether it called
// one it may not.
interface MaspTurn { step: IdleStep; agentID: string; at: number; started: boolean; enqueued: boolean; text: string; calls: Map<string, string>; refused?: string }

interface State {
  outcome: TurnOutcome
  steps: IdleStep[]                 // what is left of this idle period's plan
  timer?: unknown
  turn?: MaspTurn | undefined
  lastWasMasp: boolean
  compacting: boolean
  planning?: boolean
}

// The only tools a checkpoint may call: the Agent's own self-space (§6.2). OpenCode may prefix a namespace.
const CHECKPOINT_TOOLS = ["masp_field_set", "masp_subspace_say"]
const allowedInCheckpoint = (name: string) => CHECKPOINT_TOOLS.some(t => name === t || name.endsWith("." + t) || name.endsWith("_" + t))
// OpenCode 2.2.0 Code Mode (observed in I63): plugin tools are not offered directly; the model reaches them through `execute`
// with code calling `tools.masp.<name>(…)`. Such code is allowed in a checkpoint only when it does nothing but call those two
// tools (and `search`): no other tool, no HTTP, no way to reach `tools` indirectly.
const CODE_TOOL = "execute"
const SAVED_FIELDS = ["task", "state", "next"]
export function checkpointCode(input: string): boolean {
  let code: unknown
  try { code = (JSON.parse(input) as { code?: unknown }).code } catch { return false }
  if (typeof code !== "string") return false
  const rest = code.replace(/\btools\s*\.\s*masp\s*\.\s*(masp_field_set|masp_subspace_say)\b/g, "")
  return !/\b(tools|fetch|import|require|eval|Function|globalThis|process|Deno|Bun)\b/.test(rest)
}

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
  onEvent(sessionID: string, type: string, data?: { id?: unknown; name?: unknown; text?: unknown }): void {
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
      if (typeof data.id === "string") s.turn.calls.set(data.id, name)
      if (s.turn.step.action === "keepalive") this.abortTurn(sessionID, s, "tool_call")
      else if (name !== CODE_TOOL && !allowedInCheckpoint(name)) this.abortTurn(sessionID, s, "foreign_tool")
      return
    }
    // A Code Mode call is judged by its code, once its input is complete and before it runs.
    if (type === "session.tool.input.ended" && s.turn?.started && typeof data?.id === "string" && s.turn.calls.get(data.id) === CODE_TOOL) {
      if (typeof data.text !== "string" || !checkpointCode(data.text)) this.abortTurn(sessionID, s, "foreign_tool")
      return
    }
    if (type === "session.text.ended" && s.turn?.started && typeof data?.text === "string") { s.turn.text += data.text; return }
    // OpenCode 2.2.0 ends a turn with one of these and sends no `session.idle` after it (observed in I62): the end of a turn
    // starts its idle period. `session.idle` is still honoured for a runtime that sends it.
    if (type === "session.execution.succeeded" || type === "session.execution.failed" || type === "session.execution.interrupted") {
      const outcome: TurnOutcome = type === "session.execution.succeeded" ? "ok" : type === "session.execution.failed" ? "error" : "aborted"
      if (s.compacting) return
      if (s.turn?.started) { void this.finish(sessionID, s, outcome); return }
      if (s.turn) return
      s.outcome = outcome
      this.stopped(sessionID, s)
      return
    }
    if (type === "session.idle" && !s.turn && !s.compacting) this.stopped(sessionID, s)
  }

  private stopped(sessionID: string, s: State): void {
    if (s.timer === undefined && !s.planning) void this.plan(sessionID, s)
  }

  // Work in the session stopped after a turn of its own: plan the idle period. After a MASP turn the rest of the plan continues.
  private async plan(sessionID: string, s: State): Promise<void> {
    if (s.lastWasMasp) { this.schedule(sessionID, s); return }
    s.planning = true
    try {
      const agentID = await this.deps.agentOf(sessionID)
      if (!agentID) return
      const idle = await this.deps.client.idle(agentID)
      if (!idle || s.turn || s.timer !== undefined || !this.deps.isIdle(sessionID)) return
      const plan = idlePlan({ ended_at: this.now(), outcome: s.outcome, masp_turn: false, idle })
      if ("ineligible" in plan) return
      for (const k of plan.skipped) void this.deps.client.idleAction(agentID, { action: k.action, outcome: "skipped", reason: k.reason })
      s.steps = plan.steps
      this.schedule(sessionID, s)
    } finally { s.planning = false }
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
    s.turn = { step, agentID, at: this.now(), started: false, enqueued: false, text: "", calls: new Map() }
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
      this.schedule(sessionID, s)
      return
    }
    // §6.2 A4: nothing is compacted unless the Agent said it saved and its self-space shows it did: `task`, `state` and `next`
    // all written during this checkpoint. A reply alone is not trusted (I63: a model can say "saved" after its saves failed).
    if (!/\bsaved\b/i.test(turn.text.trim().split(/\s+/).slice(-3).join(" ")) || !(await this.savedSince(turn.agentID, turn.at))) {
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

  private async savedSince(agentID: string, at: number): Promise<boolean> {
    try {
      const out = await this.deps.client.subspaceCall("masp_subspace_read", { subspace_id: "self" }, agentID) as { fields?: { name?: unknown; set_at?: unknown }[] }
      // The same machine's clock on both sides; a little slack for the request in flight.
      return SAVED_FIELDS.every(n => (out.fields ?? []).some(f => f.name === n && typeof f.set_at === "number" && f.set_at >= at - 5_000))
    } catch { return false }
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
