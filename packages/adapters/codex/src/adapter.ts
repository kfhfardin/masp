import { readFileSync } from "node:fs"
import { join } from "node:path"
import { ActivityReporter, RegistrationQueue, reportSteps, reportStepsTake, RosterClient, adapterHeaders, afterCompaction, checkpointStep, claimAndDeliver, newestContext, readTail, nextContext, parseRoomApproval, parseTypedConfirmation, rebuildsContext, roomApprovalLine, silentLogger, typedOutcome, type ContextMark, HOOK_CLIENT_TIMEOUT_MS } from "@masp/adapter-core"
import { Hook, Thread, hostID, normalizeThread } from "./identity.js"
import { readThread, listThreads } from "./discovery.js"
import { findRollout, usageFromRollout } from "./usage.js"
import { turnFromRollout } from "./steps.js"
import { clientFor, dataDir, nativeThreads, threadDir, threadStore, withThread, writeJson, type Enrollment } from "./state.js"

// LLD 13 §7.2: the share of the window above which this Codex compacts after a turn (`config.toml`, set by the installer or by
// the user), so the checkpoint comes just before that compaction. Undefined when the key is absent or unreadable.
export function postTurnShare(home: string): number | undefined {
  try {
    const m = /^model_post_turn_compact_threshold_percent\s*=\s*(\d+)\s*$/m.exec(readFileSync(join(home, "config.toml"), "utf8"))
    const pct = m ? Number(m[1]) : 0
    return pct > 0 && pct < 100 ? pct / 100 : undefined
  } catch { return undefined }
}

