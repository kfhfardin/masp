import { KEEP_INSTRUCTIONS, afterCompaction, checkpointStep, claimAndDeliver, type CheckpointClient, coldResumeLine, nextContext, rebuildsContext, type ActivityReporter, type ContextMark, type AdapterStore, type DispatchClient, type Logger, type RegistrationQueue, type RosterClient } from "@masp/adapter-core"
import type { AgentIdle, Dispatch } from "@masp/shared"
import type { ClaudeRequestBuilder } from "./builder.js"
import { firstTimestampFrom, titleFrom } from "./transcript.js"
import type { HookInput, SessionStartInput, StopInput, SubagentInput } from "./types.js"
import { DEFAULT_WAKE_BUDGET, stopDecision } from "./wake.js"

export interface DispatchDeps {
  store: AdapterStore
  queue: RegistrationQueue
  reporter: ActivityReporter
  builder: ClaudeRequestBuilder
  log: Logger
  now?: () => number
  // The first lines of a transcript, or undefined when the file does not exist (yet). Injected so the unit test
  // needs no files.
  readHead?: (path: string) => string[] | undefined
  // How long one event may wait for its own registration to land before the process exits (ms).
  budgetMs?: number
  // Box 2 (LLD 05 §8.1): the active table, injected once when a context starts or is rebuilt; later only a new invitation or waiting secret.
  roster?: RosterClient | undefined
  rosterMaxLines?: number | undefined
  // Box 6 Part 1 (LLD 06 §8): pending dispatches delivered as context on the sync hooks, or by blocking Stop.
  dispatch?: DispatchClient | undefined
  wakeBudget?: number | undefined
  // LLD 13: the Agent's idle inputs (its compaction floor), read under the adapter credential.
  idle?: { idle(agentID: string): Promise<AgentIdle | undefined> } | undefined
  // LLD 13 §7.2 step 4: the Stop checkpoint, and the newest request's context read from the transcript's tail.
  checkpoint?: { client: CheckpointClient; context(transcriptPath: string): { context: number; window?: number | undefined } | undefined } | undefined
  // LLD 17 §9.1: the start catalogue, after the session is registered and before its context block is built, so the
  // block of a first session already holds what its folders bring.
  onStart?: ((sessionID: string, input: SessionStartInput) => Promise<void>) | undefined
}

// What the hook prints for Claude Code, if anything: `additionalContext` reaches the model on the sync events.
export interface HookOutput {
  additionalContext?: string
  // LLD 13 §7.2: a line shown to the user only (SessionStart), and the instructions for a compaction's summary (PreCompact).
  systemMessage?: string
  compactInstructions?: string
  // Stop only: block the stop so Claude continues the turn with `reason` as its input (LLD 06 §8.2).
  decision?: "block"
  reason?: string
}

// One hook event in, the right registration or activity report out (LLD 04 §8.4), plus the Box 2 context
// (LLD 05 §8.1). Every method is safe to call for an event the adapter has never seen: an unknown session is
// registered first, so sessions that were open when `masp setup` ran, and any missed SessionStart, still end up
// in MainSpace.
export class HookDispatcher {
  private readonly now: () => number
  private readonly readHead: (path: string) => string[] | undefined
  private readonly budgetMs: number

  constructor(private readonly deps: DispatchDeps) {
    this.now = deps.now ?? Date.now
    this.readHead = deps.readHead ?? (() => undefined)
    this.budgetMs = deps.budgetMs ?? 5_000
  }

  async handle(input: HookInput): Promise<HookOutput | undefined> {
    switch (input.hook_event_name) {
      case "SessionStart": {
        const start = input as SessionStartInput
        await this.sessionStart(start)
        try { await this.deps.onStart?.(input.session_id, start) } catch (e) { this.deps.log.debug("start catalogue failed", e) }
        // On compaction the context was rebuilt: inject again regardless of the etag.
        const out = await this.context(input.session_id, { force: rebuildsContext(start.source) })
        const line = await this.coldResume(start)
        return line ? { ...out, systemMessage: line } : out
      }
      // LLD 13 §7.2 step 1: every compaction of a MASP Agent keeps its place in the summary. Nothing else is added.
      case "PreCompact":
        return (await this.deps.store.getAgent(input.session_id)) ? { compactInstructions: KEEP_INSTRUCTIONS } : undefined
      case "SubagentStart":
        await this.subagentStart(input as SubagentInput)
        return undefined
      case "SubagentStop": {
        const sub = input as SubagentInput
        await this.ensureSubagent(sub)
        await this.deps.reporter.report(sub.agent_id, undefined, { force: true })
        return undefined
      }
      case "UserPromptSubmit": {
        await this.ensureSession(input)
        // A new user turn is fresh activity, reported at once; the prompt itself is never reported (LLD 09 §16).
        await this.deps.reporter.report(input.session_id, undefined, { force: true, prompt: true })
        return this.context(input.session_id, { force: false })
      }
      case "Stop": {
        await this.ensureSession(input)
        await this.deps.reporter.report(input.session_id, await this.discoverTitle(input))
        return (await this.wake(input as StopInput)) ?? this.checkpoint(input as StopInput)
      }
      case "SessionEnd": {
        await this.ensureSession(input)
        await this.deps.reporter.report(input.session_id, undefined, { force: true, ended: true })
        return undefined
      }
      default:
        this.deps.log.debug(`ignoring ${input.hook_event_name}`)
        return undefined
    }
  }

