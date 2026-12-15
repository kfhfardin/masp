import { createHash } from "node:crypto"
import {
  LOCAL_PRINCIPAL_ID,
  ROOM_WAKE_LIMIT,
  ROOM_WAKE_WINDOW_MS,
  OPT_NOTICE_REF,
  TOOL_NOTICE_REF,
  ROOM_HOLD_FACTOR,
  ROOM_HOUR_SHARE,
  ROOM_MODE_FIELD,
  ROOM_UNATTENDED_TOKENS,
  dispatchID,
  dispatchState,
  type CreateDispatchRequest,
  type DeliveredVia,
  type Dispatch,
  type DispatchKind,
  type DispatchState,
  type Platform,
  type AgentCache,
  type Delivery,
} from "@masp/shared"
import { PORT_NOTICE_REF } from "@masp/shared"
import type { DispatchRow, MessageRow, Repository } from "../db/repository.js"
import type { Ledger } from "./ledger.js"
import { addressedTo, budgetSince, cheapestMember, collectDue, continuousWake, paceSince } from "./rooms.js"
import { DEFAULT_ACTIVE_WINDOW_MS } from "./registry.js"
import { DEFAULT_OPT_LIMITS } from "../config.js"
export interface RoomBudgetRoom { subspace_id: string; purpose: string; owner_handle: string; approvedAt: number | null }

// LLD 14 §13.4: deliveries that start or continue a turn of the Agent's (not a read or a tool the Agent called itself).
const TURN_CHANNELS = new Set<DeliveredVia>(["opencode.synthetic", "opencode.steer", "claude-code.stop", "claude-code.rewake", "codex.stop"])

export class DispatchNotYours extends Error {
  override readonly name = "DispatchNotYours"
}
export class AlreadyDelivered extends Error {
  override readonly name = "AlreadyDelivered"
  constructor(readonly via: string | null, readonly at: number | null) {
    super("already delivered")
  }
}
export class AlreadyAcknowledged extends Error {
  override readonly name = "AlreadyAcknowledged"
  constructor(readonly at: number | null) {
    super("already acknowledged")
  }
}

export type Viewer = "agent" | "owner"

// LLD 12 §9.2: a cold recipient whose next request would rewrite a large context is not woken for a room message. Pure.
export function holdsFor(cache: AgentCache | undefined, coldWakeMax: number): boolean {
  return cache !== undefined && !cache.warm && cache.cold_cost !== null && cache.cold_cost > coldWakeMax
}

const cacheMark = (cache: AgentCache): { cache?: "warm" | "cold" } => (cache.cold_cost === null ? {} : { cache: cache.warm ? "warm" : "cold" })

// A Claude Code or Codex Agent seen this recently is taken to be in a turn: its Stop hook carries what is pending.
const IN_TURN_MS = 2 * 60_000

export interface DeliveryFacts {
  handle: string
  platform: Platform
  online: boolean
  inTurn: boolean
  waiting: boolean
  withinRoomLimit: boolean
  cache: AgentCache | undefined
  // LLD 14 §13.2: why a continuous room holds this message for this member, when it does.
  held?: NonNullable<Delivery["reason"]> | undefined
}

// LLD 12 §9.5: the receipt for one recipient. Pure.
export function deliveryOf(f: DeliveryFacts, coldWakeMax: number): Delivery {
  if (f.waiting) return { to: f.handle, state: "delivered" }
  if (!f.online) return { to: f.handle, state: "held", reason: "not_running" }
  if (f.held) return { to: f.handle, state: "held", reason: f.held }
  if (!f.withinRoomLimit) return { to: f.handle, state: "held", reason: "wake_limit" }
  if (holdsFor(f.cache, coldWakeMax)) return { to: f.handle, state: "held", reason: "cold" }
  if (f.platform === "opencode" || f.inTurn) return { to: f.handle, state: "will_wake" }
  return { to: f.handle, state: "held", reason: "idle_host" }
}
export const ROOM_CONTENT_HIDDEN = "[Room content is private to its member agents]"

export interface PendingFilter {
  agent_id?: string | undefined
  platform?: Platform | undefined
}

export interface ListFilter extends PendingFilter {
  state?: DispatchState | undefined
  since?: number | undefined
  cursor?: string | undefined
  limit: number
}

