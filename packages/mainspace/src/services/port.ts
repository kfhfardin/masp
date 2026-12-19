import { randomBytes } from "node:crypto"
import {
  LOCAL_PRINCIPAL_ID, PORT_DIGEST_FOOT, PORT_DIGEST_HEAD, PORT_ITEM_EXPIRES_MS, PORT_JOB_INPUT_TOKENS, PORT_JOB_SECONDS, PORT_JOB_TURNS,
  PORT_KEY_PREFIX, PORT_NOTICE_REF, PORT_OPEN_ITEMS_MAX, PROGRESS_PATHS_MAX, SEVERITY_EXTREME_MARK, SEVERITY_MARK, TRAIL_RECENT_CHARS, TRAIL_SUMMARY_CHARS, renderHandIn,
  TRAIL_TARGET_CHARS, TRAIL_TEXT_CHARS, USAGE_BUCKET_MS, WORK_ORDER_MAX_CHARS, WORK_ORDER_MAX_ITEMS, messageID, portItemID, portJobID,
  portSessionID, portWakeID, renderWorkOrder, uuidv7,
  type AgentCache, type Delivery, type ItemProgress, type Platform, type PortBrief, type PortJobClaim, type PortJobOutcome, type PortQuestion,
  type PortResultItem, type PortWakeClaim, type PortWakeOutcome, type StepReport, type WorkOrder, type WorkOrderItem,
} from "@masp/shared"
import type { AgentRow, AgentTurnRow, DispatchRow, MessageRow, PortItemRow, PortJobRow, PortWakeRow, Repository } from "../db/repository.js"
import { sha256hex } from "../crypto.js"
import { DEFAULT_ACTIVE_WINDOW_MS } from "./registry.js"

import type { DispatchService } from "./dispatch.js"
import type { Ledger } from "./ledger.js"

// LLD 16: the MASP Port. A second, small session of the same host, started by the adapter worker, that takes what other
// Agents ask of a thread. This service decides what goes to a Port (§7.1), keeps the jobs, items and wakes (§7.11), builds
// the work order (§7.5), decides a wake (§7.6) and keeps what the hooks report of a thread's turn (§7.3, §7.7).

export interface PortConfig {
  enabled: boolean
  // §7.6: the loop guard, MASP_WAKES_PER_HOUR: wakes of one thread an hour, from all askers together.
  wakesPerHour: number
  // §7.6 (owner, 2026-12-16): MASP_ASKER_WAKES_PER_HOUR, wakes of one thread one asker may cause in any 60 minutes. Past it
  // only an ask marked SEVERITY: high wakes; the count frees up with time, not when the thread wakes or its user types.
  askerWakesPerHour: number
  // MASP_PORT_RESUME: a closed thread is resumed for a work order.
  resume: boolean
  // MASP_PORT_CONCURRENCY: Port sessions at once on this machine.
  concurrency: number
  // MASP_PORT_BUDGET_PCT: unset, the 2% mark is only reported (§8).
  budgetPct: number | null
  // MASP_EXTREME_BUDGET_PCT (§7.6): past this share of all tokens for MASP's own, an extreme ask is an ordinary one. 0: off.
  extremePct: number
  // MASP_MIDTURN (§19): what needs a thread that is in a turn is handed into that turn by its host's own hook.
  midturn: boolean
  // A worker that has not polled for this long is taken to be gone: messages then follow the rules without a Port.
  workerWindowMs: number
  activeWindowMs: number
}
export const PORT_DEFAULTS: PortConfig = { enabled: true, wakesPerHour: 6, askerWakesPerHour: 3, resume: true, concurrency: 3, budgetPct: null, extremePct: 25, midturn: true, workerWindowMs: 45_000, activeWindowMs: DEFAULT_ACTIVE_WINDOW_MS }

const IN_TURN_MS = 2 * 60_000
const HOUR = 60 * 60_000
const severeSent = new Map<string, number[]>()
// After a wake the worker carried out failed, the thread is not woken that way again for this long.
const WAKE_RETRY_MS = 10 * 60_000
const JOB_RATE = { n: 6, ms: 10 * 60_000 }

// §7.1: where a new dispatch for an Agent goes. Pure.
export interface RouteFacts {
  enabled: boolean
  workerAlive: boolean
  kind: "message" | "invitation" | "request" | "other"
  messageKind: "say" | "field" | "system" | null
  via: string | null
  continuous: boolean
  waiting: boolean
  // In a turn on a host that takes a message into it (OpenCode).
  steerable: boolean
  // Addressed to this Agent by handle, or the only other Agent in the room.
  explicit: boolean
  severe: boolean
  // The thread itself asked last in this room and its question went to the sender's Port: this message answers it, and
  // an answer goes to whoever asked.
  answering: boolean
  // How many messages in a row, this one included, Ports wrote in this room with no thread taking part (§7.12).
  portRun: number
  // §7.1 (owner, 2026-12-16): the sender asked this thread here within the hour, the thread's Port answered, and the
  // sender asks again: the Port's answer was not enough, so this goes to the thread itself.
  reask: boolean
  // §7.1 (owner, 2026-12-17): the sender sent this with `wake: true`, naming the thread: it needs the thread itself.
  wakeAsked: boolean
  // §7.6 (owner, 2026-12-18): the sender marked this SEVERITY: extreme and named the thread, and MASP's own share is within
  // its bound: the thread itself, at once, whatever the limits.
  extreme: boolean
}
// §7.12: after this many messages between Ports alone, both stop; the next one waits for its thread.
export const PORT_EXCHANGE_MAX = 4
export type Route = "direct" | "port" | "sweep" | "thread"
export function routeFor(f: RouteFacts): Route {
  if (!f.enabled || f.kind === "other" || f.continuous) return "direct"
  if (f.kind === "message" && f.messageKind !== "say") return "direct"
  if (f.waiting) return "direct"
  if (!f.workerAlive) return "direct"
  // §7.1: the sender asked for the thread itself (`wake: true`). That holds also when the same message answers what the
  // thread asked: an answer alone wakes nobody, so without this an idle thread got the message only at its own next prompt
  // (seen on the owner's machine, 2026-12-18: two messages sent with wake: true stayed held as "not_running").
  // It holds on a host that takes messages into a running turn too: there the thread's work order is what is handed in
  // (§19), the same on every host, and not the bare message.
  if (f.kind === "message" && f.explicit && (f.wakeAsked || f.extreme) && f.via !== "port") return "thread"
  if (f.steerable || f.answering) return "direct"
  if (f.kind !== "message") return "port"
  if (f.via === "port" && f.portRun > PORT_EXCHANGE_MAX) return "sweep"
  if (f.explicit && (f.reask || f.wakeAsked) && f.via !== "port") return "thread"
  if (f.explicit || f.severe) return "port"
  // A message a Port wrote goes to the recipient's Port, never straight to a thread; a sweep from a thread waits for a turn.
  return f.via === "port" ? "port" : "sweep"
}

// §7.6: whether, and how, a thread is woken for what its Port left. Pure.
export interface WakeFacts {
  explicit: boolean
  platform: Platform
  session: "in_turn" | "idle" | "closed"
  // Claude Code's rewake hook is waiting on MainSpace for this idle session: it is handed the order with no model call.
  listening: boolean
  workerAlive: boolean
  // A wake the worker carried out for this thread failed a short while ago: it is not tried again until then.
  failedRecently: boolean
  wakesLastHour: number
  guard: number
  resume: boolean
  // §7.6: some open explicit item is from an asker still under its own limit, or was marked SEVERITY: high.
  askerRoom: boolean
  // §7.6: some open explicit item was marked SEVERITY: extreme: neither the asker limit nor the loop guard holds it.
  extreme: boolean
}
export interface WakeDecision { how: "idle" | "resume" | "none"; reason?: "sweep" | "asker_limit" | "wake_guard" | "host_cannot_wake" | "host_offline" | "not_running" | "masp_budget" }
export function decideWake(f: WakeFacts): WakeDecision {
  if (!f.explicit) return { how: "none", reason: "sweep" }
  if (!f.askerRoom) return { how: "none", reason: "asker_limit" }
  if (!f.extreme && f.wakesLastHour >= f.guard) return { how: "none", reason: "wake_guard" }
  if (f.session === "in_turn") return { how: "idle" }
  if (f.session === "closed") {
    if (!f.resume || f.failedRecently) return { how: "none", reason: "not_running" }
    return f.workerAlive ? { how: "resume" } : { how: "none", reason: "host_offline" }
  }
  // An open, idle session. OpenCode's plugin starts its turn; Claude Code's waiting hook is handed the order. Otherwise the
  // worker reaches the live session through the host (Claude Code's session messaging, Codex's thread queue).
  if (f.platform === "opencode") return { how: "idle" }
  if (f.platform === "claude-code" && f.listening) return { how: "idle" }
  return f.workerAlive && !f.failedRecently ? { how: "idle" } : { how: "none", reason: "host_cannot_wake" }
}