export class CodexAdapter {
  constructor(private readonly store: Enrollment) {}
  async register(thread: Thread, origin: "backfill" | "live"): Promise<void> {
    await withThread(this.store, thread.id, async files => {
      writeJson(join(threadDir(this.store, thread.id), "native.json"), thread)
      const request = normalizeThread(this.store.id, thread, origin)
      if (await files.getAgent(request.host_session_id)) return
      const queue = new RegistrationQueue({ client: clientFor(this.store), store: files, log: silentLogger, retry: "next-drain" })
      await files.setPending(request.host_session_id, request)
      await queue.attempt(request, 0)
    })
  }
  async backfill(): Promise<void> {
    const threads = (await listThreads(this.store)).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
    const seen = new Set<string>(), visiting = new Set<string>()
    let deferred = false
    const visit = async (thread: Thread): Promise<void> => {
      if (seen.has(thread.id)) return
      if (visiting.has(thread.id)) throw new Error("CODEX_PARENT_CYCLE")
      visiting.add(thread.id)
      const parent = threads.find(t => t.id === thread.parentThreadId)
      if (parent) await visit(parent)
      try { await this.register(thread, "backfill") } catch { deferred = true }
      seen.add(thread.id); visiting.delete(thread.id)
    }
    for (const thread of threads) await visit(thread)
    if (deferred) throw new Error("HISTORY_DEFERRED")
  }
  async drain(): Promise<void> {
    const deadline = Date.now() + 1000
    for (const id of nativeThreads(this.store)) {
      if (Date.now() > deadline) break
      // A busy thread's queue waits for the next pass; it never stops this hook's own event.
      await withThread(this.store, id, async files => {
        const queue = new RegistrationQueue({ client: clientFor(this.store), store: files, log: silentLogger, retry: "next-drain" })
        for (const request of await files.scanPending()) await queue.attempt(request, 0)
      }).catch((e: unknown) => { if (!(e instanceof Error && e.message === "CODEX_THREAD_BUSY")) throw e })
    }
  }
  // LLD 16 §7.3, §7.7: the turn's start, and at its end what the rollout shows the thread did. Sent after the hook's answer is
  // decided; nothing of it is returned to the model, and a failure only leaves the trail without this turn.
  async handle(value: unknown): Promise<Record<string, unknown>> {
    const out = await this.handleEvent(value)
    try { await this.reportTurn(value, out) } catch { /* the trail is never worth failing a hook */ }
    return out
  }
  // LLD 16 §19: the hook inside a turn. Nothing of the tool call is reported (a turn's steps are read from the rollout at
  // Stop): it asks whether the thread is owed a hand-in and gives it to the running turn as context, at the tail. Only a
  // thread whose context told it its mark is handed one.
  async handIn(value: unknown): Promise<Record<string, unknown>> {
    const input = value as { session_id?: unknown; agent_id?: unknown }
    const id = typeof input.agent_id === "string" ? input.agent_id : typeof input.session_id === "string" ? input.session_id : undefined
    if (!id) return {}
    const record = await threadStore(this.store, id).getAgent(hostID(this.store.id, id))
    if (!record || !(record.meta?.contextMark as ContextMark | undefined)?.midturn) return {}
    const handin = await reportStepsTake(this.store.server, adapterHeaders("codex", dataDir(), this.store.server)(record.agentID), record.agentID, {}, 2_000)
    return handin ? { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: handin } } : {}
  }
  private async reportTurn(value: unknown, out: Record<string, unknown>): Promise<void> {
    const parsed = Hook.safeParse(value)
    if (!parsed.success || (parsed.data.hook_event_name !== "UserPromptSubmit" && parsed.data.hook_event_name !== "Stop")) return
    const id = parsed.data.agent_id ?? parsed.data.session_id
    const record = await threadStore(this.store, id).getAgent(hostID(this.store.id, id))
    if (!record) return
    const headers = adapterHeaders("codex", dataDir(), this.store.server)(record.agentID)
    if (parsed.data.hook_event_name === "UserPromptSubmit") { await reportSteps(this.store.server, headers, record.agentID, { turn: "start" }, 1_500); return }
    let created = Date.now()
    try { created = Thread.parse(JSON.parse(readFileSync(join(threadDir(this.store, id), "native.json"), "utf8"))).createdAt * 1000 } catch { /* look near today */ }
    const path = findRollout(this.store.home, id, created)
    // Only what was written since the last report: a Stop that is held open and then ends reports each part once.
    const mark = join(threadDir(this.store, id), "trail.json")
    let after = -1
    try { after = Number((JSON.parse(readFileSync(mark, "utf8")) as { offset?: unknown }).offset ?? -1) } catch { after = -1 }
    const tail = path ? readTail(path, 256 * 1024) : []
    const turn = turnFromRollout(tail.filter(line => line.offset > after))
    if (tail.length) writeJson(mark, { offset: tail.at(-1)!.offset })
    await reportSteps(this.store.server, headers, record.agentID, { ...(turn.steps.length ? { steps: turn.steps } : {}), ...(turn.texts.length ? { texts: turn.texts } : {}), ...(out.decision === "block" ? {} : { turn: "end" as const }) }, 1_500)
  }
  private async handleEvent(value: unknown): Promise<Record<string, unknown>> {
    const input = Hook.parse(value)
    const child = Boolean(input.agent_id) || input.hook_event_name === "SubagentStart" || input.hook_event_name === "SubagentStop"
    if (!["SessionStart", "UserPromptSubmit", "SubagentStart", "SubagentStop", "Stop", "SessionEnd", "Interrupt"].includes(input.hook_event_name)) return {}
    if (child && !input.agent_id) return {}
    const id = child ? input.agent_id! : input.session_id
    let thread: Thread | undefined
    try { thread = await readThread(this.store, id) }
    catch {
      try { thread = Thread.parse(JSON.parse(readFileSync(join(threadDir(this.store, id), "native.json"), "utf8"))) }
      catch {
        // The pinned host emits SessionStart only for root conversations; empty roots may not yet be in its metadata DB.
        if (input.hook_event_name !== "SessionStart" || !["startup", "fork", "clear"].includes(input.source ?? "")) return {}
        thread = { id, sessionId: id, parentThreadId: null, cwd: input.cwd, cliVersion: this.store.hostVersion, createdAt: Math.floor(Date.now() / 1000), updatedAt: Math.floor(Date.now() / 1000), modelProvider: "unknown", model: input.model, source: "cli" }
      }
    }
    // Hook session_id on nested children is the tree root, so parentage comes only from native metadata.
    if (child && !thread.parentThreadId) return {}
    await this.register(thread, "live")
    return withThread(this.store, id, async files => {
      const key = hostID(this.store.id, id)
      const record = await files.getAgent(key)
      if (!record) return {}
      const client = clientFor(this.store)
      // LLD 14 §4.6 (Q16): the human's typed confirmation, taken here and blocked before the model sees it. Not a user turn.
      const typed = input.hook_event_name === "UserPromptSubmit" ? parseTypedConfirmation(input.prompt) : undefined
      if (typed) return { decision: "block", reason: typedOutcome(await client.typedAnswer(record.agentID, typed.code, typed.decision)) }
      // LLD 14 §13.4: `approved` lets the rooms this Agent owns continue past the budget's hold; the prompt reaches the model as usual.
      const approvedLine = input.hook_event_name === "UserPromptSubmit" && parseRoomApproval(input.prompt) ? roomApprovalLine(await client.continueRooms(record.agentID)) : undefined
      const reporter = new ActivityReporter({ client, store: files, log: silentLogger })
      // The prompt is never reported (LLD 09 §16). A compaction marks the next context for the recovery digest.
      await reporter.report(key, thread.name?.slice(0, 256), { force: input.hook_event_name === "SessionStart" || input.hook_event_name === "UserPromptSubmit", compacted: input.hook_event_name === "SessionStart" && input.source === "compact", prompt: input.hook_event_name === "UserPromptSubmit", ended: input.hook_event_name === "SessionEnd" })
      if (input.hook_event_name === "SessionEnd" || input.hook_event_name === "Interrupt") return {}
      // LLD 13 §7.2: after the host compacted, the next compaction may have its own checkpoint.
      if (input.hook_event_name === "SessionStart" && input.source === "compact" && (record.meta?.checkpoint !== undefined || record.meta?.checkpointed !== undefined)) await files.setAgent(key, { ...record, meta: afterCompaction(record.meta) })
      const stop = input.hook_event_name === "Stop" || input.hook_event_name === "SubagentStop"
      // LLD 13 §7.2 Codex step 3: a turn ending close to the host's compaction is continued once for the Agent to save its place.
      // Only when no dispatch continues it; read from the rollout's tail, which states the window.
      const checkpoint = async (): Promise<Record<string, unknown>> => {
        if (input.hook_event_name !== "Stop") return {}
        const current = await files.getAgent(key) ?? record
        const out = await checkpointStep(client, {
          agentID: record.agentID, active: input.stop_hook_active === true, meta: current.meta, now: Date.now(), share: postTurnShare(this.store.home),
          context: () => {
            const path = findRollout(this.store.home, id, thread!.createdAt * 1000)
            return path ? newestContext(usageFromRollout(readTail(path), { provider: thread!.modelProvider, model: thread!.model ?? "unknown" })) : undefined
          },
        })
        if (out.meta) await files.setAgent(key, { ...current, meta: out.meta })
        return out.block ? { decision: "block", reason: out.block } : {}
      }
      const wakes = Array.isArray(record.meta?.wakes) ? record.meta.wakes.filter((v): v is number => typeof v === "number" && Date.now() - v < 600_000) : []
      if (stop && input.stop_hook_active) return checkpoint()
      const parts: string[] = approvedLine ? [approvedLine] : []
      if (!stop) {
        const roster = new RosterClient({ base: this.store.server, timeoutMs: HOOK_CLIENT_TIMEOUT_MS, log: silentLogger, cacheMs: 0, authHeaders: adapterHeaders("codex", dataDir(), this.store.server) })
        const view = await roster.get({ force: true, agentID: record.agentID })
        if (view) {
          const prev = record.meta?.contextMark as ContextMark | undefined
          const next = nextContext(prev, view, record.agentID, { force: input.hook_event_name === "SessionStart" && rebuildsContext(input.source) })
          if (JSON.stringify(next.mark) !== JSON.stringify(prev)) await files.setAgent(key, { ...record, meta: { ...record.meta, contextMark: next.mark } })
          if (next.text) parts.push(next.text)
        }
      }
      const pending = await client.pending({ agentID: record.agentID }) ?? []
      // At most 3 continued turns per 10 minutes, except for a continuous room's messages, which that room's budget bounds (LLD 14 §13.4).
      if (stop && wakes.length >= 3 && !pending.filter(d => d.wake !== false).every(d => d.continuous === true)) return checkpoint()
      // A dispatch marked wake: false never continues a turn on its own; it rides along with one that does, or the next prompt.
      if (stop && !pending.some(d => d.wake !== false)) return checkpoint()
      for (const dispatch of pending) await claimAndDeliver(client, dispatch, stop ? "codex.stop" : "codex.context", async text => { parts.push(text) }, silentLogger)
      if (!parts.length) return stop ? checkpoint() : {}
      if (stop) {
        await files.setAgent(key, { ...record, meta: { ...record.meta, wakes: [...wakes, Date.now()] } })
        return { decision: "block", reason: parts.join("\n\n") }
      }
      return { hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext: parts.join("\n\n") } }
    })
  }
}