// Box 6 Part 1 (LLD 06): one message from the Principal to one Agent. Create is idempotent; delivered and
// acknowledged happen once, enforced by the repository's conditional UPDATEs; every write has its ledger
// event in the same transaction. Nothing here knows a platform: `platform` is a filter on the agent row.
export class DispatchService {
  private consent: (room: string, agent: string) => boolean = () => true
  requireConsent(check: (room: string, agent: string) => boolean): void { this.consent = check }
  private readable(row: DispatchRow): boolean {
    if (!row.subspace_id || row.kind === "invitation" || row.kind === "request") return true
    // Request decisions may be sent to nonmembers, but carry no room content.
    if (row.kind === "system" && row.ref?.startsWith("req_")) return true
    // LLD 16 §7.9: a board has no members; a message addressed there reaches the Agent it names.
    if (this.repo.getSubspace(row.subspace_id)?.kind === "board") return true
    return this.consent(row.subspace_id, row.agent_id)
  }
  private waiters = new Set<(row: DispatchRow) => void>()
  // LLD 16: the Port. It is told of each new dispatch, says which ones it has (they start no turn), writes the text of
  // its own notice when that is read, decides whether the notice wakes, and learns when it was given.
  private port: { created(row: DispatchRow): void; handles(row: DispatchRow): boolean; noticeTextFor(row: DispatchRow): string | undefined; noticeWakes(row: DispatchRow): boolean; delivered(row: DispatchRow, via: string): void } | undefined
  usePort(port: NonNullable<DispatchService["port"]>): void { this.port = port }
  private readonly noticeGiven = new Map<string, string>()
  private given(row: DispatchRow, via: string): void {
    if (!this.port || row.kind !== "system" || row.subspace_id !== null || !row.ref?.startsWith(PORT_NOTICE_REF)) return
    const text = this.port.noticeTextFor(row)
    if (text) { this.noticeGiven.set(row.id, text); if (this.noticeGiven.size > 500) this.noticeGiven.delete(this.noticeGiven.keys().next().value!) }
    this.port.delivered(row, via)
  }
  // An Agent whose host is waiting on MainSpace for it right now (a long-poll by its id): it can be handed a notice at once.
  private readonly listeners = new Map<string, number>()
  private readonly heard = new Map<string, number>()
  // A waiter that just answered and is about to ask again still counts for a few seconds.
  listening(agentID: string): boolean { return (this.listeners.get(agentID) ?? 0) > 0 || this.clock() - (this.heard.get(agentID) ?? -Infinity) < 20_000 }
  private arrived: ((agentID: string) => void) | undefined
  onListener(cb: (agentID: string) => void): void { this.arrived = cb }