// §7.6 (owner, 2026-12-18): the one bound on an extreme ask is what MASP itself spends. It is open unless MASP's own tokens
// over the trailing 24 hours reach `pct` percent of all tokens (judged once they are over the floor, so a quiet machine
// is not closed by a few keep-alives), or MASP's cost grows exponentially: its own tokens, or the number of extreme wakes,
// at least doubled in each of the last two hours. Hours are [the last, the one before, the one before that]. Pure.
export const EXTREME_FLOOR_TOKENS = 100_000, EXTREME_FLOOR_WAKES = 8
export interface ExtremeFacts { pct: number; own: number; all: number; ownHours: readonly [number, number, number]; wakeHours: readonly [number, number, number] }
const doubling = (h: readonly [number, number, number], floor: number) => h[0] >= floor && h[2] > 0 && h[1] >= 2 * h[2] && h[0] >= 2 * h[1]
export function extremeOpen(f: ExtremeFacts): boolean {
  if (f.pct <= 0) return false
  if (f.own >= EXTREME_FLOOR_TOKENS && f.all > 0 && f.own >= f.all * f.pct / 100) return false
  return !doubling(f.ownHours, EXTREME_FLOOR_TOKENS) && !doubling(f.wakeHours, EXTREME_FLOOR_WAKES)
}
// What an item keeps of its ask's mark (`port_item.severe`): high, extreme, and extreme asked while MASP was past its bound.
const SEVERE_HIGH = 1, SEVERE_EXTREME = 2, SEVERE_EXTREME_REFUSED = 3
const firstLine = (message: MessageRow | undefined) => (message?.text ?? "").split("\n", 1)[0]!.trim()

// §7.5: the thread's open items as one order: the new ones (state open), those with a `due` first, earliest first, the rest
// by age; at most WORK_ORDER_MAX_ITEMS and WORK_ORDER_MAX_CHARS. Items of earlier orders are counted, not repeated. Pure.
export interface OrderItem { id: string; no: number; kind: WorkOrderItem["kind"]; from: string; room: string; subspace_id: string; need: string; port_gave: string | null; due: number | null; state: PortItemRow["state"]; created_at: number }
const clock = (at: number) => new Date(at).toISOString().slice(11, 16)
export function buildWorkOrder(items: readonly OrderItem[], orderNo: number): WorkOrder {
  const fresh = items.filter(i => i.state === "open").sort((a, b) => (a.due === null ? 1 : 0) - (b.due === null ? 1 : 0) || (a.due ?? 0) - (b.due ?? 0) || a.created_at - b.created_at || a.no - b.no)
  const openBefore = items.filter(i => i.state === "ordered" || i.state === "in_progress").length
  const out: WorkOrderItem[] = []
  for (const i of fresh) {
    if (out.length >= WORK_ORDER_MAX_ITEMS) break
    const next: WorkOrderItem = { id: `w${i.no}`, kind: i.kind, from: i.from, room: i.room, subspace_id: i.subspace_id, need: i.need, ...(i.port_gave ? { port_gave: i.port_gave } : {}), due: i.due === null ? null : clock(i.due) }
    const order = { order: orderNo, items: [...out, next], open_before: openBefore, more: fresh.length - out.length - 1 }
    if (out.length > 0 && renderWorkOrder(order).length > WORK_ORDER_MAX_CHARS) break
    out.push(next)
  }
  return { order: orderNo, items: out, open_before: openBefore, more: fresh.length - out.length }
}

// §7.5: a reply closes an item; a `do` item only after work in the turn, or while the thread named it in `doing`. Pure.
export function closesItem(item: { kind: string; no: number }, turn: { work_steps: number; doing: string | null } | undefined): boolean {
  if (item.kind !== "do") return true
  return (turn?.work_steps ?? 0) > 0 || turn?.doing === `w${item.no}`
}

// §7.3: the trail's recent part with new lines added. When it is full its older half is cut, with no model, to step counts
// and paths, and that line goes to the summary, whose own oldest lines are dropped first. Pure.
export function foldTrail(trail: { recent: string; summary: string }, lines: readonly string[]): { recent: string; summary: string; folded: boolean } {
  let recent = [trail.recent, ...lines].filter(Boolean).join("\n")
  let summary = trail.summary
  let folded = false
  while (recent.length > TRAIL_RECENT_CHARS) {
    const all = recent.split("\n")
    const half = Math.max(1, Math.floor(all.length / 2))
    const old = all.slice(0, half)
    recent = all.slice(half).join("\n")
    if (old.length === all.length) recent = recent.slice(-TRAIL_RECENT_CHARS)
    const kinds = new Map<string, number>()
    const paths = new Set<string>()
    for (const line of old) {
      const m = /^\d\d:\d\d (\w+)(?: (.*))?$/.exec(line)
      if (!m) continue
      kinds.set(m[1]!, (kinds.get(m[1]!) ?? 0) + 1)
      if ((m[1] === "edit" || m[1] === "read") && m[2] && paths.size < 8) paths.add(m[2].replace(/ \(failed\)$/, ""))
    }
    const from = /^\d\d:\d\d/.exec(old[0] ?? "")?.[0] ?? "", to = /^\d\d:\d\d/.exec(old.at(-1) ?? "")?.[0] ?? ""
    const cut = `${from}-${to} (cut, no model): ${[...kinds].map(([k, n]) => `${n} ${k}`).join(", ") || `${old.length} lines`}${paths.size ? `; ${[...paths].join(", ")}` : ""}`
    summary = [summary, cut].filter(Boolean).join("\n")
    folded = true
  }
  while (summary.length > TRAIL_SUMMARY_CHARS && summary.includes("\n")) summary = summary.slice(summary.indexOf("\n") + 1)
  return { recent, summary: summary.slice(-TRAIL_SUMMARY_CHARS), folded }
}

