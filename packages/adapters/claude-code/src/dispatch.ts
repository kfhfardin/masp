import type { ActivityReporter, AdapterStore, Logger, RegistrationQueue } from "@masp/adapter-core"
import type { ClaudeRequestBuilder } from "./builder.js"
import { firstTimestampFrom, titleFrom } from "./transcript.js"
import type { HookInput, SessionStartInput, SubagentInput } from "./types.js"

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
}

// One hook event in, the right registration or activity report out (LLD §8.4). Every method is safe to call
// for an event the adapter has never seen: an unknown session is registered first, so sessions that were open
// when `masp setup` ran, and any missed SessionStart, still end up in MainSpace.
export class HookDispatcher {
  private readonly now: () => number
  private readonly readHead: (path: string) => string[] | undefined
  private readonly budgetMs: number

  constructor(private readonly deps: DispatchDeps) {
    this.now = deps.now ?? Date.now
    this.readHead = deps.readHead ?? (() => undefined)
    this.budgetMs = deps.budgetMs ?? 5_000
  }

  async handle(input: HookInput): Promise<void> {
    switch (input.hook_event_name) {
      case "SessionStart":
        return this.sessionStart(input as SessionStartInput)
      case "SubagentStart":
        return this.subagentStart(input as SubagentInput)
      case "SubagentStop": {
        const sub = input as SubagentInput
        await this.ensureSubagent(sub)
        await this.deps.reporter.report(sub.agent_id, undefined, { force: true })
        return
      }
      case "UserPromptSubmit":
      case "Stop":
      case "SessionEnd": {
        await this.ensureSession(input)
        const title = input.hook_event_name === "Stop" ? await this.discoverTitle(input) : undefined
        await this.deps.reporter.report(input.session_id, title, { force: input.hook_event_name === "SessionEnd" })
        return
      }
      default:
        this.deps.log.debug(`ignoring ${input.hook_event_name}`)
    }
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
    if (source === "resume" || source === "compact") await this.deps.reporter.report(input.session_id, input.session_title, { force: true })
  }

  private async subagentStart(input: SubagentInput): Promise<void> {
    if (await this.known(input.agent_id)) return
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

  // Claude Code names a session after its first exchange by appending an ai-title record to the transcript;
  // there is no hook for it, so the first Stop after that reads it. Done once per session (meta.titled).
  private async discoverTitle(input: HookInput): Promise<string | undefined> {
    const rec = await this.deps.store.getAgent(input.session_id)
    if (!rec || rec.meta?.titled === true) return undefined
    const head = this.head(input.transcript_path)
    const title = head ? titleFrom(head) : undefined
    if (title === undefined) return undefined
    await this.deps.store.setAgent(input.session_id, { ...rec, meta: { ...rec.meta, titled: true } })
    return title
  }

  private async register(req: Parameters<RegistrationQueue["enqueue"]>[0], id: string, titled: boolean): Promise<void> {
    if (titled) {
      const existing = await this.deps.store.getAgent(id)
      if (existing) await this.deps.store.setAgent(id, { ...existing, meta: { ...existing.meta, titled: true } })
    }
    await this.deps.queue.enqueue(req)
    await this.deps.queue.idle(this.budgetMs)
    if (titled) {
      const rec = await this.deps.store.getAgent(id)
      if (rec && rec.meta?.titled !== true) await this.deps.store.setAgent(id, { ...rec, meta: { ...rec.meta, titled: true } })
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