  // LLD 14 Part B: the continuous-room rules. SubspaceService moves the room's pace when a delivery starts a turn.
  private roomTurn: ((room: string) => void) | undefined
  onRoomTurn(cb: (room: string) => void): void { this.roomTurn = cb }
  private roomBudget = ROOM_UNATTENDED_TOKENS
  useRoomBudget(tokens: number): void { this.roomBudget = tokens }
  isContinuous(room: string): boolean {
    const field = this.repo.listFields(room).find((f) => f.name === ROOM_MODE_FIELD)
    try { return field !== undefined && JSON.parse(field.value) === "continuous" } catch { return false }
  }
  private activeWindowMs = DEFAULT_ACTIVE_WINDOW_MS
  useActiveWindow(ms: number): void { this.activeWindowMs = ms }
  private holdsOf(room: string, agentID: string): { paused: boolean; budgetLeft: boolean; paced: boolean; cold: boolean } {
    return {
      paused: (this.repo.getRoomPace(room)?.paused_at ?? null) !== null,
      budgetLeft: !this.budgetHeld(room, agentID),
      paced: this.paced(room, agentID),
      cold: Boolean(this.cacheOf && holdsFor(this.cacheOf(agentID), this.coldWakeMax)),
    }
  }
  // §13.2, §13.4 and §13.8 rule 4 for one member, before collecting (rule 3).
  private continuousBase(room: string, agentID: string, message: MessageRow): ReturnType<typeof continuousWake> {
    const members = this.repo.listMembers(room).filter((m) => m.ended_at === null && m.member !== LOCAL_PRINCIPAL_ID)
    const to = message.to_members ? JSON.parse(message.to_members) as string[] : null
    const addressed = addressedTo(to, agentID, members.length) || (to === null && members.length >= 3 && this.chosenFor(room, message) === agentID)
    return continuousWake({ addressed, ...this.holdsOf(room, agentID) })
  }
  // A collected message (rule 3) may not wake yet and has no hold reason: its receipt says it will wake.
  private continuousFor(room: string, agentID: string, message: MessageRow): { wake: true } | { wake: false; reason?: NonNullable<Delivery["reason"]> } {
    const c = this.continuousBase(room, agentID, message)
    return c.wake && this.collecting(agentID) ? { wake: false } : c
  }
  // §13.8 rule 3: whether this member's wakeable continuous-room messages are being collected now, to wake it once before its
  // cache expires. Only for a warm member whose host's own record states the cache's lifetime; otherwise they wake now.
  private collecting(agentID: string): boolean {
    const cache = this.cacheOf?.(agentID)
    if (!cache || !cache.warm || cache.warm_until === null || cache.cold_cost === null || !cache.ttl_stated) return false
    let chars = 0, oldest = Infinity, urgent = false
    for (const r of this.repo.listDispatches({ limit: 200, agent_id: agentID, state: "pending", kind: "message", order: "asc" })) {
      if (!r.subspace_id || !r.ref || this.waitingIn(r.subspace_id, agentID) || !this.isContinuous(r.subspace_id) || !this.readable(r)) continue
      const m = this.repo.getMessage(r.ref)
      if (!m || m.kind !== "say" || !this.continuousBase(r.subspace_id, agentID, m).wake) continue
      chars += r.text.length; oldest = Math.min(oldest, r.created_at)
      const to = m.to_members ? JSON.parse(m.to_members) as string[] : null
      if (to?.length === 1 && to[0] === agentID) urgent = true
    }
    return oldest !== Infinity && !collectDue({ now: this.clock(), warmUntil: cache.warm_until, oldestAt: oldest, ttlS: cache.ttl_s, chars, urgent })
  }
  // §13.8 rule 4: the one member a message with no `to` wakes in a room of three or more, the cheapest to wake. Once any member
  // has been given the message, nobody else is woken for it.
  private chosenFor(room: string, message: MessageRow): string | undefined {
    const copies = this.repo.listDispatches({ limit: 1000, subspace_id: room, kind: "message", accept: (r) => r.ref === message.id, take: 100 })
    const given = copies.find((d) => d.delivered_at !== null)
    if (given) return given.agent_id
    const now = this.clock()
    const recent = this.repo.listMessages(room, Math.max(0, message.seq - 200), 200, message.seq)
    const candidates = copies.flatMap((d) => {
      const a = this.repo.getAgent(d.agent_id)
      if (!a || a.id === message.sender) return []
      const waiting = this.waitingIn(room, a.id)
      // An idle Codex Agent cannot be given a turn (LLD 14 §13.3, host limit); one gone longer than the active window is not running.
      if (!waiting && (now - a.last_seen >= this.activeWindowMs || (a.platform === "codex" && now - a.last_seen >= IN_TURN_MS))) return []
      if (!continuousWake({ addressed: true, ...this.holdsOf(room, a.id) }).wake) return []
      const cache = this.cacheOf?.(a.id)
      return [{ id: a.id, waiting, warm: cache?.warm ?? false, context: cache?.cold_cost ?? null, lastSeq: recent.reduce((s, m) => m.sender === a.id ? m.seq : s, 0) }]
    })
    return cheapestMember(candidates)
  }
  // §13.4: whether this member's `room` tokens, counted since the window start or the room's latest approval, reached twice the budget.
  budgetHeld(room: string, agentID: string): boolean {
    const since = budgetSince(this.clock(), this.repo.getRoomPace(room)?.budget_approved_at ?? null)
    return this.repo.sumConditionTokens(agentID, "room", since) >= this.roomBudget * ROOM_HOLD_FACTOR
  }
  // §13.4 hourly pace: this member's `room` tokens of the last hour (or since the room's latest approval) reached the share.
  paced(room: string, agentID: string): boolean {
    const since = paceSince(this.clock(), this.repo.getRoomPace(room)?.budget_approved_at ?? null)
    return this.repo.sumConditionTokens(agentID, "room", since) >= this.roomBudget / ROOM_HOUR_SHARE
  }
  // The open continuous rooms an Agent is an active member of, each with its own latest approval (for the budget's warnings,
  // which are per Agent and room).
  roomBudgetOf(agentID: string): RoomBudgetRoom[] {
    return this.repo.listSubspaces({ member: agentID, state: "open", limit: 1000 })
      .filter((s) => this.repo.getMember(s.id, agentID)?.ended_at === null && this.isContinuous(s.id))
      .map((s) => ({ subspace_id: s.id, purpose: s.purpose, owner_handle: this.repo.getAgent(s.created_by)?.handle ?? s.created_by, approvedAt: this.repo.getRoomPace(s.id)?.budget_approved_at ?? null }))
  }
  // Held messages become wakeable when the hold ends: a long-poll parked for one of these Agents answers again, as on a new dispatch.
  release(agentIDs: readonly string[]): void {
    queueMicrotask(() => {
      if (this.waiters.size === 0) return
      for (const id of agentIDs) {
        // The Agent's Port notice when it has one (a wake is for it), otherwise its oldest pending dispatch.
        const pending = this.repo.listDispatches({ limit: 50, agent_id: id, state: "pending", order: "asc" })
        const row = pending.find((r) => r.kind === "system" && r.subspace_id === null && r.ref?.startsWith(PORT_NOTICE_REF)) ?? pending[0]
        if (row) for (const w of [...this.waiters]) w(row)
      }
    })
  }