  // The active table for this session when its context starts or is rebuilt (forced), then only what needs the model to act (nextContext);
  // then any pending dispatches, each claimed (delivered, once) before it is printed (LLD 06 §8.1).
  private async context(sessionID: string, opts: { force: boolean }): Promise<HookOutput | undefined> {
    const rec = await this.deps.store.getAgent(sessionID)
    if (!rec) return undefined
    const parts: string[] = []
    if (this.deps.roster) {
      const view = await this.deps.roster.get({ force: true, agentID: rec.agentID })
      if (view) {
        const prev = rec.meta?.contextMark as ContextMark | undefined
        const next = nextContext(prev, view, rec.agentID, { force: opts.force, maxLines: this.deps.rosterMaxLines })
        if (JSON.stringify(next.mark) !== JSON.stringify(prev)) {
          const { rosterEtag: _old, ...meta } = rec.meta ?? {}
          await this.deps.store.setAgent(sessionID, { ...rec, meta: { ...meta, contextMark: next.mark } })
        }
        if (next.text) parts.push(next.text)
      }
    }
    for (const d of await this.pendingFor(rec.agentID)) {
      await claimAndDeliver(this.deps.dispatch!, d, "claude-code.context", async (text) => { parts.push(text) }, this.deps.log)
    }
    return parts.length ? { additionalContext: parts.join("\n\n") } : undefined
  }

  private async pendingFor(agentID: string): Promise<Dispatch[]> {
    if (!this.deps.dispatch) return []
    return (await this.deps.dispatch.pending({ agentID })) ?? []
  }

  // Stop (LLD 06 §8.2): a session finishing a turn is continued with its pending dispatches as the reason, within
  // the wake budget and never when this Stop is itself the result of a block.
  private async wake(input: StopInput): Promise<HookOutput | undefined> {
    const rec = await this.deps.store.getAgent(input.session_id)
    if (!rec || !this.deps.dispatch) return undefined
    const pending = await this.pendingFor(rec.agentID)
    const wakes = Array.isArray(rec.meta?.wakes) ? (rec.meta.wakes as number[]) : []
    // A dispatch marked wake: false waits for the user's next turn; when something else continues the turn it rides along.
    const decision = stopDecision(pending.some((d) => d.wake !== false) ? pending : [], wakes, input.stop_hook_active === true, this.now(), this.deps.wakeBudget ?? DEFAULT_WAKE_BUDGET)
    if (decision.kind === "continue") return undefined
    const claimed: string[] = []
    for (const d of pending) await claimAndDeliver(this.deps.dispatch, d, "claude-code.stop", async (text) => { claimed.push(text) }, this.deps.log)
    if (claimed.length === 0) return undefined
    await this.deps.store.setAgent(input.session_id, { ...rec, meta: { ...rec.meta, wakes: decision.wakes } })
    return { decision: "block", reason: claimed.join("\n\n") }
  }

  // LLD 13 §7.2 step 4: a turn ending close to the host's compaction is continued once for the Agent to save its place.
  private async checkpoint(input: StopInput): Promise<HookOutput | undefined> {
    const rec = await this.deps.store.getAgent(input.session_id)
    const cp = this.deps.checkpoint
    if (!rec || !cp) return undefined
    const path = input.transcript_path
    const out = await checkpointStep(cp.client, { agentID: rec.agentID, active: input.stop_hook_active === true, meta: rec.meta, now: this.now(), context: () => path ? cp.context(path) : undefined })
    if (out.meta) await this.deps.store.setAgent(input.session_id, { ...rec, meta: out.meta })
    return out.block ? { decision: "block", reason: out.block } : undefined
  }

