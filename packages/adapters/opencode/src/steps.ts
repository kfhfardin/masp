import { reportSteps, type Logger } from "@masp/adapter-core"
import { stepKindOf, type StepReport } from "@masp/shared"

// LLD 16 §7.3, §7.7: what OpenCode's own events show of a session's turn, for its trail and for the status of what it does
// for other Agents: each tool call as it is made, the text the model writes, the turn's start and end. Sent out of band in
// batches; nothing is added to any request and no model reads it.

type Step = NonNullable<StepReport["steps"]>[number]

// One tool call as a step: its kind, and the path or the start of the command from its input. Never its output. Pure.
export function stepFrom(name: string, inputText: string | undefined): Step {
  let input: Record<string, unknown> = {}
  try { const parsed = inputText ? JSON.parse(inputText) as unknown : {}; if (parsed && typeof parsed === "object") input = parsed as Record<string, unknown> } catch { input = {} }
  const target = [input.filePath, input.file_path, input.path, input.command, input.pattern, input.query, input.url, input.code].find((v) => typeof v === "string" && v) as string | undefined
  const short = name.split(/[./]/).at(-1) ?? name
  return { kind: stepKindOf(name.startsWith("masp") ? name : short), ...(target ? { target: target.slice(0, 400) } : {}) }
}

export interface StepSenderDeps {
  server: string
  headers: (agentID: string) => Record<string, string>
  agentOf: (sessionID: string) => Promise<string | undefined>
  log: Logger
  flushMs?: number
}

export class StepSender {
  private readonly pending = new Map<string, StepReport>()
  private readonly tools = new Map<string, string>()
  private readonly timer: ReturnType<typeof setInterval>
  constructor(private readonly deps: StepSenderDeps) {
    this.timer = setInterval(() => { for (const id of [...this.pending.keys()]) void this.flush(id) }, deps.flushMs ?? 15_000)
    this.timer.unref?.()
  }
  private at(sessionID: string): StepReport {
    let r = this.pending.get(sessionID)
    if (!r) { r = {}; this.pending.set(sessionID, r) }
    return r
  }
  onEvent(sessionID: string, type: string, data: Record<string, unknown> | undefined): void {
    if (type === "session.execution.started") { void this.flush(sessionID).then(() => this.send(sessionID, { turn: "start" })); return }
    if (type === "session.execution.succeeded" || type === "session.execution.failed" || type === "session.execution.interrupted") { this.at(sessionID).turn = "end"; void this.flush(sessionID); return }
    if (type === "session.tool.input.started" && typeof data?.id === "string" && typeof data.name === "string") { this.tools.set(data.id, data.name); return }
    if (type === "session.tool.input.ended" && typeof data?.id === "string") {
      const name = this.tools.get(data.id)
      this.tools.delete(data.id)
      if (name) (this.at(sessionID).steps ??= []).push(stepFrom(name, typeof data.text === "string" ? data.text : undefined))
      return
    }
    if (type === "session.text.ended" && typeof data?.text === "string" && data.text.trim()) { const texts = (this.at(sessionID).texts ??= []); if (texts.length < 20) texts.push(data.text.slice(0, 4000)) }
  }
  async flush(sessionID: string): Promise<void> {
    const report = this.pending.get(sessionID)
    if (!report) return
    this.pending.delete(sessionID)
    await this.send(sessionID, report)
  }
  private async send(sessionID: string, report: StepReport): Promise<void> {
    try {
      const agentID = await this.deps.agentOf(sessionID)
      if (agentID) await reportSteps(this.deps.server, this.deps.headers(agentID), agentID, report)
    } catch (e) { this.deps.log.debug(`steps for ${sessionID} not reported`, e) }
  }
  stop(): void { clearInterval(this.timer) }
}