  constructor(
    private readonly repo: Repository,
    private readonly ledger: Ledger,
    private readonly clock: () => number = Date.now,
    private readonly principalName: () => string = () => "owner",
  ) {}

  // Box 6 Part 2 adds `via`: the kind of dispatch and what it refers to; the owner's dispatches stay kind `owner`.
  create(agentID: string, req: CreateDispatchRequest, sender: string = LOCAL_PRINCIPAL_ID, via: { kind: DispatchKind; subspace_id?: string | undefined; ref?: string | undefined } = { kind: "owner" }): { dispatch: Dispatch; created: boolean } | undefined {
    const agent = this.repo.getAgent(agentID)
    if (!agent) return undefined
    const now = this.clock()
    const row = this.repo.transaction(() => {
      if (req.idempotency_key) {
        const existing = this.repo.findDispatchByIdempotency(sender, req.idempotency_key)
        if (existing) return { row: existing, created: false }
      }
      const r: DispatchRow = {
        id: dispatchID(),
        agent_id: agentID,
        sender,
        text: req.text,
        mode: req.mode,
        kind: via.kind,
        subspace_id: via.subspace_id ?? null,
        ref: via.ref ?? null,
        idempotency_key: req.idempotency_key ?? null,
        created_seq: this.repo.nextDispatchSeq(),
        created_at: now,
        delivered_at: null,
        delivered_via: null,
        acknowledged_at: null,
        ack_note: null,
      }
      this.repo.insertDispatch(r)
      this.ledger.append({
        type: "dispatch.created",
        actor: sender,
        subject_kind: "dispatch",
        subject_id: r.id,
        now,
        payload: { agent_id: agentID, mode: req.mode, kind: via.kind, ...(via.subspace_id ? { subspace_id: via.subspace_id, ref: via.ref } : {}), text_hash: "sha256:" + createHash("sha256").update(req.text).digest("hex"), length: req.text.length },
      })
      return { row: r, created: true }
    })
    // LLD 16 §7.1: the Port is told in the caller's own transaction, so the receipt the caller gets already knows the route,
    // and a fan-out that rolls back takes the route with it.
    if (row.created) { try { this.port?.created(row.row) } catch { /* a Port that cannot take it leaves the dispatch to the rules below */ } }
    if (row.created) queueMicrotask(() => {
      if (this.waiters.size === 0) return
      // A subspace fan-out may be nested in an outer transaction which subsequently rolls back.
      if (this.repo.getDispatch(row.row.id)) for (const w of [...this.waiters]) w(row.row)
    })
    return { dispatch: this.toPublic(row.row), created: row.created }
  }

  // The recipient of a dispatch regardless of consent: for authorization only, never for content.
  agentOf(id: string): string | undefined { return this.repo.getDispatch(id)?.agent_id }

  get(id: string, viewer: Viewer = "agent"): Dispatch | undefined {
    const row = this.repo.getDispatch(id)
    return row && this.readable(row) ? this.toPublic(row, viewer) : undefined
  }