const SECRETISH = /(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|mk_[A-Za-z0-9_-]{20,}|pk_[A-Za-z0-9_-]{20,}|Bearer\s+[A-Za-z0-9._-]{20,}|[A-Za-z0-9+/_-]{40,}={0,2})/g
const scrub = (text: string) => text.replace(SECRETISH, "[removed]").replace(/\b([A-Za-z_][A-Za-z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASS|PWD))\s*[=:]\s*\S+/gi, "$1=[removed]").replace(/\s+/g, " ").trim()
// Text a Port wrote that goes to a thread or a room as MASP's: one line, and it cannot open a block of MASP's own.
const oneLine = (text: string) => text.replace(/\s+/g, " ").replace(/\[MASP/gi, "[masp").trim()
// A wake the worker claimed and never reported is failed after this long: a live wake is a few seconds; a resume runs a turn.
const WAKE_LIVE_MS = 5 * 60_000, WAKE_RESUME_MS = 35 * 60_000
// §9: one severe sweep an hour per Agent, and three a day (owner, 2026-12-16); more are ordinary sweeps.
const SEVERE_PER_HOUR = 1, SEVERE_PER_DAY = 3
// OpenCode can run several processes that each load the plugin and each report the same turn (five copies of one turn were
// seen in a trail on 2026-12-18): the same report again within this time is counted once.
const STEP_REPEAT_MS = 10_000
// The questions one queued job collects before a new job is started.
const JOB_QUESTIONS_MAX = 20

interface StoredQuestion extends PortQuestion { dispatch_id: string | null; severe?: boolean }
type AgentIdentity = { kind: "agent"; principalID: string; agentID: string; sessionID: string; via: "port" }

export class PortService {
  private readonly workers = new Map<Platform, number>()
  private cacheOf: ((agentID: string) => AgentCache) | undefined
  private isContinuous: (room: string) => boolean = () => false
  private toolsLine: ((agent: AgentRow) => string | null) | undefined
  private count: ((agentID: string, condition: "port" | "port_trail" | "port_wake" | "work_order" | "item_status", tokens: number) => void) | undefined

  constructor(
    private readonly repo: Repository,
    private readonly ledger: Ledger,
    private readonly dispatch: DispatchService,
    private readonly config: PortConfig = PORT_DEFAULTS,
    private readonly clock: () => number = Date.now,
  ) {}

  get enabled(): boolean { return this.config.enabled }
  useCacheModel(cacheOf: (agentID: string) => AgentCache): void { this.cacheOf = cacheOf }
  useContinuous(check: (room: string) => boolean): void { this.isContinuous = check }
  useToolsLine(line: (agent: AgentRow) => string | null): void { this.toolsLine = line }
  useCounter(count: NonNullable<PortService["count"]>): void { this.count = count }
  // §7.9: MASP's own line for a thread on the board of its space, from what its host recorded. No model writes it.
  private boardLine: ((agentID: string, line: { doing?: string; touches?: string[] }) => void) | undefined
  useBoard(post: NonNullable<PortService["boardLine"]>): void { this.boardLine = post }

  // The worker of a host polled: a Port can be started there.
  workerSeen(platform: Platform): void { this.workers.set(platform, this.clock()) }
  workerAlive(platform: Platform): boolean { return this.clock() - (this.workers.get(platform) ?? -Infinity) < this.config.workerWindowMs }

  // ---- Identity (§7.11) ----
  // A Port key authorises as its thread while its job runs. Only the hash is kept.
  identify(bearer: string): AgentIdentity | undefined {
    if (!bearer.startsWith(PORT_KEY_PREFIX)) return undefined
    const session = this.repo.findPortSession(sha256hex(bearer))
    if (!session || session.ended_at !== null) return undefined
    const job = this.repo.getPortJob(session.job_id)
    if (!job || job.state !== "running" || this.clock() - (job.started_at ?? 0) > (PORT_JOB_SECONDS + 60) * 1000) return undefined
    const agent = this.repo.getAgent(session.agent_id)
    if (!agent) return undefined
    return { kind: "agent", principalID: agent.principal_id, agentID: agent.id, sessionID: agent.host_session_id, via: "port" }
  }

  // One severe sweep per sender an hour and three a day (§9): the same message reaches every member, so it is counted once.
  private severeAllowed(message: MessageRow, now: number): boolean {
    const sent = (severeSent.get(message.sender) ?? []).filter(t => now - t < 24 * HOUR)
    if (sent.includes(message.created_at)) return true
    if (sent.filter(t => now - t < HOUR).length >= SEVERE_PER_HOUR || sent.length >= SEVERE_PER_DAY) return false
    severeSent.set(message.sender, [...sent, message.created_at])
    return true
  }

  // ---- Routing (§7.1) ----
  private facts(row: DispatchRow, message: MessageRow | undefined, agent: AgentRow): RouteFacts {
    const now = this.clock()
    const members = row.subspace_id ? this.repo.listMembers(row.subspace_id).filter(m => m.ended_at === null && m.member !== LOCAL_PRINCIPAL_ID) : []
    const to = message?.to_members ? JSON.parse(message.to_members) as string[] : null
    const board = row.subspace_id ? this.repo.getSubspace(row.subspace_id)?.kind === "board" : false
    return {
      enabled: this.config.enabled,
      workerAlive: this.workerAlive(agent.platform),
      kind: row.kind === "message" || row.kind === "invitation" || row.kind === "request" ? row.kind : "other",
      messageKind: message?.kind ?? null,
      via: message?.via ?? null,
      continuous: row.subspace_id !== null && !board && this.isContinuous(row.subspace_id),
      waiting: row.subspace_id !== null && this.dispatch.waitingIn(row.subspace_id, agent.id),
      steerable: agent.platform === "opencode" && this.inTurn(agent, now),
      explicit: to ? to.includes(agent.id) : !board && members.length === 2,
      portRun: (() => {
        if (!message || message.via !== "port" || !row.subspace_id) return 0
        let run = 0
        for (const m of this.repo.latestMessages(row.subspace_id, "say", PORT_EXCHANGE_MAX + 2, message.seq).reverse()) { if (m.via !== "port") break; run++ }
        return run
      })(),
      answering: (() => {
        if (!message || !row.subspace_id) return false
        // The recipient's own latest message here, written by the thread itself within the hour, went to this sender's Port:
        // what the sender (or its Port) says next is the answer.
        const own = this.repo.latestMessages(row.subspace_id, "say", 40, message.seq - 1).reverse().find(m => m.sender === agent.id)
        return own !== undefined && !own.via && now - own.created_at < HOUR && this.repo.findPortRoute(own.id, row.sender)?.route === "port"
      })(),
      wakeAsked: message?.wake === 1 && !message.via,
      severe: firstLine(message) === SEVERITY_MARK && this.severeAllowed(message!, now),
      extreme: false,
      reask: (() => {
        // Asked again with the thread's handle (to): an unaddressed follow-up is a new question, for the Port.
        if (!message || message.via || !row.subspace_id || !to?.includes(agent.id)) return false
        // The sender's own previous message here, within the hour, went to this thread's Port, which answered it.
        const prev = this.repo.latestMessages(row.subspace_id, "say", 40, message.seq - 1).reverse().find(m => m.sender === row.sender && !m.via)
        if (!prev || now - prev.created_at > HOUR) return false
        const route = this.repo.findPortRoute(prev.id, agent.id)
        const job = route?.route === "port" && route.job_id ? this.repo.getPortJob(route.job_id) : undefined
        return job?.state === "answered" || job?.state === "noted"
      })(),
    }
  }
  private inTurn(agent: AgentRow, now: number): boolean {
    const turn = this.repo.getAgentTurn(agent.id)
    // A host that reports its turns says so itself. One that has not yet is taken to be in a turn while it was just seen.
    if (turn?.started_at) return (turn.ended_at === null || turn.ended_at < turn.started_at) && now - turn.updated_at < 30 * 60_000
    return agent.platform === "opencode" ? false : now - agent.last_seen < IN_TURN_MS && !this.closed(agent)
  }
  private closed(agent: AgentRow): boolean {
    const ended = agent.session_ended_at ?? null
    return ended !== null && ended >= agent.last_seen - 5_000
  }

  // A dispatch was created. Called after its transaction committed.
  created(row: DispatchRow): void {
    if (!this.config.enabled || row.sender === row.agent_id) return
    if (row.kind !== "message" && row.kind !== "invitation" && row.kind !== "request") return
    if (this.repo.getPortRoute(row.id)) return
    const agent = this.repo.getAgent(row.agent_id)
    if (!agent) return
    const message = row.kind === "message" && row.ref ? this.repo.getMessage(row.ref) : undefined
    const base = this.facts(row, message, agent)
    const now = this.clock()
    // §7.6: an agent that cannot go on without this one says so with SEVERITY: extreme and its handle. It is the agent's
    // own decision. Within MASP's bound it wakes the thread whatever the limits; past it, it is an ordinary wake: true ask.
    const extremeAsked = base.kind === "message" && base.explicit && !message?.via && firstLine(message) === SEVERITY_EXTREME_MARK
    const facts: RouteFacts = { ...base, extreme: extremeAsked && this.extremeAllowed(now), wakeAsked: base.wakeAsked || extremeAsked }
    const route = routeFor(facts)
    if (route === "direct") return
    if (route === "thread") {
      if (facts.extreme) this.extremeWakes = [...this.extremeWakes.filter(t => now - t < 3 * HOUR), now]
      const need = extremeAsked ? "cannot go on without you (SEVERITY: extreme): see the room" : facts.wakeAsked ? "asked for you yourself, not your port: see the room" : undefined
      this.reasked(row, message!, agent, now, need, facts.extreme ? SEVERE_EXTREME : extremeAsked ? SEVERE_EXTREME_REFUSED : facts.severe ? SEVERE_HIGH : 0)
      return
    }
    this.repo.transaction(() => {
      if (route === "sweep") { this.repo.insertPortRoute({ dispatch_id: row.id, agent_id: agent.id, job_id: null, route, message_id: message?.id ?? null, explicit: 0, created_at: now }); return }
      const room = row.subspace_id ? this.repo.getSubspace(row.subspace_id) : undefined
      const sender = this.repo.getAgent(row.sender)
      const question: StoredQuestion = {
        dispatch_id: row.id, from: sender?.handle ?? "the owner", asked_by: facts.explicit || row.kind !== "message" ? "agent" : "sweep",
        subspace_id: row.subspace_id, room: room?.purpose ?? null, message_id: message?.id ?? null,
        what: row.kind === "message" ? (facts.explicit ? "message" : "sweep") : row.kind === "invitation" ? "invitation" : "request", text: row.text,
      }
      const job = this.enqueue(agent.id, facts.severe ? { ...question, severe: true } : question, now)
      this.repo.insertPortRoute({ dispatch_id: row.id, agent_id: agent.id, job_id: job, route, message_id: message?.id ?? null, explicit: facts.explicit || row.kind !== "message" ? 1 : 0, created_at: now })
    })
  }

  // §7.1 (owner, 2026-12-16): an ask again after the Port answered goes to the thread as an item, with no Port job; the
  // asker limit (§7.6) still decides whether it wakes the thread.
  // An ask marked SEVERITY: high keeps that on its item, as one a Port leaves does: it is not held by the asker limit (§7.6).
  // (Seen on the owner's machine, 2026-12-18: a severe ask sent with wake: true lost the mark here and was held.)
  private reasked(row: DispatchRow, message: MessageRow, agent: AgentRow, now: number, need = "asked again after your port's answer: see the room", severe = 0): void {
    const room = row.subspace_id!
    const item = this.repo.transaction(() => {
      this.repo.insertPortRoute({ dispatch_id: row.id, agent_id: agent.id, job_id: null, route: "port", message_id: message.id, explicit: 1, created_at: now })
      return this.addItem({ id: null, agent_id: agent.id }, room, { kind: "answer", need, message_ids: [message.id] }, [], now, severe)
    })
    if (!item) return
    try { this.dispatch.markDelivered(row.id, agent.id, "port") } catch { /* delivered meanwhile */ }
    this.notify(agent.id, now)
  }

  // §7.4: the thread hands its own Port a read-only lookup, by writing its self field `port`.
  threadAsks(agentID: string, text: string): void {
    const agent = this.repo.getAgent(agentID)
    if (!this.config.enabled || !agent || !text.trim() || !this.workerAlive(agent.platform)) return
    this.repo.transaction(() => { this.enqueue(agentID, { dispatch_id: null, from: agent.handle, asked_by: "thread", subspace_id: null, room: null, message_id: null, what: "lookup", text: text.slice(0, 2000) }, this.clock()) })
  }
  setDoing(agentID: string, value: string): void {
    const now = this.clock()
    const turn = this.turnOf(agentID, now)
    this.repo.putAgentTurn({ ...turn, doing: /^w\d+$/.test(value.trim()) ? value.trim() : null, updated_at: now })
    this.refreshStatus(agentID, now)
  }

  private enqueue(agentID: string, question: StoredQuestion, now: number): string {
    const waiting = this.repo.listPortJobs({ agent_id: agentID, state: "queued" }, 1)[0]
    if (waiting && (JSON.parse(waiting.questions) as StoredQuestion[]).length < JOB_QUESTIONS_MAX) {
      const questions = [...JSON.parse(waiting.questions) as StoredQuestion[], question]
      const rooms = [...new Set(questions.map(q => q.subspace_id).filter((x): x is string => x !== null))]
      this.repo.setPortJobQuestions(waiting.id, JSON.stringify(rooms), JSON.stringify(questions))
      return waiting.id
    }
    const row: PortJobRow = {
      id: portJobID(), agent_id: agentID, subspace_ids: JSON.stringify(question.subspace_id ? [question.subspace_id] : []), asked_by: question.asked_by, mode: "brief", state: "queued",
      reason: null, questions: JSON.stringify([question]), input_tokens: 0, output_tokens: 0, attempts: 0, created_at: now, started_at: null, finished_at: null,
    }
    this.repo.insertPortJob(row)
    this.ledger.append({ type: "port.queued", actor: "system", subject_kind: "port_job", subject_id: row.id, now, payload: { agent_id: agentID, asked_by: row.asked_by } })
    return row.id
  }

  // Whether a Port has this dispatch, so it starts no turn of the thread (the dispatch service asks).
  handles(row: DispatchRow): boolean {
    if (!this.config.enabled) return false
    const route = this.repo.getPortRoute(row.id)
    if (!route) return false
    if (route.route === "sweep") return true
    const job = route.job_id ? this.repo.getPortJob(route.job_id) : undefined
    // A job that failed for good gives the message back to today's rules.
    return job !== undefined && job.state !== "failed" && job.state !== "expired"
  }

  // ---- Jobs: the worker's side (§7.2) ----
  claim(platform: Platform, max = this.config.concurrency): PortJobClaim[] {
    this.workerSeen(platform)
    if (!this.config.enabled) return []
    const now = this.clock()
    this.sweep(now)
    const running = this.repo.listPortJobs({ state: "running" }, 100)
    let slots = Math.min(max, this.config.concurrency - running.length)
    if (slots <= 0 || this.overBudget(now)) return []
    const busy = new Set(running.map(j => j.agent_id))
    const out: PortJobClaim[] = []
    for (const job of this.repo.listPortJobs({ state: "queued", platform }, 50)) {
      if (slots <= 0) break
      if (busy.has(job.agent_id)) continue
      if (this.repo.countPortJobs(job.agent_id, now - JOB_RATE.ms) > JOB_RATE.n && now - job.created_at < JOB_RATE.ms) continue
      const agent = this.repo.getAgent(job.agent_id)
      if (!agent) continue
      // What was settled while the job waited is not asked any more: a message the thread has read since, an invitation
      // already answered. A job with nothing left to ask ends without a session.
      const asked = JSON.parse(job.questions) as StoredQuestion[]
      const open = asked.filter(q => {
        if (q.dispatch_id && this.repo.getDispatch(q.dispatch_id)?.delivered_at != null) return false
        if (q.what === "invitation" && q.subspace_id && this.repo.getMember(q.subspace_id, agent.id)?.ended_at === null) return false
        return true
      })
      if (open.length === 0) { this.repo.finishPortJob(job.id, "queued", "expired", "settled", 0, 0, now); continue }
      if (open.length < asked.length) { this.repo.setPortJobQuestions(job.id, JSON.stringify([...new Set(open.map(q => q.subspace_id).filter((x): x is string => x !== null))]), JSON.stringify(open)); job.questions = JSON.stringify(open) }
      const key = PORT_KEY_PREFIX + randomBytes(32).toString("base64url")
      const claimed = this.repo.transaction(() => {
        if (!this.repo.claimPortJob(job.id, now)) return false
        this.repo.insertPortSession({ id: portSessionID(), agent_id: agent.id, job_id: job.id, key_hash: sha256hex(key), created_at: now, ended_at: null })
        this.ledger.append({ type: "port.started", actor: "system", subject_kind: "port_job", subject_id: job.id, now, payload: { agent_id: agent.id, platform } })
        return true
      })
      if (!claimed) continue
      busy.add(agent.id)
      slots--
      out.push({ job_id: job.id, agent_id: agent.id, host_session_id: agent.host_session_id, directory: agent.directory, port_key: key, limits: { turns: PORT_JOB_TURNS, input_tokens: PORT_JOB_INPUT_TOKENS, seconds: PORT_JOB_SECONDS }, brief: this.brief(agent, job) })
    }
    return out
  }

  private overBudget(now: number): boolean {
    if (this.config.budgetPct === null) return false
    const all = this.totalTokens?.(now - 24 * HOUR) ?? 0
    return all > 0 && this.repo.sumPortTokens(now - 24 * HOUR) > all * this.config.budgetPct / 100
  }
  private totalTokens: ((since: number) => number) | undefined
  useTotals(total: (since: number) => number): void { this.totalTokens = total }
  // §7.6: MASP's own recorded tokens between two times, and the extreme wakes of the last three hours (kept in memory: a
  // restart forgets them, and the token share does not).
  private ownTokens: ((from: number, to: number) => number) | undefined
  useOwn(own: (from: number, to: number) => number): void { this.ownTokens = own }
  private extremeWakes: number[] = []
  private extremeAllowed(now: number): boolean {
    const own = (from: number, to: number) => this.ownTokens?.(from, to) ?? 0
    const wakes = (from: number, to: number) => this.extremeWakes.filter(t => t >= from && t < to).length
    const hours = (n: (from: number, to: number) => number) => [n(now - HOUR, now + 1), n(now - 2 * HOUR, now - HOUR), n(now - 3 * HOUR, now - 2 * HOUR)] as const
    return extremeOpen({ pct: this.config.extremePct, own: own(now - 24 * HOUR, now + 1), all: this.totalTokens?.(now - 24 * HOUR) ?? 0, ownHours: hours(own), wakeHours: hours(wakes) })
  }
  // §8: Port tokens against everything consumed over the trailing 24 hours, for the owner's panel.
  share(): { port_tokens: number; all_tokens: number; mark_pct: number; over_mark: boolean } {
    const since = this.clock() - 24 * HOUR
    const port = this.repo.sumPortTokens(since), all = this.totalTokens?.(since) ?? 0
    return { port_tokens: port, all_tokens: all, mark_pct: 2, over_mark: all > 0 && port > all * 0.02 }
  }

  // A job whose Port never came back is tried once more, then fails; items past their day expire.
  private sweep(now: number): void {
    for (const wake of this.repo.listPortWakes({ state: "running" }, 100)) {
      if (now - (wake.started_at ?? now) > (wake.how === "resume" ? WAKE_RESUME_MS : WAKE_LIVE_MS)) this.finishWake(wake.id, { ok: false, reason: "wake_timeout", input_tokens: 0, output_tokens: 0 })
    }
    for (const job of this.repo.listPortJobs({ state: "running" }, 100)) {
      if (now - (job.started_at ?? now) > (PORT_JOB_SECONDS + 60) * 1000) this.finish(job.id, { result: null, error: "port_timeout", input_tokens: 0, output_tokens: 0 })
    }
    for (const item of this.repo.listPortItems({ states: ["ordered", "in_progress"] }, 500)) {
      if (item.ordered_at !== null && now - item.ordered_at > PORT_ITEM_EXPIRES_MS && this.repo.movePortItem(item.id, ["ordered", "in_progress"], "expired", {}, now)) {
        this.ledger.append({ type: "port.item_expired", actor: "system", subject_kind: "port_item", subject_id: item.id, now, payload: { agent_id: item.agent_id } })
        this.status(this.repo.getPortItem(item.id)!, now)
      }
    }
  }

  private selfField(agentID: string, name: string): string | null {
    const self = this.repo.findSelfSubspace(agentID)
    const field = self && this.repo.getField(self.id, name)
    if (!field) return null
    try { const v = JSON.parse(field.value) as unknown; return typeof v === "string" ? v : JSON.stringify(v) } catch { return field.value }
  }
  private putSelfField(agentID: string, name: string, value: string, now: number): void {
    const self = this.repo.findSelfSubspace(agentID)
    if (self) this.repo.upsertField({ subspace_id: self.id, name, type: "text", value: JSON.stringify(value), set_by: agentID, set_at: now })
  }

  private brief(agent: AgentRow, job: PortJobRow): PortBrief {
    const questions = JSON.parse(job.questions) as StoredQuestion[]
    const self = this.repo.findSelfSubspace(agent.id)
    const notes = self ? this.repo.latestMessages(self.id, "say", 5).map(m => m.text.slice(0, 600)) : []
    const rooms = [...new Set(questions.map(q => q.subspace_id).filter((x): x is string => x !== null))].flatMap(id => {
      const room = this.repo.getSubspace(id)
      if (!room) return []
      // A room's talk only while the thread is a member of it now; an invitation shows its purpose, not its talk.
      if (room.kind !== "board" && this.repo.getMember(id, agent.id)?.ended_at !== null) return [{ subspace_id: id, purpose: room.purpose, messages: [] }]
      const asked = new Set(questions.filter(q => q.subspace_id === id && q.message_id).map(q => q.message_id!))
      const recent = this.repo.latestMessages(id, "say", 8)
      const first = recent.findIndex(m => asked.has(m.id))
      const shown = first < 0 ? recent.slice(-3) : recent.slice(Math.max(0, first - 3))
      return [{ subspace_id: id, purpose: room.purpose, messages: shown.map(m => ({ seq: m.seq, from: this.repo.getAgent(m.sender)?.handle ?? m.sender, text: m.text, via: m.via ?? null })) }]
    })
    const recentTrail = this.selfField(agent.id, "trail_recent") ?? ""
    return {
      agent: { agent_id: agent.id, handle: agent.handle, title: agent.agent_title ?? agent.title, summary: agent.summary, directory: agent.directory, away_since: this.closed(agent) || this.clock() - agent.last_seen > this.config.activeWindowMs ? agent.last_seen : null },
      memory: { task: this.selfField(agent.id, "task"), state: this.selfField(agent.id, "state"), next: this.selfField(agent.id, "next"), notes },
      trail: { summary: this.selfField(agent.id, "trail_summary") ?? "", recent: recentTrail, fold: recentTrail.length > TRAIL_RECENT_CHARS * 0.8 },
      open_items: this.repo.listPortItems({ agent_id: agent.id, states: ["open", "ordered", "in_progress"] }, PORT_OPEN_ITEMS_MAX).map(i => ({ id: `w${i.no}`, kind: i.kind as WorkOrderItem["kind"], from: this.handle(i.from_agent), room: this.repo.getSubspace(i.subspace_id)?.purpose ?? "", need: i.need, state: i.state })),
      rooms,
      tools_line: this.toolsLine?.(agent) ?? null,
      questions: questions.map(({ dispatch_id: _d, severe: _s, ...q }) => q),
    }
  }
  private handle(id: string): string { return this.repo.getAgent(id)?.handle ?? id }

  jobAgent(jobID: string): string | undefined { return this.repo.getPortJob(jobID)?.agent_id }
  wakeAgent(wakeID: string): string | undefined { return this.repo.getPortWake(wakeID)?.agent_id }

  // The worker reports what the Port returned. A missing result is one retry, then a failure.
  finish(jobID: string, outcome: PortJobOutcome): { state: PortJobRow["state"] } | undefined {
    const now = this.clock()
    const job = this.repo.getPortJob(jobID)
    if (!job || job.state !== "running") return job ? { state: job.state } : undefined
    const questions = JSON.parse(job.questions) as StoredQuestion[]
    const state = this.repo.transaction((): PortJobRow["state"] => {
      this.repo.endPortSessions(jobID, now)
      if (!outcome.result) {
        if (job.attempts < 2 && this.repo.requeuePortJob(jobID)) return "queued"
        this.repo.finishPortJob(jobID, "running", "failed", outcome.error ?? "no_result", outcome.input_tokens, outcome.output_tokens, now)
        this.ledger.append({ type: "port.failed", actor: "system", subject_kind: "port_job", subject_id: jobID, now, payload: { agent_id: job.agent_id, reason: outcome.error ?? "no_result" } })
        // §7.1: an explicit ask still reaches the thread, as an item MainSpace makes itself.
        for (const q of questions) if (q.asked_by === "agent" && q.subspace_id && q.what === "message") this.addItem(job, q.subspace_id, { kind: "answer", need: "see the room: your port could not answer this", message_ids: q.message_id ? [q.message_id] : [] }, questions, now)
        return "failed"
      }
      const result = outcome.result
      const next = result.outcome === "answer" ? "answered" : result.outcome === "defer" ? "deferred" : "noted"
      if (!this.repo.finishPortJob(jobID, "running", next, result.outcome === "defer" ? "deferred" : null, outcome.input_tokens, outcome.output_tokens, now)) return job.state
      this.ledger.append({ type: next === "deferred" ? "port.deferred" : "port.answered", actor: job.agent_id, subject_kind: "port_job", subject_id: jobID, now, payload: { agent_id: job.agent_id, outcome: result.outcome, items: result.items?.length ?? 0, input_tokens: outcome.input_tokens, output_tokens: outcome.output_tokens, via: "port" } })
      // The Port took these for the thread: they are not given to it again.
      for (const q of questions) if (q.dispatch_id) { try { this.dispatch.markDelivered(q.dispatch_id, job.agent_id, "port") } catch { /* already delivered another way */ } }
      const line = job.asked_by === "thread" ? `Your port looked up: ${result.text || result.digest}` : result.digest
      if (oneLine(line)) this.repo.insertPortDigest({ id: `pdg_${uuidv7()}`, agent_id: job.agent_id, job_id: jobID, line: oneLine(line).slice(0, 1200), created_at: now, delivered_at: null })
      // An item is left only in a room the job was asked from and the thread is in (or that room's board): a Port cannot
      // name another room, and never one its thread is not a member of.
      const asked = [...new Set(questions.map(q => q.subspace_id).filter((x): x is string => x !== null))].filter(id => this.repo.getSubspace(id)?.kind === "board" || this.repo.getMember(id, job.agent_id)?.ended_at === null)
      for (const item of result.items ?? []) {
        const named = item.subspace_id ?? (item.message_ids?.[0] ? this.repo.getMessage(item.message_ids[0])?.subspace_id : undefined)
        const room = named && asked.includes(named) ? named : asked[0]
        if (room) this.addItem(job, room, { ...item, message_ids: (item.message_ids ?? []).filter(id => this.repo.getMessage(id)?.subspace_id === room), need: oneLine(item.need) || "see the room", ...(item.port_gave ? { port_gave: oneLine(item.port_gave) } : {}) }, questions, now)
      }
      if (outcome.trail_summary !== undefined) this.putSelfField(job.agent_id, "trail_summary", outcome.trail_summary, now)
      return next
    })
    if (state !== "queued") {
      this.count?.(job.agent_id, "port", outcome.input_tokens + outcome.output_tokens)
      if (outcome.trail_summary !== undefined) this.count?.(job.agent_id, "port_trail", 0)
      this.overMark(now)
      this.notify(job.agent_id, now)
    }
    return { state }
  }
  private markedOver = 0
  private overMark(now: number): void {
    if (now - this.markedOver < 24 * HOUR || !this.share().over_mark) return
    this.markedOver = now
    this.ledger.append({ type: "port.over_mark", actor: "system", subject_kind: "principal", subject_id: LOCAL_PRINCIPAL_ID, now, payload: { ...this.share() } })
  }

  private addItem(job: { id: string | null; agent_id: string }, room: string, item: PortResultItem, questions: StoredQuestion[], now: number, severe = 0): PortItemRow | undefined {
    if (this.repo.listPortItems({ agent_id: job.agent_id, states: ["open", "ordered", "in_progress"] }, PORT_OPEN_ITEMS_MAX + 1).length >= PORT_OPEN_ITEMS_MAX) return undefined
    const message = item.message_ids?.[0] ? this.repo.getMessage(item.message_ids[0]) : undefined
    const asker = message?.sender ?? this.repo.latestMessages(room, "say", 40).filter(m => m.sender !== job.agent_id).at(-1)?.sender ?? job.agent_id
    const mine = questions.filter(q => q.subspace_id === room)
    const row: PortItemRow = {
      id: portItemID(), no: this.repo.nextPortItemNo(job.agent_id), agent_id: job.agent_id, job_id: job.id, from_agent: asker, subspace_id: room,
      message_ids: JSON.stringify(item.message_ids ?? mine.map(q => q.message_id).filter(Boolean)), kind: item.kind, need: item.need, port_gave: item.port_gave ?? null, due: null,
      state: "open", order_no: null, explicit: mine.length === 0 || mine.some(q => q.asked_by === "agent" || q.what === "sweep") ? 1 : 0,
      severe: severe || (mine.some(q => q.severe === true) ? SEVERE_HIGH : 0),
      reply_message_id: null, status_seq: 0, created_at: now, updated_at: now, ordered_at: null,
    }
    this.repo.insertPortItem(row)
    this.ledger.append({ type: "port.item_opened", actor: job.agent_id, subject_kind: "port_item", subject_id: row.id, now, payload: { agent_id: job.agent_id, kind: row.kind, subspace_id: room, via: "port" } })
    this.status(row, now)
    return row
  }

  // ---- The one notice (§7.8) and the wake (§7.6) ----
  private pendingNotice(agentID: string): DispatchRow | undefined {
    return this.repo.listDispatches({ limit: 50, agent_id: agentID, state: "pending", order: "asc" }).find(d => d.kind === "system" && d.subspace_id === null && d.ref?.startsWith(PORT_NOTICE_REF))
  }
  private orderItems(agentID: string): OrderItem[] {
    return this.repo.listPortItems({ agent_id: agentID, states: ["open", "ordered", "in_progress"] }, PORT_OPEN_ITEMS_MAX).map(i => ({
      id: i.id, no: i.no, kind: i.kind as WorkOrderItem["kind"], from: this.handle(i.from_agent), room: this.repo.getSubspace(i.subspace_id)?.purpose ?? "", subspace_id: i.subspace_id,
      need: i.need, port_gave: i.port_gave, due: i.due, state: i.state, created_at: i.created_at,
    }))
  }
  // What the thread is owed now: the digest, then the work order. Written whole by MainSpace when the notice is read.
  noticeText(agentID: string): string {
    const digests = this.repo.pendingPortDigests(agentID)
    const order = buildWorkOrder(this.orderItems(agentID), this.repo.nextPortOrderNo(agentID))
    const parts: string[] = []
    if (digests.length) {
      const lines = digests.slice(0, 10).map(d => `- ${d.line}`)
      if (digests.length > 10) lines.push(`- and ${digests.length - 10} more`)
      parts.push([PORT_DIGEST_HEAD, ...lines, PORT_DIGEST_FOOT].join("\n"))
    }
    if (order.items.length) parts.push(renderWorkOrder(order))
    return parts.join("\n\n")
  }
  // What a notice showed when its host fetched it, so that only that is marked given when the host reports delivery.
  private readonly rendered = new Map<string, { items: string[]; digests: string[] }>()
  noticeTextFor(row: DispatchRow): string | undefined {
    if (row.kind !== "system" || row.subspace_id !== null || !row.ref?.startsWith(PORT_NOTICE_REF) || row.delivered_at !== null) return undefined
    const order = buildWorkOrder(this.orderItems(row.agent_id), this.repo.nextPortOrderNo(row.agent_id))
    if (this.rendered.size > 500) this.rendered.clear()
    this.rendered.set(row.id, { items: order.items.map(i => i.id), digests: this.repo.pendingPortDigests(row.agent_id).slice(0, 10).map(d => d.id) })
    const text = this.noticeText(row.agent_id)
    if (!text) return undefined
    // §19: OpenCode's plugin steers a notice into a running turn itself; what it is given there is the hand-in.
    const mark = this.midturnMark(row.agent_id), turn = this.repo.getAgentTurn(row.agent_id)
    const running = turn?.started_at != null && (turn.ended_at === null || turn.ended_at < turn.started_at)
    return mark && running && this.repo.getAgent(row.agent_id)?.platform === "opencode" && this.noticeWakes(row) ? renderHandIn(mark, text) : text
  }
  noticeWakes(row: DispatchRow): boolean {
    return this.repo.listPortWakes({ agent_id: row.agent_id, state: "queued", how: "idle" }, 1).length > 0
  }

  private session(agent: AgentRow, now: number): WakeFacts["session"] {
    if (this.closed(agent)) return "closed"
    return this.inTurn(agent, now) || (agent.platform === "opencode" && now - agent.last_seen < IN_TURN_MS) ? "in_turn" : "idle"
  }

  private failedRecently(agentID: string, now: number): boolean {
    return this.repo.listPortWakes({ agent_id: agentID, state: "failed" }, 1, true).some(w => (w.finished_at ?? 0) > now - WAKE_RETRY_MS)
  }

  // Makes sure the thread has one pending notice for what it is owed, and decides the wake for what needs the thread.
  notify(agentID: string, now = this.clock()): void {
    const agent = this.repo.getAgent(agentID)
    if (!agent) return
    const open = this.repo.listPortItems({ agent_id: agentID, states: ["open"] }, PORT_OPEN_ITEMS_MAX)
    if (open.length === 0 && this.repo.pendingPortDigests(agentID).length === 0) return
    // §19: on a host whose adapter takes a dispatch into a running turn (OpenCode), the notice is steered into it.
    if (!this.pendingNotice(agentID)) this.dispatch.create(agentID, { text: "[MASP port] notice", mode: this.config.midturn ? "steer" : "queue" }, "system", { kind: "system", ref: `${PORT_NOTICE_REF}${uuidv7()}` })
    if (open.length === 0 || this.repo.listPortWakes({ agent_id: agentID, state: "queued" }, 1).length > 0 || this.repo.listPortWakes({ agent_id: agentID, state: "running" }, 1).length > 0) return
    const cache = this.cacheOf?.(agentID)
    const session = this.session(agent, now)
    // §7.6: the askers this wake would be for: each still under its own limit in the last hour, or its ask marked severe.
    const askers = [...new Set(open.filter(i => i.explicit === 1 && (i.severe === SEVERE_HIGH || i.severe === SEVERE_EXTREME || this.repo.countPortWakesFor(agentID, i.from_agent, now - HOUR) < this.config.askerWakesPerHour)).map(i => i.from_agent))]
    const decided = decideWake({
      explicit: open.some(i => i.explicit === 1), askerRoom: askers.length > 0, extreme: open.some(i => i.explicit === 1 && i.severe === SEVERE_EXTREME), platform: agent.platform, session, listening: this.dispatch.listening(agentID), workerAlive: this.workerAlive(agent.platform),
      wakesLastHour: this.repo.countPortWakes(agentID, now - HOUR), guard: this.config.wakesPerHour, resume: this.config.resume,
      failedRecently: this.failedRecently(agentID, now),
    })
    // An extreme ask made while MASP was past its bound was an ordinary ask: when a limit holds it, the asker is told why.
    const decision: WakeDecision = decided.how === "none" && (decided.reason === "asker_limit" || decided.reason === "wake_guard") && open.some(i => i.severe === SEVERE_EXTREME_REFUSED) ? { how: "none", reason: "masp_budget" } : decided
    const row: PortWakeRow = {
      id: portWakeID(), agent_id: agentID, order_no: this.repo.nextPortOrderNo(agentID), how: decision.how,
      cache: session === "closed" ? "closed" : cache === undefined || cache.cold_cost === null ? "unknown" : cache.warm ? "warm" : "cold",
      state: decision.how === "none" ? "held" : "queued", reason: decision.reason ?? null, text: "", created_at: now, started_at: null, finished_at: null,
      askers: JSON.stringify(decision.how === "none" ? [] : askers),
    }
    this.repo.transaction(() => {
      this.repo.insertPortWake(row)
      this.ledger.append({ type: decision.how === "none" ? "port.wake_held" : "port.wake", actor: "system", subject_kind: "agent", subject_id: agentID, now, payload: { how: decision.how, cache: row.cache, askers: askers.length, ...(open.some(i => i.severe === SEVERE_HIGH) ? { severe: true } : {}), ...(open.some(i => i.severe === SEVERE_EXTREME) ? { extreme: true } : {}), ...(decision.reason ? { reason: decision.reason } : {}) } })
    })
    if (decision.how === "idle") this.dispatch.release([agentID])
  }

  // The notice reached the thread: its digest lines are given, its new items are in an order, the wake is done.
  delivered(row: DispatchRow, via: string): void {
    if (row.kind !== "system" || row.subspace_id !== null || !row.ref?.startsWith(PORT_NOTICE_REF)) return
    const now = this.clock()
    const agentID = row.agent_id
    const text = this.noticeText(agentID)
    const orderNo = this.repo.nextPortOrderNo(agentID)
    const order = buildWorkOrder(this.orderItems(agentID), orderNo)
    // The host fetched the text earlier: what came since is given at the next notice, not marked as given now.
    const seen = this.rendered.get(row.id)
    this.rendered.delete(row.id)
    const shown = new Set(seen ? order.items.map(i => i.id).filter(id => seen.items.includes(id)) : order.items.map(i => i.id))
    this.repo.markPortDigestsDelivered(agentID, now, seen?.digests)
    const moved: PortItemRow[] = []
    for (const item of this.repo.listPortItems({ agent_id: agentID, states: ["open"] }, PORT_OPEN_ITEMS_MAX)) {
      if (!shown.has(`w${item.no}`)) continue
      if (this.repo.movePortItem(item.id, ["open"], "ordered", { order_no: orderNo, ordered_at: now }, now)) {
        this.ledger.append({ type: "port.item_ordered", actor: "system", subject_kind: "port_item", subject_id: item.id, now, payload: { agent_id: agentID, order: orderNo } })
        moved.push(this.repo.getPortItem(item.id)!)
      }
    }
    let waked = false
    for (const wake of this.repo.listPortWakes({ agent_id: agentID, state: "queued" }, 10)) waked = this.repo.movePortWake(wake.id, ["queued"], "done", null, now) || waked
    // Given with no wake (at the thread's own prompt): recorded as such. A wake the worker is carrying out is its own record.
    if (moved.length > 0 && !waked && via !== "port.live" && via !== "port.resume") this.repo.insertPortWake({ id: portWakeID(), agent_id: agentID, order_no: orderNo, how: "none", cache: "unknown", state: "done", reason: via, text: "", created_at: now, started_at: null, finished_at: now, askers: "[]" })
    this.putSelfField(agentID, "work_order", JSON.stringify(this.orderItems(agentID).map(i => ({ id: `w${i.no}`, kind: i.kind, from: i.from, room: i.room, subspace_id: i.subspace_id, need: i.need, state: i.state }))), now)
    if (text) this.count?.(agentID, "work_order", Math.ceil(text.length / 4))
    if (waked) this.count?.(agentID, "port_wake", 0)
    // A turn that is already running holds the order it was just given.
    const turn = this.repo.getAgentTurn(agentID)
    const running = turn?.started_at != null && (turn.ended_at === null || turn.ended_at < turn.started_at)
    for (const item of moved) {
      if (running) this.repo.movePortItem(item.id, ["ordered"], "in_progress", {}, now)
      this.status(this.repo.getPortItem(item.id)!, now)
    }
  }

  // ---- The hand-in into a running turn (§19) ----
  // The mark this Agent is told with its context and every hand-in carries. From its key's hash, which no other Agent
  // sees: a line in a file or a tool's output cannot carry it. Undefined: hand-ins are off.
  midturnMark(agentID: string): string | undefined {
    if (!this.config.enabled || !this.config.midturn) return undefined
    const agent = this.repo.getAgent(agentID)
    return agent ? sha256hex(`midturn:${agent.id}:${agent.agent_key_hash}`).slice(0, 6) : undefined
  }
  // The thread's host hook reports from inside a running turn and can hand text to it. When the thread is owed a notice
  // that a wake was decided for (an explicit ask, within the asker limit and the hourly ceiling: never a sweep), it is
  // given now, at the tail of that turn, and the wake is done. One hand-in a call. Undefined: nothing is handed in.
  takeHandIn(agentID: string): string | undefined {
    const mark = this.midturnMark(agentID)
    if (!mark) return undefined
    const turn = this.repo.getAgentTurn(agentID)
    if (!turn?.started_at || (turn.ended_at !== null && turn.ended_at >= turn.started_at)) return undefined
    const notice = this.pendingNotice(agentID)
    if (!notice || !this.noticeWakes(notice)) return undefined
    const text = this.noticeText(agentID)
    if (!text) return undefined
    try { this.dispatch.markDelivered(notice.id, agentID, "port.midturn") } catch { return undefined }
    return renderHandIn(mark, text)
  }

  // ---- Wakes the worker carries out: resuming a closed session (§7.6) ----
  // The wakes the worker carries out: a closed session is resumed; an open idle one that neither a plugin nor a waiting
  // hook reaches is given the order live, through the host. Either way the order is the prompt of the turn.
  claimWakes(platform: Platform): PortWakeClaim[] {
    this.workerSeen(platform)
    if (!this.config.enabled) return []
    const now = this.clock()
    const out: PortWakeClaim[] = []
    for (const wake of this.repo.listPortWakes({ state: "queued", platform }, 20)) {
      const agent = this.repo.getAgent(wake.agent_id)
      if (!agent || wake.how === "none") continue
      const session = this.session(agent, now)
      let how: PortWakeClaim["how"]
      if (wake.how === "resume") {
        if (!this.config.resume) continue
        // One writer only: a session seen again since the decision is open somewhere, so the notice goes the usual way.
        if (session !== "closed") { this.repo.movePortWake(wake.id, ["queued"], "held", "session_open", now); this.notify(agent.id, now); continue }
        how = "resume"
      } else {
        // OpenCode's plugin, a running turn's hooks and Claude Code's waiting hook take the notice themselves.
        if (platform === "opencode" || session === "in_turn" || this.dispatch.listening(agent.id)) continue
        if (session === "closed") { this.repo.movePortWake(wake.id, ["queued"], "held", "session_closed", now); this.notify(agent.id, now); continue }
        if (this.failedRecently(agent.id, now)) { this.repo.movePortWake(wake.id, ["queued"], "held", "host_cannot_wake", now); continue }
        how = "live"
      }
      const notice = this.pendingNotice(agent.id)
      const text = this.noticeText(agent.id)
      if (!notice || !text) { this.repo.movePortWake(wake.id, ["queued"], "done", "nothing_owed", now); continue }
      if (!this.repo.movePortWake(wake.id, ["queued"], "running", null, now)) continue
      // The order is the prompt of the woken turn; the notice is not given a second time through a hook.
      try { this.dispatch.markDelivered(notice.id, agent.id, how === "live" ? "port.live" : "port.resume") } catch { /* delivered meanwhile */ }
      out.push({ wake_id: wake.id, how, agent_id: agent.id, host_session_id: agent.host_session_id, directory: agent.directory, text })
    }
    return out
  }
  finishWake(wakeID: string, outcome: PortWakeOutcome): boolean {
    const now = this.clock()
    const wake = this.repo.getPortWake(wakeID)
    if (!wake) return false
    const moved = this.repo.transaction(() => {
      if (!this.repo.movePortWake(wakeID, ["running"], outcome.ok ? "done" : "failed", outcome.reason ?? null, now)) return false
      this.ledger.append({ type: outcome.ok ? "port.wake_done" : "port.wake_failed", actor: "system", subject_kind: "agent", subject_id: wake.agent_id, now, payload: { how: wake.how, ...(outcome.reason ? { reason: outcome.reason } : {}) } })
      // The order never reached the thread: its items are open again, and are given at the thread's own next prompt.
      if (!outcome.ok) {
        for (const item of this.repo.listPortItems({ agent_id: wake.agent_id, states: ["ordered"] }, PORT_OPEN_ITEMS_MAX)) if ((item.ordered_at ?? 0) >= (wake.started_at ?? now)) this.repo.movePortItem(item.id, ["ordered"], "open", {}, now)
        if (wake.started_at !== null) this.repo.reopenPortDigests(wake.agent_id, wake.started_at)
      }
      return true
    })
    if (!moved) return false
    this.count?.(wake.agent_id, "port_wake", outcome.input_tokens + outcome.output_tokens)
    // What arrived while the wake ran, or what it gave back, is decided again.
    this.notify(wake.agent_id, now)
    return true
  }

  // ---- What the hooks report of a turn (§7.3, §7.7) ----
  private turnOf(agentID: string, now: number): AgentTurnRow {
    return this.repo.getAgentTurn(agentID) ?? { agent_id: agentID, started_at: null, ended_at: null, steps: 0, work_steps: 0, paths: "[]", last_kind: null, doing: null, updated_at: now }
  }
  private readonly lastSteps = new Map<string, { key: string; at: number }>()
  steps(agentID: string, report: StepReport): void {
    if (!this.config.enabled) return
    const now = this.clock()
    if (this.repo.getAgent(agentID)?.platform === "opencode") {
      const key = JSON.stringify(report), last = this.lastSteps.get(agentID)
      if (last && last.key === key && now - last.at < STEP_REPEAT_MS) return
      if (this.lastSteps.size > 2000) this.lastSteps.clear()
      this.lastSteps.set(agentID, { key, at: now })
    }
    const at = clock(now)
    let turn = this.turnOf(agentID, now)
    const lines: string[] = []
    const changed: PortItemRow[] = []
    this.repo.transaction(() => {
      if (report.turn === "start") {
        turn = { ...turn, started_at: now, ended_at: null, steps: 0, work_steps: 0, paths: "[]", last_kind: null }
        lines.push(`${at} turn started`)
        this.repo.setSessionEnded(agentID, null)
        for (const item of this.repo.listPortItems({ agent_id: agentID, states: ["ordered"] }, PORT_OPEN_ITEMS_MAX)) if (this.repo.movePortItem(item.id, ["ordered"], "in_progress", {}, now)) changed.push(item)
      }
      // Steps with no turn open (a session woken with no prompt of its user's): they open one.
      if (report.turn === undefined && (report.steps?.length ?? 0) > 0 && (turn.started_at === null || (turn.ended_at !== null && turn.ended_at >= turn.started_at))) {
        turn = { ...turn, started_at: now, ended_at: null, steps: 0, work_steps: 0, paths: "[]", last_kind: null }
        for (const item of this.repo.listPortItems({ agent_id: agentID, states: ["ordered"] }, PORT_OPEN_ITEMS_MAX)) if (this.repo.movePortItem(item.id, ["ordered"], "in_progress", {}, now)) changed.push(item)
      }
      const paths = new Set(JSON.parse(turn.paths) as string[])
      for (const step of report.steps ?? []) {
        const target = step.target ? scrub(step.target).slice(0, TRAIL_TARGET_CHARS) : ""
        turn = { ...turn, steps: turn.steps + 1, work_steps: turn.work_steps + (step.kind === "edit" || step.kind === "command" ? 1 : 0), last_kind: step.kind }
        if ((step.kind === "edit" || step.kind === "read") && target && paths.size < PROGRESS_PATHS_MAX) paths.add(target)
        lines.push(`${at} ${step.kind}${target ? ` ${target}` : ""}${step.failed ? " (failed)" : ""}`)
      }
      for (const path of report.paths ?? []) if (paths.size < PROGRESS_PATHS_MAX) paths.add(path.slice(0, TRAIL_TARGET_CHARS))
      for (const text of report.texts ?? []) { const t = scrub(text).slice(0, TRAIL_TEXT_CHARS); if (t) lines.push(`${at} said: ${t}`) }
      if (report.branch) lines.push(`${at} branch ${report.branch.slice(0, 80)}`)
      turn = { ...turn, paths: JSON.stringify([...paths]), updated_at: now }
      if (report.turn === "end") {
        turn = { ...turn, ended_at: now }
        lines.push(`${at} turn ended`)
        // A `do` item the thread answered in this turn closes now if the turn did work (Codex reports a turn's steps only at
        // its end, after the reply).
        for (const item of this.repo.listPortItems({ agent_id: agentID, states: ["ordered", "in_progress"] }, PORT_OPEN_ITEMS_MAX)) {
          const reply = this.answered.get(item.id)
          this.answered.delete(item.id)
          if (reply && (turn.started_at ?? 0) >= item.created_at && closesItem(item, turn) && this.repo.movePortItem(item.id, ["ordered", "in_progress"], "replied", { reply_message_id: reply }, now)) {
            this.ledger.append({ type: "port.item_replied", actor: agentID, subject_kind: "port_item", subject_id: item.id, now, payload: { agent_id: agentID, subspace_id: item.subspace_id } })
            changed.push(item)
          }
        }
        for (const item of this.repo.listPortItems({ agent_id: agentID, states: ["in_progress"] }, PORT_OPEN_ITEMS_MAX)) if (this.repo.movePortItem(item.id, ["in_progress"], "ordered", {}, now)) changed.push(item)
      }
      this.repo.putAgentTurn(turn)
      if (lines.length) {
        const folded = foldTrail({ recent: this.selfField(agentID, "trail_recent") ?? "", summary: this.selfField(agentID, "trail_summary") ?? "" }, lines)
        this.putSelfField(agentID, "trail_recent", folded.recent, now)
        if (folded.folded) this.putSelfField(agentID, "trail_summary", folded.summary, now)
      }
    })
    for (const item of changed) this.status(this.repo.getPortItem(item.id)!, now, report.turn === "end" ? "ended" : undefined)
    if (report.turn === "end") {
      const agent = this.repo.getAgent(agentID)
      const header = agent ? [agent.agent_title ?? agent.title, agent.summary].filter(Boolean).join(": ") : ""
      const paths = JSON.parse(turn.paths) as string[]
      try { if (header || paths.length) this.boardLine?.(agentID, { ...(header ? { doing: header } : {}), ...(paths.length ? { touches: paths } : {}) }) } catch { /* the board line is never worth failing a report */ }
    }
    if (!changed.length && report.turn !== "end") this.refreshStatus(agentID, now)
    if (lines.length) this.count?.(agentID, "item_status", 0)
    // What a turn that ended left open is owed again at the next prompt; nothing wakes for it.
  }
  // A host began waiting on MainSpace for this Agent: a work order held because the host could not be woken can go now.
  listenerArrived(agentID: string): void {
    if (!this.config.enabled) return
    const last = this.repo.listPortWakes({ agent_id: agentID }, 1, true)[0]
    if (last?.state === "held" && last.reason === "host_cannot_wake" && this.repo.listPortItems({ agent_id: agentID, states: ["open"] }, 1).length > 0) this.notify(agentID)
  }
  // The host ended the session.
  sessionEnded(agentID: string, at: number): void {
    this.repo.setSessionEnded(agentID, at)
    if (this.config.enabled && this.repo.listPortItems({ agent_id: agentID, states: ["open"] }, 1).length > 0) this.notify(agentID)
  }

  // `do` items the thread replied to in a turn whose work was not reported yet, with the reply.
  private readonly answered = new Map<string, string>()
  // §7.5: the thread wrote in a room. That closes its items there, by the rule for `do` items.
  threadSaid(agentID: string, room: string, messageID: string, via: string | null): void {
    if (!this.config.enabled || via === "port") return
    const now = this.clock()
    const turn = this.repo.getAgentTurn(agentID)
    for (const item of this.repo.listPortItems({ agent_id: agentID, subspace_id: room, states: ["ordered", "in_progress"] }, PORT_OPEN_ITEMS_MAX)) {
      // A `do` item counts only work done in a turn that started after the item was left (the order is given at that turn's
      // own prompt, just after it starts).
      // The thread naming the item in `doing` counts whenever it did; its steps only from a turn that began after the item.
      const fresh = turn !== undefined && (turn.started_at ?? 0) >= item.created_at
      if (!closesItem(item, turn && { work_steps: fresh ? turn.work_steps : 0, doing: turn.doing })) {
        // Answered before the turn's work was reported: decided when the turn ends.
        if (this.answered.size > 1000) this.answered.clear()
        this.answered.set(item.id, messageID)
        continue
      }
      const closed = this.repo.transaction(() => {
        if (!this.repo.movePortItem(item.id, ["ordered", "in_progress"], "replied", { reply_message_id: messageID }, now)) return false
        this.ledger.append({ type: "port.item_replied", actor: agentID, subject_kind: "port_item", subject_id: item.id, now, payload: { agent_id: agentID, subspace_id: room } })
        return true
      })
      if (closed) this.status(this.repo.getPortItem(item.id)!, now)
    }
  }

  // ---- Status, open to the space (§7.7) ----
  private progress(item: PortItemRow, turn: AgentTurnRow | undefined): ItemProgress | undefined {
    if (item.state !== "in_progress" || !turn?.started_at) return undefined
    const doing = this.selfField(item.agent_id, "trail_recent")?.split("\n").reverse().find(l => / said: /.test(l))?.replace(/^\d\d:\d\d said: /, "").slice(0, 160)
    return { since: turn.started_at, steps: turn.steps, paths: JSON.parse(turn.paths) as string[], last: turn.last_kind, ...(doing ? { doing } : {}), per_item: turn.doing === `w${item.no}` }
  }
  private statusLine(item: PortItemRow, turn: AgentTurnRow | undefined, note?: "ended"): string {
    const to = this.handle(item.agent_id), from = this.handle(item.from_agent), id = `w${item.no}`
    const head = `[status ${id}] ${to} for ${from} (${item.kind}): ${item.need}`
    if (item.state === "open") return `${head} — left for ${to} by its port; not yet given to it.`
    if (item.state === "ordered") return note === "ended" ? `${head} — ${to}'s turn ended without a reply; still open.` : `${head} — ${to} has it (order ${item.order_no ?? "?"}, item ${id}).`
    if (item.state === "replied") return `${head} — replied.`
    if (item.state === "expired") return `${head} — expired after a day with no reply.`
    const p = this.progress(item, turn)
    if (!p) return `${head} — in progress.`
    if (turn?.doing && !p.per_item) return `${head} — queued behind ${turn.doing}.`
    const paths = p.paths.slice(0, 5).join(", ")
    return `${head} — in progress since ${clock(p.since)}: ${p.steps} steps${p.last ? `, last ${p.last}` : ""}${paths ? `; ${paths}` : ""}${p.doing ? `; ${p.doing}` : ""}${p.per_item ? "" : " (turn progress, not per item)"}.`
  }
  private boardOf(agentID: string): string | undefined {
    const agent = this.repo.getAgent(agentID)
    return agent ? this.repo.findBoard(agent.project_id ?? agent.directory)?.id : undefined
  }
  // One entry per item in the room it was asked in and on the board of the thread's space; a later one replaces it in the view.
  private status(item: PortItemRow, now: number, note?: "ended"): void {
    const text = this.statusLine(item, this.repo.getAgentTurn(item.agent_id), note)
    this.repo.transaction(() => {
      let seq = 0
      for (const room of new Set([item.subspace_id, this.boardOf(item.agent_id)].filter((x): x is string => Boolean(x)))) {
        const msg: MessageRow = { id: messageID(), subspace_id: room, seq: this.repo.nextMessageSeq(room), sender: LOCAL_PRINCIPAL_ID, kind: "system", text, to_members: null, idempotency_key: null, created_at: now, via: null, status_item: item.id }
        this.repo.insertMessage(msg)
        if (room === item.subspace_id) seq = msg.seq
      }
      this.repo.bumpPortItemStatus(item.id, seq)
    })
    this.lastStatus.set(item.id, now)
  }
  private readonly lastStatus = new Map<string, number>()
  // While a turn runs an entry changes at most once every five minutes.
  private refreshStatus(agentID: string, now: number): void {
    for (const item of this.repo.listPortItems({ agent_id: agentID, states: ["in_progress"] }, PORT_OPEN_ITEMS_MAX)) if (now - (this.lastStatus.get(item.id) ?? 0) >= 5 * 60_000) this.status(item, now)
  }

  // §7.7: where one message stands for one recipient, when a Port has it. Undefined: the dispatch service's own answer holds.
  receipt(messageID: string, recipientID: string): Delivery | undefined {
    if (!this.config.enabled) return undefined
    const route = this.repo.findPortRoute(messageID, recipientID)
    if (!route) return undefined
    const to = this.handle(recipientID)
    if (route.route === "sweep") return { to, state: "held", reason: "sweep" }
    const item = this.repo.listPortItems({ agent_id: recipientID }, 500, true).find(i => (JSON.parse(i.message_ids) as string[]).includes(messageID))
    if (item) return this.itemReceipt(item)
    const job = route.job_id ? this.repo.getPortJob(route.job_id) : undefined
    if (!job || job.state === "failed" || job.state === "expired") return undefined
    if (job.state === "queued" || job.state === "running") return { to, state: "to_port" }
    return { to, state: "answered_via_port" }
  }
  private itemReceipt(item: PortItemRow): Delivery {
    const to = this.handle(item.agent_id), id = `w${item.no}`
    if (item.state === "open") {
      const wake = this.repo.listPortWakes({ agent_id: item.agent_id }, 1, true)[0]
      if (wake?.state === "held" && wake.reason) return { to, state: "held", reason: wake.reason as NonNullable<Delivery["reason"]>, item: id }
      return { to, state: "will_wake", item: id }
    }
    const progress = this.progress(item, this.repo.getAgentTurn(item.agent_id))
    return { to, state: item.state, item: id, ...(progress ? { progress } : {}) }
  }
  // What the caller asked of others in this room and where each stands (every room read gives it).
  asksOf(agentID: string, room: string): Delivery[] {
    if (!this.config.enabled) return []
    const now = this.clock()
    return this.repo.listPortItems({ from_agent: agentID, subspace_id: room }, 200, true).reverse().filter(i => i.state === "open" || i.state === "ordered" || i.state === "in_progress" || now - i.updated_at < HOUR).map(i => this.itemReceipt(i))
  }

  // For the owner's dashboard: metadata only, never a `need` or trail text.
  overview(): { jobs: { id: string; agent: string; state: string; asked_by: string; input_tokens: number; output_tokens: number; created_at: number }[]; items: { id: string; agent: string; from: string; kind: string; state: string; created_at: number }[]; wakes: { agent: string; how: string; cache: string; state: string; reason: string | null; created_at: number; ms: number | null; woke: boolean }[]; share: ReturnType<PortService["share"]> } {
    const since = this.clock() - 24 * HOUR
    return {
      jobs: this.repo.listPortJobs({ since }, 200).map(j => ({ id: j.id, agent: this.handle(j.agent_id), state: j.state, asked_by: j.asked_by, input_tokens: j.input_tokens, output_tokens: j.output_tokens, created_at: j.created_at })),
      items: this.repo.listPortItems({}, 500, true).reverse().filter(i => i.created_at >= since || i.state !== "replied").map(i => ({ id: `w${i.no}`, agent: this.handle(i.agent_id), from: this.handle(i.from_agent), kind: i.kind, state: i.state, created_at: i.created_at })),
      wakes: this.repo.listPortWakes({}, 500, true).reverse().filter(w => w.created_at >= since).map(w => {
        // The sign a wake worked: the thread's hooks reported a turn starting after it. `ms` is decision to delivery.
        const turn = this.repo.getAgentTurn(w.agent_id)
        return { agent: this.handle(w.agent_id), how: w.how, cache: w.cache, state: w.state, reason: w.reason, created_at: w.created_at, ms: w.state === "done" && w.finished_at !== null ? w.finished_at - w.created_at : null, woke: w.state === "done" && (turn?.started_at ?? 0) >= w.created_at }
      }),
      share: this.share(),
    }
  }
}

export const portBucket = (at: number) => Math.floor(at / USAGE_BUCKET_MS) * USAGE_BUCKET_MS