  // LLD 13 §7.2 step 5: a resume the host reports as cold, at or above the Agent's compaction floor (never below half the
  // window), gets one line for the user. It reaches no model and decides nothing.
  private async coldResume(input: SessionStartInput): Promise<string | undefined> {
    if ((input.source !== "resume" && input.source !== "fork") || input.prompt_cache_likely_expired !== true || typeof input.context_tokens !== "number") return undefined
    const rec = await this.deps.store.getAgent(input.session_id)
    const idle = rec && this.deps.idle ? await this.deps.idle.idle(rec.agentID) : undefined
    return idle && input.context_tokens >= idle.floor ? coldResumeLine(input.context_tokens) : undefined
  }

  private async known(id: string): Promise<boolean> {
    return Boolean((await this.deps.store.getAgent(id)) ?? (await this.deps.store.getPending(id)))
  }

  private async sessionStart(input: SessionStartInput): Promise<void> {
    const source = input.source ?? "startup"
    if (!(await this.known(input.session_id))) {
      // resume/compact: the session began earlier; its transcript knows when. startup/fork/clear: now.
      const head = source === "resume" || source === "compact" ? this.head(input.transcript_path) : undefined
      const createdAt = (head && firstTimestampFrom(head)) ?? this.now()
      const title = head ? titleFrom(head) : undefined
      await this.register(this.deps.builder.fromSession(input, { createdAt, updatedAt: this.now() }, title), input.session_id, title !== undefined)
      return
    }
    // A session registered by backfill or by an earlier release says once that it has this release's tools.
    await this.deps.queue.claimTools(this.deps.builder.fromSession(input, { createdAt: this.now(), updatedAt: this.now() }, undefined))
    if (source === "compact") {
      const rec = await this.deps.store.getAgent(input.session_id)
      if (rec?.meta && (rec.meta.checkpoint !== undefined || rec.meta.checkpointed !== undefined)) await this.deps.store.setAgent(input.session_id, { ...rec, meta: afterCompaction(rec.meta) })
    }
    if (source === "resume" || source === "compact") await this.deps.reporter.report(input.session_id, input.session_title, { force: true, compacted: source === "compact" })
  }

  private async subagentStart(input: SubagentInput): Promise<void> {
    if (await this.known(input.agent_id)) { await this.deps.queue.claimTools(this.deps.builder.fromSubagent(input, this.now())); return }
    await this.register(this.deps.builder.fromSubagent(input, this.now()), input.agent_id, Boolean(input.agent_type))
  }

  private async ensureSubagent(input: SubagentInput): Promise<void> {
    if (!(await this.known(input.agent_id))) await this.subagentStart(input)
  }

  // A session event for a session we never saw start: register it as live, with what the transcript says.
  private async ensureSession(input: HookInput): Promise<void> {
    if (await this.known(input.session_id)) return
    const head = this.head(input.transcript_path)
    const createdAt = (head && firstTimestampFrom(head)) ?? this.now()
    const title = head ? titleFrom(head) : undefined
    await this.register(this.deps.builder.fromSession(input, { createdAt, updatedAt: this.now() }, title), input.session_id, title !== undefined)
  }

  // Claude Code names a session after its first exchange by appending an ai-title record to the transcript, and
  // a /rename appends a custom-title record; there is no hook for either, so every Stop glances at the transcript
  // head and reports the title when it differs from the last one reported (meta.title).
  private async discoverTitle(input: HookInput): Promise<string | undefined> {
    const rec = await this.deps.store.getAgent(input.session_id)
    if (!rec) return undefined
    const head = this.head(input.transcript_path)
    const title = head ? titleFrom(head) : undefined
    if (title === undefined || title === rec.meta?.title) return undefined
    await this.deps.store.setAgent(input.session_id, { ...rec, meta: { ...rec.meta, title } })
    return title
  }

  private async register(req: Parameters<RegistrationQueue["enqueue"]>[0], id: string, titled: boolean): Promise<void> {
    await this.deps.queue.enqueue(req)
    await this.deps.queue.idle(this.budgetMs)
    if (titled && req.title !== undefined) {
      const rec = await this.deps.store.getAgent(id)
      if (rec && rec.meta?.title !== req.title) await this.deps.store.setAgent(id, { ...rec, meta: { ...rec.meta, title: req.title } })
    }
  }

  private head(path: string | undefined): string[] | undefined {
    if (!path) return undefined
    try {
      return this.readHead(path)
    } catch {
      return undefined
    }
  }
}