  // `viewer: "owner"` is the MainSpace owner's view: room traffic is listed without its content (LLD 09 §15).
  list(f: ListFilter, viewer: Viewer = "agent"): { dispatches: Dispatch[]; next_cursor: string | null; seq: number } {
    const before = f.cursor ? Number(Buffer.from(f.cursor, "base64url").toString("utf8")) : undefined
    const rows = this.repo.listDispatches({
      limit: f.limit + 1,
      agent_id: f.agent_id,
      platform: f.platform,
      state: f.state,
      since: f.since,
      before_seq: Number.isFinite(before) ? before : undefined,
      order: f.since !== undefined ? "asc" : "desc",
    })
    const page = rows.filter(r => this.readable(r)).slice(0, f.limit)
    const last = page[page.length - 1]
    const next = rows.length > f.limit && last ? Buffer.from(String(last.created_seq), "utf8").toString("base64url") : null
    return { dispatches: page.map((r) => this.toPublic(r, viewer)), next_cursor: next, seq: this.repo.nextDispatchSeq() - 1 }
  }

  pending(f: PendingFilter & { limit?: number }): Dispatch[] {
    // Readability is decided from metadata and only the returned rows are decrypted, so a poll costs what it returns.
    // A room message for a member waiting in a read (LLD 12 §9.4) is left to that read, so no hook delivers it twice.
    const waited = (r: DispatchRow) => r.kind === "message" && r.subspace_id !== null && this.waitingIn(r.subspace_id, r.agent_id)
    return this.repo.listDispatches({ limit: 10000, agent_id: f.agent_id, platform: f.platform, state: "pending", order: "asc", accept: (r) => this.readable(r as DispatchRow) && !waited(r as DispatchRow), take: f.limit ?? 50 }).map((r) => this.toPublic(r))
  }

  // Long-poll: whatever is pending now, or the first matching dispatch created within `waitMs`, or [].
  async waitForPending(f: PendingFilter, waitMs: number, signal?: AbortSignal): Promise<Dispatch[]> {
    if (f.agent_id && waitMs >= 5_000) {
      const first = !this.listening(f.agent_id)
      this.heard.set(f.agent_id, this.clock())
      if (this.heard.size > 5000) this.heard.delete(this.heard.keys().next().value!)
      if (first) { try { this.arrived?.(f.agent_id) } catch { /* never worth failing a poll */ } }
    }
    const now = this.pending(f)
    if (now.length > 0 || waitMs <= 0) return now
    return new Promise<Dispatch[]>((resolve) => {
      const done = (rows: Dispatch[]) => {
        this.waiters.delete(waiter)
        if (f.agent_id) { const left = (this.listeners.get(f.agent_id) ?? 1) - 1; if (left > 0) this.listeners.set(f.agent_id, left); else this.listeners.delete(f.agent_id) }
        clearTimeout(timer)
        signal?.removeEventListener("abort", onAbort)
        resolve(rows)
      }
      if (f.agent_id) this.listeners.set(f.agent_id, (this.listeners.get(f.agent_id) ?? 0) + 1)
      const waiter = (row: DispatchRow) => {
        if (f.agent_id && row.agent_id !== f.agent_id) return
        if (f.platform && this.repo.getAgent(row.agent_id)?.platform !== f.platform) return
        done(this.pending(f))
      }
      const onAbort = () => done([])
      const timer = setTimeout(() => done([]), waitMs)
      this.waiters.add(waiter)
      signal?.addEventListener("abort", onAbort, { once: true })
    })
  }

  // Once only. The repository's conditional UPDATE is the guarantee; the event is written only when it changed.
  markDelivered(id: string, agentID: string, via: DeliveredVia): Dispatch | undefined {
    const now = this.clock()
    return this.repo.transaction(() => {
      const row = this.repo.getDispatch(id)
      if (!row) return undefined
      if (row.agent_id !== agentID) throw new DispatchNotYours()
      if (!this.readable(row)) throw new DispatchNotYours()
      if (!this.repo.markDelivered(id, now, via)) throw new AlreadyDelivered(row.delivered_via, row.delivered_at)
      this.ledger.append({ type: "dispatch.delivered", actor: agentID, subject_kind: "dispatch", subject_id: id, now, payload: { via } })
      this.given(row, via)
      this.markRead(row, now)
      if (row.kind === "message" && row.subspace_id && TURN_CHANNELS.has(via) && this.isContinuous(row.subspace_id)) this.roomTurn?.(row.subspace_id)
      return this.toPublic(this.repo.getDispatch(id)!)
    })
  }

  // Acknowledging a pending dispatch delivers it first (the agent evidently saw it).
  acknowledge(id: string, agentID: string, note?: string): Dispatch | undefined {
    const now = this.clock()
    return this.repo.transaction(() => {
      const row = this.repo.getDispatch(id)
      if (!row) return undefined
      if (row.agent_id !== agentID) throw new DispatchNotYours()
      if (!this.readable(row)) throw new DispatchNotYours()
      if (row.acknowledged_at) throw new AlreadyAcknowledged(row.acknowledged_at)
      if (this.repo.markDelivered(id, now, "tool.ack")) {
        this.ledger.append({ type: "dispatch.delivered", actor: agentID, subject_kind: "dispatch", subject_id: id, now, payload: { via: "tool.ack" } })
        this.given(row, "tool.ack")
      }
      const clean = note === undefined ? null : note.replace(/\s+/g, " ").trim() || null
      this.repo.acknowledgeDispatch(id, now, clean)
      this.ledger.append({ type: "dispatch.acknowledged", actor: agentID, subject_kind: "dispatch", subject_id: id, now, payload: { note: clean } })
      return this.toPublic(this.repo.getDispatch(id)!)
    })
  }

  // masp_subspace_read: the caller asked for the thread, so the pending message dispatches for that subspace are
  // delivered (tool.read) rather than pushed again.
  deliverPendingFor(agentID: string, subspaceID: string, via: DeliveredVia, messageIDs: string[]): number {
    const now = this.clock()
    return this.repo.transaction(() => {
      let n = 0
      for (const r of this.repo.listDispatches({ limit: 500, agent_id: agentID, subspace_id: subspaceID, state: "pending" })) {
        if (!r.ref || !messageIDs.includes(r.ref)) continue
        if (this.repo.markDelivered(r.id, now, via)) {
          this.ledger.append({ type: "dispatch.delivered", actor: agentID, subject_kind: "dispatch", subject_id: r.id, now, payload: { via } })
          n++
        }
      }
      return n
    })
  }

  // masp_inbox: the agent's own view; reading pending ones delivers them.
  inbox(agentID: string, state: "pending" | "all", limit: number): { dispatches: Dispatch[]; pending: number } | undefined {
    if (!this.repo.getAgent(agentID)) return undefined
    const rows = this.repo.listDispatches({ limit, agent_id: agentID, state: state === "pending" ? "pending" : undefined, order: "desc" }).filter(r => this.readable(r))
    const now = this.clock()
    const out = this.repo.transaction(() =>
      rows.map((r) => {
        if (r.delivered_at === null && this.repo.markDelivered(r.id, now, "tool.inbox")) {
          this.ledger.append({ type: "dispatch.delivered", actor: agentID, subject_kind: "dispatch", subject_id: r.id, now, payload: { via: "tool.inbox" } })
          this.given(r, "tool.inbox")
          return this.repo.getDispatch(r.id)!
        }
        return r
      }),
    )
    const pending = this.repo.listDispatches({ limit: 1000, agent_id: agentID, state: "pending" }).length
    return { dispatches: out.map((r) => this.toPublic(r)), pending }
  }

  // A room message put in front of the model has been read: move the member's cursor, so masp_subspace_read does not return
  // it again. The cursor moves over the unbroken run of messages this member has been given (or wrote); it stops at the first
  // one still pending or never addressed to it, so nothing is skipped, in whatever order an adapter claims its dispatches.
  private markRead(row: DispatchRow, now: number): void {
    if (!row.subspace_id || !row.ref || (row.kind !== "message" && row.kind !== "system")) return
    const member = this.repo.getMember(row.subspace_id, row.agent_id)
    if (!member || member.ended_at !== null) return
    const given = new Set(this.repo.listDispatches({ limit: 500, agent_id: row.agent_id, subspace_id: row.subspace_id }).filter((d) => d.delivered_at !== null && d.ref).map((d) => d.ref!))
    let through = member.last_read_seq
    for (const m of this.repo.listMessages(row.subspace_id, member.last_read_seq, 200)) {
      if (m.seq !== through + 1 || !(m.sender === row.agent_id || given.has(m.id))) break
      through = m.seq
    }
    if (through === member.last_read_seq) return
    this.repo.advanceRead(row.subspace_id, row.agent_id, through)
    this.ledger.append({ type: "subspace.read", actor: row.agent_id, subject_kind: "subspace", subject_id: row.subspace_id, now, payload: { through_seq: through } })
  }

  // LLD 12 §9.2: the recipient's cache model, when usage is reported; the fixed rules apply without it.
  private cacheOf: ((agentID: string) => AgentCache) | undefined
  private coldWakeMax = DEFAULT_OPT_LIMITS.coldWakeMaxContext
  useCacheModel(cacheOf: (agentID: string) => AgentCache, coldWakeMax: number): void { this.cacheOf = cacheOf; this.coldWakeMax = coldWakeMax }

  // Whether this dispatch may start or continue a model turn on its own (see ROOM_WAKE_LIMIT and LLD 12 §9.2).
  private wakes(r: DispatchRow, message: MessageRow | undefined): boolean {
    // MASP's own notices about an Agent's session (LLD 12 §7.2) never start a turn.
    // LLD 16 §7.6: the Port's notice wakes only when the wake rule said so.
    if (!r.subspace_id && r.kind === "system" && r.ref?.startsWith(PORT_NOTICE_REF)) return this.port?.noticeWakes(r) ?? false
    if (!r.subspace_id) return !(r.kind === "system" && (r.ref?.startsWith(OPT_NOTICE_REF) || r.ref?.startsWith(TOOL_NOTICE_REF)))
    // LLD 16 §7.1: what a Port has, or a sweep, starts no turn of the thread.
    if (this.port?.handles(r)) return false
    if (r.kind === "system") return false
    // LLD 14 §4.1: an invitation or a request to join follows the hold like a room message, and wakes an Agent at most once
    // per ROOM_WAKE_WINDOW_MS; the others wait for its next turn. The desktop notice still tells the user at once.
    if (r.kind === "invitation" || r.kind === "request") {
      if (this.repo.countJoinOffers(r.agent_id, r.created_at - ROOM_WAKE_WINDOW_MS, r.created_seq) > 0) return false
      return !(this.cacheOf && holdsFor(this.cacheOf(r.agent_id), this.coldWakeMax))
    }
    if (r.kind !== "message" || !message) return true
    if (message.kind !== "say") return false
    // LLD 14 §13.2, §13.4: a continuous room replaces the fixed room limit with its own rules.
    if (this.isContinuous(r.subspace_id)) return this.continuousFor(r.subspace_id, r.agent_id, message).wake
    if (!this.withinRoomLimit(r.subspace_id, message)) return false
    return !(this.cacheOf && holdsFor(this.cacheOf(r.agent_id), this.coldWakeMax))
  }

  private withinRoomLimit(room: string, message: { seq: number; created_at: number }): boolean {
    return this.repo.countRoomSays(room, message.created_at - ROOM_WAKE_WINDOW_MS, message.seq) <= ROOM_WAKE_LIMIT
  }

  // LLD 12 §9.4: callers waiting in a tool call for a room message. A message a waiting read will collect is `delivered`.
  private readonly roomWaiters = new Map<string, number>()
  waitingIn(room: string, agentID: string): boolean { return (this.roomWaiters.get(`${room}|${agentID}`) ?? 0) > 0 }

  // Resolves true when a room message dispatch for this Agent in this room is created, false on timeout or abort.
  waitForRoom(room: string, agentID: string, waitMs: number, signal?: AbortSignal): Promise<boolean> {
    const key = `${room}|${agentID}`
    this.roomWaiters.set(key, (this.roomWaiters.get(key) ?? 0) + 1)
    return new Promise<boolean>((resolve) => {
      const done = (value: boolean) => {
        this.waiters.delete(waiter)
        clearTimeout(timer)
        signal?.removeEventListener("abort", onAbort)
        const left = (this.roomWaiters.get(key) ?? 1) - 1
        if (left > 0) this.roomWaiters.set(key, left); else this.roomWaiters.delete(key)
        resolve(value)
      }
      const waiter = (row: DispatchRow) => { if (row.agent_id === agentID && row.subspace_id === room && row.kind === "message") done(true) }
      const onAbort = () => done(false)
      const timer = setTimeout(() => done(false), waitMs)
      this.waiters.add(waiter)
      if (signal?.aborted) return done(false)
      signal?.addEventListener("abort", onAbort, { once: true })
    })
  }

  // LLD 14 §13.8 (amends LLD 12 §9.6): whether a held room message is announced to the user. In an attended room every one is.
  // In a continuous room only one addressed to its recipient (or the member rule 4 chose) that MASP will not deliver itself:
  // not one that may wake, or is collected for a wake, on a host that can be given a turn (an idle Codex Agent cannot).
  heldNotice(row: { agent_id: string; subspace_id: string; ref: string | null }): boolean {
    const m = row.ref ? this.repo.getMessage(row.ref) : undefined
    if (!m || !this.isContinuous(row.subspace_id)) return true
    if (m.kind !== "say") return false
    const c = this.continuousFor(row.subspace_id, row.agent_id, m)
    if (!c.wake && c.reason === "not_addressed") return false
    const a = this.repo.getAgent(row.agent_id)
    const canWake = a !== undefined && (a.platform !== "codex" || this.clock() - a.last_seen < IN_TURN_MS)
    return !(canWake && (c.wake || c.reason === undefined))
  }

  // LLD 12 §9.5: where a room message just said is now, per recipient.
  deliveryFor(room: string, messageID: string, recipients: readonly string[], activeWindowMs: number): Delivery[] {
    const message = this.repo.getMessage(messageID)
    const now = this.clock()
    const continuous = message?.kind === "say" && this.isContinuous(room)
    return recipients.flatMap((id) => {
      const agent = this.repo.getAgent(id)
      if (!agent) return []
      return [deliveryOf({
        handle: agent.handle, platform: agent.platform, online: now - agent.last_seen < activeWindowMs, inTurn: now - agent.last_seen < IN_TURN_MS,
        waiting: this.waitingIn(room, id), withinRoomLimit: message ? continuous || this.withinRoomLimit(room, message) : true,
        cache: this.cacheOf?.(id),
        ...(continuous && message ? (() => { const c = this.continuousFor(room, id, message); return c.wake || !c.reason ? {} : { held: c.reason } })() : {}),
      }, this.coldWakeMax)]
    })
  }

  private toPublic(r: DispatchRow, viewer: Viewer = "agent"): Dispatch {
    const agent = this.repo.getAgent(r.agent_id)
    const room = r.subspace_id ? this.repo.getSubspace(r.subspace_id) : undefined
    const membership = room ? this.repo.getMember(room.id, r.agent_id) : undefined
    const hidden = viewer === "owner" && room !== undefined
    const member = !hidden && membership && membership.ended_at === null && this.consent(room!.id, r.agent_id)
    if (hidden) r = { ...r, text: ROOM_CONTENT_HIDDEN }
    // LLD 16 §7.8: the Port's notice is written when it is read, so one notice carries everything owed.
    if (!r.subspace_id && r.kind === "system" && r.ref?.startsWith(PORT_NOTICE_REF) && viewer === "agent") r = { ...r, text: this.noticeGiven.get(r.id) ?? this.port?.noticeTextFor(r) ?? r.text }
    const sender = this.repo.getAgent(r.sender)
    const message = room && r.ref ? this.repo.getMessage(r.ref) : undefined
    return {
      dispatch_id: r.id,
      agent_id: r.agent_id,
      agent_handle: agent?.handle ?? r.agent_id,
      sender: r.sender,
      sender_name: r.sender === LOCAL_PRINCIPAL_ID ? this.principalName() : r.sender,
      text: r.text,
      mode: r.mode,
      kind: r.kind,
      subspace_id: r.subspace_id,
      ref: r.ref,
      ...(room ? { subspace: {
        purpose: room.purpose, seq: message?.seq ?? null,
        sender_handle: sender?.handle ?? (r.sender === LOCAL_PRINCIPAL_ID ? this.principalName() : r.sender),
        sender_platform: sender?.platform ?? null, sender_space: sender?.directory ?? null, ...(message?.via ? { sender_via: message.via } : {}),
        members: this.repo.listMembers(room.id).filter((m) => m.ended_at === null).map((m) => this.repo.getAgent(m.member)?.handle ?? m.member),
        fields: member ? this.repo.listFields(room.id).map((f) => ({ name: f.name, value: JSON.parse(f.value) as unknown })) : [],
        secrets_waiting: member ? this.repo.listSecrets(room.id).filter((s) => s.taken_at === null && (s.for_member === r.agent_id || s.for_member === "*")).map((s) => s.name) : [],
      } } : {}),
      state: dispatchState(r),
      created_at: r.created_at,
      delivered_at: r.delivered_at,
      delivered_via: r.delivered_via,
      acknowledged_at: r.acknowledged_at,
      ack_note: r.ack_note,
      ...(this.wakes(r, message) ? {} : { wake: false }),
      ...(r.delivered_at === null && this.port?.handles(r) ? { port: true } : {}),
      ...(room && r.kind === "message" && this.isContinuous(room.id) ? { continuous: true } : {}),
      ...(r.kind === "message" && r.subspace_id && this.cacheOf ? cacheMark(this.cacheOf(r.agent_id)) : {}),
    }
  }
}
