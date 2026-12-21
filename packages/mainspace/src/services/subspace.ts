import { createHash } from "node:crypto"
import {
  LOCAL_PRINCIPAL_ID,
  ROOM_MODES,
  ROOM_MODE_FIELD,
  SUBSPACE_MAX_MEMBERS,
  MESSAGE_TEXT_MAX,
  READ_COMPACT_MORE,
  SECRET_VALUE_MAX,
  invitationID,
  messageID,
  requestID,
  secretID,
  spaceOf,
  subspaceID,
  type AccessRequest,
  type Field,
  type FieldSetRequest,
  type Invitation,
  type MemberRef,
  type Message,
  type OpenSubspaceRequest,
  type PendingInvitation,
  type SubspaceReadCompact,
  type Platform,
  type Relation,
  type SayRequest,
  type SecretPutRequest,
  type SecretRef,
  type SubspaceSummary,
  type SubspaceView,
  type SharedFile,
} from "@masp/shared"
import { ROOM_QUIET_TURNS, ROOM_SUBSTANCE_CHARS, WAIT_MAX_S, WAIT_MIN_S } from "@masp/shared"
import { FRESH_PACE, isProgress, paceAfter } from "./rooms.js"
import type { AgentRow, FieldRow, InvitationRow, MemberRow, MessageRow, Repository, RequestRow, SecretRow, SubspaceRow, SubspaceWaitRow } from "../db/repository.js"
import type { DispatchService } from "./dispatch.js"
import type { Ledger } from "./ledger.js"
import type { SecretKey } from "./secret.js"
import { fileReferences } from "./shared-files.js"
import { DEFAULT_ACTIVE_WINDOW_MS } from "./registry.js"
import { CACHE_TTL_DEFAULT_S } from "@masp/shared"
import { DEFAULTS, DEFAULT_OPT_LIMITS } from "../config.js"

export class SubspaceError extends Error {
  constructor(readonly code: string, readonly status: number, readonly extra: Record<string, unknown> = {}) {
    super(code)
  }
}
const err = (code: string, status: number, extra?: Record<string, unknown>) => new SubspaceError(code, status, extra)

export const RATE_LIMIT_PER_WINDOW = 30
export const RATE_WINDOW_MS = 10 * 60_000
export const DENIED_RETRY_MS = 10 * 60_000

// Box 6 Part 2 (LLD 07): every agent-to-agent communication is a subspace. The room, its members, the thread,
// typed fields, once-only secrets, invitations and access requests. Delivery to members is through Part 1's
// dispatches (kind message / invitation / request / system), so the adapters do not change. Nothing here knows a
// platform. Every write has its ledger event in the same transaction; nothing is deleted.
// How many of a room's newest messages are scanned for shared file references.
const SHARED_FILE_SCAN = 200

// LLD 16 §7.3: MASP's own record of a thread's steps lives in its self-space for its Port. The thread is not shown it:
// it would only pay to read what it already did.
export const HIDDEN_SELF_FIELDS: ReadonlySet<string> = new Set(["trail_recent", "trail_summary"])

export class SubspaceService {
  private consent: (room: string, agent: string) => boolean = () => true
  requireConsent(check: (room: string, agent: string) => boolean): void { this.consent = check }
  constructor(
    private readonly repo: Repository,
    private readonly ledger: Ledger,
    private readonly dispatch: DispatchService,
    private readonly secrets: SecretKey,
    private readonly clock: () => number = Date.now,
    private readonly activeWindowMs: number = DEFAULT_ACTIVE_WINDOW_MS,
    private readonly principalName: () => string = () => "owner",
    private readonly limits: { members: number; message: number } = { members: SUBSPACE_MAX_MEMBERS, message: MESSAGE_TEXT_MAX },
    private readonly digest: { max: number; notes: number } = { max: DEFAULTS.selfDigestMax, notes: DEFAULTS.selfDigestNotes },
  ) {
    dispatch.onRoomTurn((room) => this.pace(room, "turn"))
    dispatch.useActiveWindow(activeWindowMs)
  }

  // ---- LLD 14 Part B: a continuous room's pace (§13.4). The pause and the resume are one system line each, which never wakes.
  private pace(room: string, event: "turn" | "progress" | "prompt"): void {
    if (!this.dispatch.isContinuous(room)) return
    const row = this.repo.getSubspace(room)
    if (!row || row.closed_at !== null) return
    const now = this.clock()
    const before = this.repo.getRoomPace(room) ?? FRESH_PACE
    const next = paceAfter(before, event, now)
    if (next.pace.quiet !== before.quiet || next.pace.paused_at !== before.paused_at) this.repo.putRoomPace(room, next.pace)
    if (next.paused) this.system(row, `MASP paused this continuous room: ${ROOM_QUIET_TURNS} turns in a row brought no progress (no message over ${ROOM_SUBSTANCE_CHARS} characters, field change or secret). Messages now wait for each member's next turn. It resumes when a member posts progress or a member's user prompts it.`, now, this.recipients(room, LOCAL_PRINCIPAL_ID))
    if (next.resumed) this.system(row, "MASP resumed this continuous room.", now, this.recipients(room, LOCAL_PRINCIPAL_ID))
  }

  // A user prompt in a member's thread resumes that member's paused continuous rooms (§13.2: the user always wins).
  userPrompt(agentID: string): void {
    for (const room of this.repo.listSubspaces({ member: agentID, state: "open", limit: 1000 }).map((s) => s.id)) {
      if (this.repo.getMember(room, agentID)?.ended_at === null) this.pace(room, "prompt")
    }
  }

  // §13.4 (owner, 2026-11-23): the user typed `approved` in this Agent's own thread (its host's prompt hook relays it; the prompt
  // text never reaches MainSpace). Every open continuous room this Agent owns in which an active member is held at twice the budget
  // continues: the room's `budget_approved_at` moves to now, so its members' room tokens count again from here, and the held
  // messages may wake again. One `subspace.budget_approved` per room, in the same transaction. Nothing held: nothing changes.
  continueHeld(agentID: string): { continued: { subspace_id: string; purpose: string }[] } {
    const owner = this.agent(agentID)
    const now = this.clock()
    const released: string[] = []
    const continued = this.repo.transaction(() => this.repo.listSubspaces({ member: owner.id, state: "open", limit: 1000 }).flatMap((row) => {
      if (row.kind !== "room" || row.created_by !== owner.id || !this.dispatch.isContinuous(row.id)) return []
      const held = this.repo.listMembers(row.id).filter((m) => m.ended_at === null && m.member !== LOCAL_PRINCIPAL_ID && this.dispatch.budgetHeld(row.id, m.member)).map((m) => m.member)
      if (held.length === 0) return []
      this.repo.putRoomPace(row.id, { ...(this.repo.getRoomPace(row.id) ?? FRESH_PACE), budget_approved_at: now })
      this.ledger.append({ type: "subspace.budget_approved", actor: owner.id, subject_kind: "subspace", subject_id: row.id, now, payload: { held } })
      released.push(...held)
      return [{ subspace_id: row.id, purpose: row.purpose }]
    }))
    if (released.length) this.dispatch.release([...new Set(released)])
    return { continued }
  }

  // ---- open, list, read

  open(req: OpenSubspaceRequest, inviteOnly = false): { subspace: SubspaceSummary; created: boolean } {
    const creator = this.agent(req.agent_id)
    if (!clean(req.purpose)) throw err("VALIDATION", 400)
    const now = this.clock()
    if (req.idempotency_key) {
      const existing = this.repo.findSubspaceByIdempotency(creator.id, req.idempotency_key)
      if (existing) return { subspace: this.summary(existing, creator.id), created: false }
    }
    const members = this.resolveMany(req.members, { activeOnly: !inviteOnly })
    const unique = [...new Map(members.map((m) => [m.id, m])).values()].filter((m) => m.id !== creator.id)
    if (unique.some((m) => m.id === LOCAL_PRINCIPAL_ID)) throw err("MEMBER_UNKNOWN", 400, { unknown: [LOCAL_PRINCIPAL_ID] })
    if (unique.length + 1 > this.limits.members) throw err("TOO_MANY_MEMBERS", 400, { max: this.limits.members })
    const joining = inviteOnly ? [] : unique
    const row: SubspaceRow = { id: subspaceID(), purpose: clean(req.purpose), created_by: creator.id, space_key: spaceOf(creator.directory).key, created_at: now, closed_at: null, close_note: null, idempotency_key: req.idempotency_key ?? null, kind: "room", self_agent_id: null }
    this.repo.transaction(() => {
      this.repo.insertSubspace(row)
      this.repo.insertMember({ subspace_id: row.id, member: creator.id, role: "owner", added_by: creator.id, added_via: "open", added_at: now, last_read_seq: 0, ended_at: null, ended_by: null, end_reason: null, ended_seq: null })
      this.ledger.append({ type: "subspace.opened", actor: creator.id, subject_kind: "subspace", subject_id: row.id, now, payload: { purpose: row.purpose, space_key: row.space_key, members: joining.length } })
      for (const m of joining) {
        this.repo.insertMember({ subspace_id: row.id, member: m.id, role: "member", added_by: creator.id, added_via: "open", added_at: now, last_read_seq: 0, ended_at: null, ended_by: null, end_reason: null, ended_seq: null })
        this.ledger.append({ type: "subspace.member_added", actor: creator.id, subject_kind: "subspace", subject_id: row.id, now, payload: { member: m.id, role: "member", via: "open" } })
      }
      const text = `${creator.handle} opened this subspace for: ${row.purpose}` + (joining.length ? ` · members: ${joining.map((m) => m.handle).join(", ")}` : "") + ". You may leave with masp_subspace_leave."
      this.system(row, text, now, joining.map((m) => m.id))
      if (req.fields) for (const [name, f] of Object.entries(req.fields)) this.setField(row, creator, name, f.type, f.value, now, false)
    })
    return { subspace: this.summary(this.repo.getSubspace(row.id)!, creator.id), created: true }
  }

  list(callerID: string | undefined, scope: "mine" | "all", state: "open" | "closed" | "all", limit = 100, cursor?: string): SubspaceSummary[] {
    const rows = this.repo.listSubspaces({ state: state === "all" ? undefined : state, member: scope === "mine" ? callerID : undefined, limit, cursor })
    return rows.map((r) => this.summary(r, callerID))
  }

  listPage(callerID: string | undefined, scope: "mine" | "all", state: "open" | "closed" | "all", limit = 100, cursor?: string): { subspaces: SubspaceSummary[]; next_cursor: string | null } {
    const found = this.list(callerID, scope, state, limit + 1, cursor)
    const subspaces = found.slice(0, limit)
    // The caller's own self-space closes the last page of "mine", after its rooms (LLD 09).
    const last = found.length <= limit
    const own = last && scope === "mine" && state !== "closed" && callerID && callerID !== LOCAL_PRINCIPAL_ID && this.repo.getAgent(callerID) ? [this.summary(this.resolveSelf(callerID), callerID)] : []
    return { subspaces: [...subspaces, ...own], next_cursor: last ? null : subspaces.at(-1)!.subspace_id }
  }

  // The member's view, or the existence view with NOT_MEMBER for a non-member (LLD 07 §6.6a).
  // Without `sinceSeq` a member gets what it has not read yet (every message already returned to it, and its own, is skipped),
  // so reading a room twice does not return the thread twice; `sinceSeq` 0 is the whole thread. A self-space always starts at 0:
  // after a compaction the Agent re-reads all of its own notes.
  // `peek`: a read by the Agent's Port (LLD 16 §7.11) moves nothing of the thread's own: no read cursor, no delivery.
  read(id: string, callerID: string, sinceSeq?: number, limit = 50, via: "tool.read" | "tool.wait" = "tool.read", peek = false): SubspaceView {
    const row = this.visible(id, callerID)
    if (callerID === LOCAL_PRINCIPAL_ID) return { ...this.summary(row, undefined), fields: [], messages: [], secrets: [], invitations: [], requests: [], next_seq: this.repo.nextMessageSeq(id), shared_files: [], content_private: true }
    const m = this.repo.getMember(id, callerID)
    if (!m) throw err("NOT_MEMBER", 403, { subspace: this.summary(row, callerID), hint: "masp_subspace_request" })
    if (callerID !== LOCAL_PRINCIPAL_ID && !this.consent(id, callerID)) throw err("USER_APPROVAL_REQUIRED", 403)
    const maxSeq = m.ended_at !== null ? (m.ended_seq ?? 0) : undefined
    const listed = this.repo.listMessages(id, sinceSeq ?? (row.kind === "self" ? 0 : m.last_read_seq), limit, maxSeq)
    const last = listed[listed.length - 1]
    // LLD 16 §7.7: a status entry is replaced in the view by a later one for the same item; the history keeps them all.
    const current = listed.some((x) => x.status_item) ? this.repo.latestStatusSeqs(id) : undefined
    const messages = current ? listed.filter((x) => !x.status_item || current.has(x.seq)) : listed
    if (m.ended_at === null && !peek) {
      this.repo.transaction(() => {
        if (last && last.seq > m.last_read_seq) {
          this.repo.advanceRead(id, callerID, last.seq)
          this.ledger.append({ type: "subspace.read", actor: callerID, subject_kind: "subspace", subject_id: id, now: this.clock(), payload: { through_seq: last.seq } })
        }
        if (callerID !== LOCAL_PRINCIPAL_ID) this.dispatch.deliverPendingFor(callerID, id, via, listed.map((m) => m.id))
      })
    }
    return {
      ...this.summary(this.repo.getSubspace(id)!, callerID),
      fields: m.ended_at === null ? this.repo.listFields(id).filter((f) => !(row.kind === "self" && HIDDEN_SELF_FIELDS.has(f.name))).map((f) => this.field(f)) : [],
      messages: messages.map((x) => this.message(x)),
      secrets: m.ended_at === null ? this.repo.listSecrets(id).map((s) => this.secretRef(s)) : [],
      invitations: m.ended_at === null && m.role === "owner" ? this.repo.listInvitations(id).map((i) => this.invitation(i)) : [],
      requests: m.ended_at === null && m.role === "owner" ? this.repo.listRequests(id).map((r) => this.requestView(r)) : [],
      next_seq: maxSeq !== undefined ? maxSeq + 1 : this.repo.nextMessageSeq(id),
      shared_files: this.sharedFiles(id, callerID),
    }
  }

  // masp_subspace_read for an Agent: only the unread messages and what needs it to act, unless it asks for details. Its own
  // self-space is always whole: that is where it recovers its state after a compaction.
  readForAgent(id: string, callerID: string, sinceSeq: number | undefined, limit: number, details: boolean, via: "tool.read" | "tool.wait" = "tool.read", peek = false): SubspaceReadCompact | SubspaceView {
    const view = this.read(id, callerID, sinceSeq, limit, via, peek)
    if (details || view.kind === "self") return view
    const pending = <T extends { state: string }>(list: T[]) => list.filter((x) => x.state === "pending")
    const invitations = pending(view.invitations), requests = pending(view.requests)
    const waiting = view.secrets.filter((s) => s.state === "waiting" && s.for === callerID).map((s) => s.name)
    return {
      subspace_id: view.subspace_id, purpose: view.purpose, state: view.state, relation: view.relation, message_count: view.message_count,
      messages: view.messages.map((m) => ({ seq: m.seq, from: m.sender_handle, kind: m.kind, text: m.text, ...(m.to?.length ? { to: m.to.map((t) => this.handleOf(t)) } : {}), ...(m.files?.length ? { files: m.files } : {}), ...(m.via ? { via: m.via } : {}) })),
      next_seq: view.next_seq,
      ...(view.close_note ? { close_note: view.close_note } : {}),
      ...(waiting.length ? { waiting_secrets: waiting } : {}),
      ...(invitations.length ? { invitations } : {}),
      ...(requests.length ? { requests } : {}),
      more: READ_COMPACT_MORE,
    }
  }

  sharedFiles(id: string, callerID: string): SharedFile[] {
    if (callerID === LOCAL_PRINCIPAL_ID) throw err("CONTENT_PRIVATE", 403)
    const row = this.visible(id, callerID)
    const member = this.repo.getMember(id, callerID)
    if (!member) throw err("NOT_MEMBER", 403, { subspace: this.summary(row, callerID) })
    if (callerID !== LOCAL_PRINCIPAL_ID && !this.consent(id, callerID)) throw err("USER_APPROVAL_REQUIRED", 403)
    const max = member.ended_at === null ? undefined : member.ended_seq ?? 0
    const files = new Map<string, SharedFile>()
    // Only the newest messages are scanned, so a read costs a fixed amount however long the room has run.
    for (const message of this.repo.latestMessages(id, "say", SHARED_FILE_SCAN, max)) {
      for (const file of fileReferences(message.text)) files.set(file.path, { ...file, message_id: message.id, shared_by: this.handleOf(message.sender), shared_at: message.created_at })
    }
    return [...files.values()].reverse()
  }

  // What the Box 2 context block needs: the caller's open subspaces with unread and waiting secrets, pending
  // invitations and (for owners) pending requests, and how many subspaces exist.
  contextFor(agentID: string): { mine: { subspace_id: string; purpose: string; others: string[]; unread: number; secrets_waiting: string[]; owner: boolean; requests_pending: number }[]; invited: { subspace_id: string; purpose: string; by: string }[]; total: number; self?: SelfContext } {
    const mine = this.repo.listMembershipsOf(agentID).map((m) => {
      const s = this.repo.getSubspace(m.subspace_id)!
      if (s.closed_at !== null || s.kind === "self") return undefined
      const members = this.repo.listMembers(s.id).filter((x) => x.ended_at === null && x.member !== agentID && x.member !== LOCAL_PRINCIPAL_ID)
      return {
        subspace_id: s.id,
        purpose: s.purpose,
        others: members.map((x) => this.handleOf(x.member)),
        unread: Math.max(0, this.repo.nextMessageSeq(s.id) - 1 - m.last_read_seq),
        secrets_waiting: this.consent(s.id, agentID) ? this.repo.listSecrets(s.id).filter((x) => x.taken_at === null && (x.for_member === agentID || x.for_member === "*") && x.put_by !== agentID).map((x) => x.name) : [],
        owner: m.role === "owner",
        requests_pending: m.role === "owner" ? this.repo.listRequests(s.id).filter((r) => r.answered_at === null).length : 0,
      }
    }).filter((x): x is NonNullable<typeof x> => x !== undefined)
    const invited = this.repo.listInvitationsFor(agentID).map((i) => ({ subspace_id: i.subspace_id, purpose: this.repo.getSubspace(i.subspace_id)!.purpose, by: this.handleOf(i.invited_by) }))
    const self = this.repo.getAgent(agentID) ? this.selfContext(agentID) : undefined
    return { mine, invited, total: this.repo.listSubspaces({ state: "open", limit: 10_000 }).length, ...(self ? { self } : {}) }
  }

  // LLD 10 §10: pending invitations of one platform's Agents, for that platform's adapter to notify the user locally.
  // Metadata only: no purpose, note or content, since a desktop notification is visible to anyone at the screen.
  pendingInvitationsOn(platform: Platform): PendingInvitation[] {
    return this.repo.listPendingInvitationsOnPlatform(platform).flatMap((i) => {
      const agent = this.repo.getAgent(i.agent_id)
      if (!agent || this.repo.getSubspace(i.subspace_id)?.closed_at !== null) return []
      return [{ invitation_id: i.id, subspace_id: i.subspace_id, agent_id: agent.id, agent_handle: agent.handle, space: spaceOf(agent.directory).name, by: this.handleOf(i.invited_by), created_at: i.created_at }]
    })
  }

  // ---- self-spaces (LLD 09): one private room per Agent, visible to that Agent only

  // Idempotent. Called in RegistryService.register's transaction for live Agents, and lazily for every other one.
  provisionSelf(agentID: string, now: number = this.clock()): SubspaceRow {
    const existing = this.repo.findSelfSubspace(agentID)
    if (existing) return existing
    const agent = this.agent(agentID)
    const row: SubspaceRow = { id: subspaceID(), purpose: `Private memory of ${agent.handle}`, created_by: agent.id, space_key: spaceOf(agent.directory).key, created_at: now, closed_at: null, close_note: null, idempotency_key: null, kind: "self", self_agent_id: agent.id }
    this.repo.transaction(() => {
      this.repo.insertSubspace(row)
      this.repo.insertMember({ subspace_id: row.id, member: agent.id, role: "owner", added_by: agent.id, added_via: "open", added_at: now, last_read_seq: 0, ended_at: null, ended_by: null, end_reason: null, ended_seq: null })
      this.repo.insertConsent(row.id, agent.id, 1, "self", now, "self")
      this.ledger.append({ type: "subspace.opened", actor: agent.id, subject_kind: "subspace", subject_id: row.id, now, payload: { kind: "self", basis: "self", space_key: row.space_key } })
    })
    return this.repo.findSelfSubspace(agentID)!
  }

  resolveSelf(agentID: string): SubspaceRow {
    if (agentID === LOCAL_PRINCIPAL_ID) throw err("NOT_FOUND", 404)
    return this.repo.findSelfSubspace(agentID) ?? this.provisionSelf(agentID)
  }

  isSelf(id: string): SubspaceRow | undefined {
    const row = this.repo.getSubspace(id)
    return row?.kind === "self" ? row : undefined
  }

  // The host compacted this Agent's context; the next context render carries the recovery digest once.
  recordCompaction(agentID: string, source: string): void {
    const now = this.clock()
    this.repo.transaction(() => {
      if (this.repo.pendingCompaction(agentID)) return
      this.repo.insertCompaction(agentID, source, now)
      this.ledger.append({ type: "agent.compacted", actor: agentID, subject_kind: "agent", subject_id: agentID, now, payload: { source } })
    })
  }

  private selfContext(agentID: string): SelfContext {
    const row = this.resolveSelf(agentID)
    const fields = this.repo.listFields(row.id).filter((f) => !HIDDEN_SELF_FIELDS.has(f.name))
    const vault = this.liveVault(row.id)
    const out: SelfContext = { subspace_id: row.id, notes: this.repo.countMessages(row.id, "say"), fields: fields.map((f) => f.name), vault: vault.map((v) => v.name) }
    const pending = this.repo.pendingCompaction(agentID)
    if (!pending) return out
    // Reading is not delivering: the digest is offered until the adapter confirms it reached the model (recoveryDelivered).
    const notes = this.repo.latestMessages(row.id, "say", this.digest.notes)
    out.recovery = renderRecovery(fields.map((f) => `${f.name} = ${renderValue(f.type, f.value)}`), notes.reverse().map((n) => `#${n.seq} ${n.text}`), out.vault, this.digest.max)
    out.recovery_id = pending.id
    return out
  }

  // The receipt for a recovery digest: one time, for the Agent's own pending compaction, with its ledger event.
  recoveryDelivered(agentID: string, compactionID: number): boolean {
    const now = this.clock()
    return this.repo.transaction(() => {
      const pending = this.repo.pendingCompaction(agentID)
      if (!pending || pending.id !== compactionID || !this.repo.markRecoveryDelivered(pending.id, now)) return false
      this.ledger.append({ type: "agent.recovery_delivered", actor: agentID, subject_kind: "agent", subject_id: agentID, now, payload: { compaction: pending.id } })
      return true
    })
  }

  private liveVault(id: string): Omit<SecretRow, "ciphertext">[] {
    return this.repo.listSecrets(id).filter((x) => x.retained === 1 && x.retired_at === null)
  }

  private notSelf(row: SubspaceRow): void {
    if (row.kind === "self") throw err("SELF_SPACE_PRIVATE", 403)
  }

  // A self-space does not exist for anyone but its Agent (SS-04): NOT_FOUND, not FORBIDDEN.
  private visible(id: string, callerID: string | undefined): SubspaceRow {
    const row = this.subspace(id)
    if (row.kind === "self" && row.self_agent_id !== callerID) throw err("NOT_FOUND", 404)
    // A board (LLD 16 §7.9) has no members and is not a room: it is read and written by name, through ApprovalService.
    if (row.kind === "board") throw err("VALIDATION", 400, { hint: 'This is a work board: use subspace_id "board" or "board:all".' })
    return row
  }

  // ---- say, fields, secrets

  say(id: string, req: SayRequest, via: string | null = null): Message {
    if (req.agent_id === LOCAL_PRINCIPAL_ID) throw err("CONTENT_PRIVATE", 403)
    const row = this.visible(id, req.agent_id)
    if (row.closed_at !== null) throw err("CLOSED", 409)
    if (row.kind === "self" && req.to?.length) throw err("SELF_SPACE_PRIVATE", 400)
    const sender = this.member(row, req.agent_id)
    if (!req.text.trim() || req.text.length > this.limits.message) throw err("VALIDATION", 400, { max: this.limits.message })
    const now = this.clock()
    if (req.idempotency_key) {
      const existing = this.repo.findMessageByIdempotency(sender.member, req.idempotency_key)
      if (existing) {
        if (existing.subspace_id !== id) throw err("IDEMPOTENCY_CONFLICT", 409)
        return this.message(existing)
      }
    }
    if (sender.member !== LOCAL_PRINCIPAL_ID && this.repo.countRecentMessages(id, sender.member, now - RATE_WINDOW_MS) >= RATE_LIMIT_PER_WINDOW) throw err("RATE", 429, { per: RATE_LIMIT_PER_WINDOW, window_min: RATE_WINDOW_MS / 60_000 })
    const to = req.to ? [...new Set(this.resolveMany(req.to, { activeOnly: false }).map((a) => a.id))] : undefined
    if (to) for (const t of to) if (!this.isActiveMember(id, t)) throw err("NOT_MEMBER", 400, { member: t })
    return this.repo.transaction(() => {
      const msg: MessageRow = { id: messageID(), subspace_id: id, seq: this.repo.nextMessageSeq(id), sender: sender.member, kind: "say", text: req.text, to_members: to ? JSON.stringify(to) : null, idempotency_key: req.idempotency_key ?? null, created_at: now, via, status_item: null, wake: req.wake && via !== "port" && row.kind !== "self" ? 1 : null }
      this.repo.insertMessage(msg)
      // A Port writing as its thread does not mark the room read for the thread.
      if (via !== "port") this.repo.advanceRead(id, sender.member, msg.seq)
      this.ledger.append({ type: "subspace.message", actor: sender.member, subject_kind: "subspace", subject_id: id, now, payload: { message_id: msg.id, seq: msg.seq, kind: "say", to: to ?? null, text_hash: hash(req.text), length: req.text.length, ...(via ? { via } : {}) } })
      this.fanOut(row, msg, to)
      if (isProgress(req.text)) this.pace(id, "progress")
      return this.message(msg)
    })
  }

  fieldSet(id: string, name: string, req: FieldSetRequest): Field {
    if (req.agent_id === LOCAL_PRINCIPAL_ID) throw err("CONTENT_PRIVATE", 403)
    const row = this.visible(id, req.agent_id)
    if (row.closed_at !== null) throw err("CLOSED", 409)
    const setter = this.agent(req.agent_id)
    this.member(row, setter.id)
    const operation = `field:${id}:${name}`
    const previous = req.idempotency_key ? this.repo.getSubspaceReceipt(setter.id, operation, req.idempotency_key) : undefined
    if (previous) return JSON.parse(previous) as Field
    // LLD 14 §13.2: the room field `mode` is the owner's, a text value of "attended" or "continuous"; never on a self-space.
    if (name === ROOM_MODE_FIELD) {
      if (row.kind === "self") throw err("SELF_SPACE_PRIVATE", 403)
      if (row.created_by !== setter.id) throw err("NOT_OWNER", 403)
      if (req.type !== "text" || !(ROOM_MODES as readonly unknown[]).includes(req.value)) throw err("VALIDATION", 400, { field: ROOM_MODE_FIELD, values: ROOM_MODES })
    }
    const now = this.clock()
    return this.repo.transaction(() => {
      if (name === ROOM_MODE_FIELD) this.repo.putRoomPace(id, FRESH_PACE)
      else this.pace(id, "progress")
      const result = this.setField(row, setter, name, req.type, req.value, now, true)
      if (req.idempotency_key) this.repo.insertSubspaceReceipt(setter.id, operation, req.idempotency_key, JSON.stringify(result))
      return result
    })
  }

  secretPut(id: string, req: SecretPutRequest): SecretRef {
    if (req.agent_id === LOCAL_PRINCIPAL_ID) throw err("NOT_FOR_YOU", 403)
    const row = this.visible(id, req.agent_id)
    if (row.closed_at !== null) throw err("CLOSED", 409)
    const putter = this.agent(req.agent_id)
    this.member(row, putter.id)
    if (Buffer.byteLength(req.value, "utf8") > SECRET_VALUE_MAX) throw err("VALIDATION", 400, { max_bytes: SECRET_VALUE_MAX })
    if (row.kind === "self") return this.storeVault(row, putter.id, req.name, req.value, req.idempotency_key)
    const operation = `secret:${id}:${req.name}`
    const previous = req.idempotency_key ? this.repo.getSubspaceReceipt(putter.id, operation, req.idempotency_key) : undefined
    if (previous) return JSON.parse(previous) as SecretRef
    const forMember = req.for === "*" ? "*" : this.resolve(req.for).id
    if (forMember !== "*" && !this.isActiveMember(id, forMember)) throw err("NOT_MEMBER", 400, { member: forMember })
    if (forMember === LOCAL_PRINCIPAL_ID) throw err("NOT_FOR_OBSERVER", 400)
    if (this.repo.findSecret(id, req.name, forMember)) throw err("EXISTS", 409, { name: req.name, for: forMember })
    const now = this.clock()
    const srow: SecretRow = { id: secretID(), subspace_id: id, name: req.name, for_member: forMember, put_by: putter.id, ciphertext: this.secrets.encrypt(id, req.name, req.value), put_at: now, taken_by: null, taken_at: null }
    return this.repo.transaction(() => {
      this.repo.insertSecret(srow)
      this.ledger.append({ type: "subspace.secret_put", actor: putter.id, subject_kind: "subspace", subject_id: id, now, payload: { secret_id: srow.id, name: req.name, for: forMember } })
      const text = `${putter.handle} put a secret named "${req.name}" for ${forMember === "*" ? "any member" : this.handleOf(forMember)}: take it once with masp_secret_take {subspace_id: "${id}", name: "${req.name}"}.`
      this.system(row, text, now, forMember === "*" ? this.recipients(id, putter.id) : [forMember])
      this.pace(id, "progress")
      const result = this.secretRef(srow)
      if (req.idempotency_key) this.repo.insertSubspaceReceipt(putter.id, operation, req.idempotency_key, JSON.stringify(result))
      return result
    })
  }

  // Once only: the conditional UPDATE must change a row before anything is decrypted. In a self-space the vault
  // value is revealed again without being consumed. `keep` files a taken room secret into the taker's vault.
  secretTake(id: string, name: string, agentID: string, keep = false): { name: string; value: string; kept?: boolean } {
    if (agentID === LOCAL_PRINCIPAL_ID) throw err("NOT_FOR_YOU", 403)
    const row = this.visible(id, agentID)
    if (row.closed_at !== null) throw err("CLOSED", 409)
    const taker = this.agent(agentID)
    this.member(row, taker.id)
    if (row.kind === "self") return this.revealVault(row, name, taker.id)
    const mine = this.repo.findSecret(id, name, taker.id) ?? this.repo.findSecret(id, name, "*")
    if (!mine) {
      const any = this.repo.listSecrets(id).filter((s) => s.name === name)
      if (any.length === 0) throw err("NOT_FOUND", 404)
      const taken = any.find((s) => s.taken_at !== null && (s.for_member === taker.id || s.for_member === "*"))
      if (taken) throw err("TAKEN", 409, { by: taken.taken_by, at: taken.taken_at })
      throw err("NOT_FOR_YOU", 403)
    }
    const now = this.clock()
    return this.repo.transaction(() => {
      if (!this.repo.takeSecret(mine.id, taker.id, now)) throw err("TAKEN", 409)
      const value = this.secrets.decrypt(id, name, this.repo.readCiphertext(mine.id)!)
      this.ledger.append({ type: "subspace.secret_taken", actor: taker.id, subject_kind: "subspace", subject_id: id, now, payload: { secret_id: mine.id, name } })
      if (!keep) return { name, value }
      const vault = this.resolveSelf(taker.id)
      const kept = this.storeVault(vault, taker.id, name, value, undefined, { subspace_id: id, secret_id: mine.id })
      return { name, value, kept: kept.state === "stored" }
    })
  }

  private storeVault(row: SubspaceRow, agentID: string, name: string, value: string, key?: string, from?: { subspace_id: string; secret_id: string }): SecretRef {
    const operation = `vault:${row.id}:${name}`
    const previous = key ? this.repo.getSubspaceReceipt(agentID, operation, key) : undefined
    if (previous) return JSON.parse(previous) as SecretRef
    const now = this.clock()
    const srow: SecretRow = { id: secretID(), subspace_id: row.id, name, for_member: agentID, put_by: agentID, ciphertext: this.secrets.encrypt(row.id, name, value), put_at: now, taken_by: null, taken_at: null, retained: 1, retired_at: null, retired_by: null }
    return this.repo.transaction(() => {
      const old = this.repo.findStoredVault(row.id, name)
      if (old && this.repo.retireVault(old.id, agentID, now)) this.ledger.append({ type: "subspace.secret_retired", actor: agentID, subject_kind: "subspace", subject_id: row.id, now, payload: { secret_id: old.id, name, replaced_by: srow.id } })
      this.repo.insertSecret(srow)
      this.ledger.append(from
        ? { type: "subspace.secret_kept", actor: agentID, subject_kind: "subspace", subject_id: row.id, now, payload: { secret_id: srow.id, name, from_subspace: from.subspace_id, from_secret: from.secret_id } }
        : { type: "subspace.secret_put", actor: agentID, subject_kind: "subspace", subject_id: row.id, now, payload: { secret_id: srow.id, name, for: agentID, retained: true } })
      const result = this.secretRef(srow)
      if (key) this.repo.insertSubspaceReceipt(agentID, operation, key, JSON.stringify(result))
      return result
    })
  }

  private revealVault(row: SubspaceRow, name: string, agentID: string): { name: string; value: string } {
    const stored = this.repo.findStoredVault(row.id, name)
    if (!stored) {
      if (this.repo.listSecrets(row.id).some((s) => s.name === name)) throw err("VAULT_RETIRED", 409)
      throw err("NOT_FOUND", 404)
    }
    const now = this.clock()
    return this.repo.transaction(() => {
      const value = this.secrets.decrypt(row.id, name, this.repo.readCiphertext(stored.id)!)
      this.ledger.append({ type: "subspace.secret_revealed", actor: agentID, subject_kind: "subspace", subject_id: row.id, now, payload: { secret_id: stored.id, name } })
      return { name, value }
    })
  }

  // ---- invitations and requests (LLD 07 §6.6b)

  invite(id: string, ownerID: string, agentRef: string, note?: string): Invitation {
    const row = this.openSubspace(id)
    this.notSelf(row)
    const owner = this.owner(row, ownerID)
    const target = this.resolve(agentRef)
    if (this.isActiveMember(id, target.id)) throw err("ALREADY_MEMBER", 409)
    if (this.repo.findPendingInvitation(id, target.id)) throw err("PENDING", 409)
    const now = this.clock()
    const inv: InvitationRow = { id: invitationID(), subspace_id: id, agent_id: target.id, invited_by: owner.member, note: note ? clean(note) : null, created_at: now, answered_at: null, answer: null, answer_note: null }
    return this.repo.transaction(() => {
      this.repo.insertInvitation(inv)
      this.ledger.append({ type: "subspace.invited", actor: owner.member, subject_kind: "subspace", subject_id: id, now, payload: { invitation_id: inv.id, agent: target.id } })
      const members = this.repo.listMembers(id).filter((m) => m.ended_at === null && m.member !== LOCAL_PRINCIPAL_ID).map((m) => this.handleOf(m.member))
      const text = `${this.handleOf(owner.member)}, owner of subspace ${id} "${row.purpose}", invites you to join${inv.note ? ": " + inv.note : ""}. Members: ${members.join(", ")}. Answer with masp_subspace_accept {subspace_id: "${id}"} or masp_subspace_decline {subspace_id: "${id}"}.`
      this.dispatch.create(target.id, { text, mode: "queue" }, owner.member, { kind: "invitation", subspace_id: id, ref: inv.id })
      return this.invitation(inv)
    })
  }

  answerInvitation(id: string, agentID: string, answer: "accept" | "decline", note?: string): { subspace?: SubspaceSummary; invitation: Invitation } {
    const row = this.subspace(id)
    this.notSelf(row)
    const inv = this.repo.findPendingInvitation(id, agentID)
    if (!inv) throw err("NOT_PENDING", 409)
    if (row.closed_at !== null) throw err("CLOSED", 409)
    const now = this.clock()
    const agent = this.agent(agentID)
    return this.repo.transaction(() => {
      this.repo.answerInvitation(inv.id, now, answer === "accept" ? "accepted" : "declined", note ? clean(note) : null)
      const after = { ...inv, answered_at: now, answer: answer === "accept" ? "accepted" : "declined", answer_note: note ? clean(note) : null }
      if (answer === "decline") {
        this.ledger.append({ type: "subspace.invitation_declined", actor: agentID, subject_kind: "subspace", subject_id: id, now, payload: { invitation_id: inv.id } })
        return { invitation: this.invitation(after) }
      }
      this.ledger.append({ type: "subspace.invitation_accepted", actor: agentID, subject_kind: "subspace", subject_id: id, now, payload: { invitation_id: inv.id } })
      this.join(row, agent, inv.invited_by, "invitation", now)
      return { subspace: this.summary(row, agentID), invitation: this.invitation(after) }
    })
  }

  request(id: string, agentID: string, note: string): AccessRequest {
    const row = this.openSubspace(id)
    if (row.kind === "self") throw err("NOT_FOUND", 404)
    const agent = this.agent(agentID)
    if (!clean(note)) throw err("VALIDATION", 400)
    if (this.isActiveMember(id, agent.id)) throw err("ALREADY_MEMBER", 409)
    if (this.repo.findPendingRequest(id, agent.id)) throw err("PENDING", 409)
    const now = this.clock()
    const last = this.repo.lastAnsweredRequest(id, agent.id)
    if (last?.answer === "denied" && last.answered_at !== null && now - last.answered_at < DENIED_RETRY_MS) throw err("DENIED_RECENTLY", 429, { retry_after_s: Math.ceil((DENIED_RETRY_MS - (now - last.answered_at)) / 1000) })
    const r: RequestRow = { id: requestID(), subspace_id: id, agent_id: agent.id, note: clean(note), created_at: now, answered_at: null, answer: null, answered_by: null, reason: null }
    return this.repo.transaction(() => {
      this.repo.insertRequest(r)
      this.ledger.append({ type: "subspace.access_requested", actor: agent.id, subject_kind: "subspace", subject_id: id, now, payload: { request_id: r.id } })
      const text = `${agent.handle} asks to join your subspace ${id} "${row.purpose}": ${r.note}. Answer with masp_subspace_approve {subspace_id: "${id}", agent: "${agent.handle}"} or masp_subspace_deny {subspace_id: "${id}", agent: "${agent.handle}", reason}.`
      this.dispatch.create(row.created_by, { text, mode: "queue" }, agent.id, { kind: "request", subspace_id: id, ref: r.id })
      return this.requestView(r)
    })
  }

  answerRequest(id: string, ownerID: string, agentRef: string, answer: "approve" | "deny", reason?: string, deferJoin = false): { subspace?: SubspaceSummary; request: AccessRequest } {
    const row = this.subspace(id)
    this.notSelf(row)
    const owner = this.owner(row, ownerID)
    const target = this.resolve(agentRef)
    const r = this.repo.findPendingRequest(id, target.id)
    if (!r) throw err("NOT_PENDING", 409)
    if (row.closed_at !== null) throw err("CLOSED", 409)
    const now = this.clock()
    const cleanReason = reason ? clean(reason) : null
    return this.repo.transaction(() => {
      this.repo.answerRequest(r.id, now, answer === "approve" ? "approved" : "denied", owner.member, cleanReason)
      const after = { ...r, answered_at: now, answer: answer === "approve" ? "approved" : "denied", answered_by: owner.member, reason: cleanReason }
      if (answer === "deny") {
        this.ledger.append({ type: "subspace.access_denied", actor: owner.member, subject_kind: "subspace", subject_id: id, now, payload: { request_id: r.id, agent: target.id, ...noted("reason", cleanReason) } })
        this.dispatch.create(target.id, { text: `Your request to join subspace ${id} "${row.purpose}" was denied by ${this.handleOf(owner.member)}${cleanReason ? ": " + cleanReason : ""}.`, mode: "queue" }, owner.member, { kind: "system", subspace_id: id, ref: r.id })
        return { request: this.requestView(after) }
      }
      this.ledger.append({ type: "subspace.access_approved", actor: owner.member, subject_kind: "subspace", subject_id: id, now, payload: { request_id: r.id, agent: target.id } })
      if (!deferJoin) this.join(row, target, owner.member, "request", now)
      return { subspace: this.summary(row, target.id), request: this.requestView(after) }
    })
  }

  // ---- leave, remove, close (LLD 07 §6.7, §6.8)

  leave(id: string, agentID: string, note?: string): SubspaceSummary {
    const row = this.subspace(id)
    this.notSelf(row)
    const m = this.member(row, agentID)
    if (m.role === "owner") throw err("OWNER_CANNOT_LEAVE", 409)
    if (m.role === "observer") throw err("NOT_MEMBER", 403)
    const now = this.clock()
    return this.repo.transaction(() => {
      const seq = this.repo.nextMessageSeq(id) - (row.closed_at !== null ? 1 : 0)
      this.repo.endMember(id, agentID, now, agentID, "left", seq)
      this.ledger.append({ type: "subspace.member_left", actor: agentID, subject_kind: "subspace", subject_id: id, now, payload: { member: agentID, ...noted("note", note ? clean(note) : null) } })
      if (row.closed_at === null) this.system(row, `${this.handleOf(agentID)} left${note ? ": " + clean(note) : ""}.`, now, this.recipients(id, agentID))
      return this.summary(row, agentID)
    })
  }

  remove(id: string, ownerID: string, memberRef: string, reason: string): SubspaceSummary {
    const row = this.openSubspace(id)
    this.notSelf(row)
    const owner = this.owner(row, ownerID)
    const target = this.resolve(memberRef)
    const m = this.repo.getMember(id, target.id)
    if (!m || m.ended_at !== null) throw err("ENDED", 409)
    if (m.role === "observer") throw err("CANNOT_REMOVE_OBSERVER", 409)
    if (m.role === "owner") throw err("NOT_MEMBER", 400)
    const cleanReason = clean(reason)
    if (!cleanReason) throw err("REASON", 400)
    const now = this.clock()
    return this.repo.transaction(() => {
      const seq = this.repo.nextMessageSeq(id)
      this.repo.endMember(id, target.id, now, owner.member, cleanReason, seq)
      this.ledger.append({ type: "subspace.member_removed", actor: owner.member, subject_kind: "subspace", subject_id: id, now, payload: { member: target.id, ...noted("reason", cleanReason) } })
      // Everyone, the removed member included (its last delivery).
      this.system(row, `${this.handleOf(owner.member)} removed ${target.handle}: ${cleanReason}.`, now, [...this.recipients(id, owner.member), target.id])
      return this.summary(row, owner.member)
    })
  }

  close(id: string, ownerID: string, note?: string): SubspaceSummary {
    const row = this.subspace(id)
    this.notSelf(row)
    const owner = this.owner(row, ownerID)
    if (row.closed_at !== null) throw err("CLOSED", 409)
    const now = this.clock()
    const cleanNote = note ? clean(note) : null
    return this.repo.transaction(() => {
      this.system(row, `${this.handleOf(owner.member)} closed this subspace${cleanNote ? ": " + cleanNote : ""}.`, now, this.recipients(id, owner.member))
      this.repo.closeSubspace(id, now, cleanNote)
      for (const invitation of this.repo.listInvitations(id).filter((i) => i.answered_at === null)) {
        this.repo.answerInvitation(invitation.id, now, "withdrawn", null)
        this.ledger.append({ type: "subspace.invitation_withdrawn", actor: owner.member, subject_kind: "subspace", subject_id: id, now, payload: { invitation_id: invitation.id } })
      }
      for (const request of this.repo.listRequests(id).filter((r) => r.answered_at === null)) {
        this.repo.answerRequest(request.id, now, "withdrawn", owner.member, null)
        this.ledger.append({ type: "subspace.access_withdrawn", actor: owner.member, subject_kind: "subspace", subject_id: id, now, payload: { request_id: request.id } })
      }
      this.ledger.append({ type: "subspace.closed", actor: owner.member, subject_kind: "subspace", subject_id: id, now, payload: { ...noted("note", cleanNote), messages: this.repo.countMessages(id) } })
      return this.summary(this.repo.getSubspace(id)!, owner.member)
    })
  }

  // ---- internals

  private join(row: SubspaceRow, agent: { id: string; handle: string }, by: string, via: "invitation" | "request", now: number): void {
    const existing = this.repo.getMember(row.id, agent.id)
    if (existing && existing.ended_at === null) return
    if (this.repo.listMembers(row.id).filter((m) => m.ended_at === null && m.role !== "observer").length >= this.limits.members) throw err("TOO_MANY_MEMBERS", 400, { max: this.limits.members })
    // Rejoining appends a new membership generation; ended memberships remain intact.
    this.repo.insertMember({ subspace_id: row.id, member: agent.id, role: "member", added_by: by, added_via: via, added_at: now, last_read_seq: 0, ended_at: null, ended_by: null, end_reason: null, ended_seq: null })
    this.ledger.append({ type: "subspace.member_added", actor: by, subject_kind: "subspace", subject_id: row.id, now, payload: { member: agent.id, role: "member", via } })
    this.system(row, `${agent.handle} joined (${via === "invitation" ? "invited by" : "approved by"} ${this.handleOf(by)}).`, now, this.recipients(row.id, ""))
  }

  private setField(row: SubspaceRow, setter: { id: string; handle: string }, name: string, type: Field["type"], value: unknown, now: number, deliver: boolean): Field {
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(name)) throw err("FIELD_NAME", 400, { name })
    const encoded = validateField(type, value, (id) => this.isActiveMember(row.id, id))
    const frow: FieldRow = { subspace_id: row.id, name, type, value: encoded, set_by: setter.id, set_at: now }
    this.repo.upsertField(frow)
    this.ledger.append({ type: "subspace.field_set", actor: setter.id, subject_kind: "subspace", subject_id: row.id, now, payload: { name, type, value_hash: hash(encoded) } })
    const msg: MessageRow = { id: messageID(), subspace_id: row.id, seq: this.repo.nextMessageSeq(row.id), sender: setter.id, kind: "field", text: `${name} = ${renderValue(type, encoded)}`, to_members: null, idempotency_key: null, created_at: now }
    this.repo.insertMessage(msg)
    this.repo.advanceRead(row.id, setter.id, msg.seq)
    if (deliver) this.fanOut(row, msg, undefined)
    return this.field(frow)
  }

  private system(row: SubspaceRow, text: string, now: number, recipients: string[]): void {
    const msg: MessageRow = { id: messageID(), subspace_id: row.id, seq: this.repo.nextMessageSeq(row.id), sender: LOCAL_PRINCIPAL_ID, kind: "system", text, to_members: null, idempotency_key: null, created_at: now }
    this.repo.insertMessage(msg)
    this.ledger.append({ type: "subspace.message", actor: LOCAL_PRINCIPAL_ID, subject_kind: "subspace", subject_id: row.id, now, payload: { message_id: msg.id, seq: msg.seq, kind: "system", text_hash: hash(text), length: text.length } })
    for (const r of recipients) this.dispatch.create(r, { text, mode: "queue" }, LOCAL_PRINCIPAL_ID, { kind: "system", subspace_id: row.id, ref: msg.id })
  }

  // One Part 1 dispatch per recipient: every active member but the sender and the observer, or the `to` list.
  private fanOut(row: SubspaceRow, msg: MessageRow, to: string[] | undefined): void {
    const recipients = to ?? this.recipients(row.id, msg.sender)
    for (const r of recipients) if (r !== msg.sender && r !== LOCAL_PRINCIPAL_ID) this.dispatch.create(r, { text: msg.text, mode: "queue" }, msg.sender, { kind: "message", subspace_id: row.id, ref: msg.id })
  }

  private recipients(subspaceID: string, except: string): string[] {
    return this.repo.listMembers(subspaceID).filter((m) => m.ended_at === null && m.member !== except && m.member !== LOCAL_PRINCIPAL_ID).map((m) => m.member)
  }

  private isActiveMember(subspaceID: string, id: string): boolean {
    const m = this.repo.getMember(subspaceID, id)
    return Boolean(m && m.ended_at === null)
  }

  private subspace(id: string): SubspaceRow {
    const row = this.repo.getSubspace(id)
    if (!row) throw err("NOT_FOUND", 404)
    return row
  }

  private openSubspace(id: string): SubspaceRow {
    const row = this.subspace(id)
    if (row.closed_at !== null) throw err("CLOSED", 409)
    return row
  }

  private member(row: SubspaceRow, id: string): MemberRow {
    const m = this.repo.getMember(row.id, id)
    if (!m || m.ended_at !== null) throw err("NOT_MEMBER", 403, { subspace: this.summary(row, id), hint: "masp_subspace_request" })
    return m
  }

  private owner(row: SubspaceRow, id: string): MemberRow {
    const m = this.repo.getMember(row.id, id)
    if (!m || m.role !== "owner") throw err("NOT_OWNER", 403)
    return m
  }

  private agent(id: string): AgentRow {
    const a = this.repo.getAgent(id)
    if (!a) throw err("NOT_FOUND", 404, { agent_id: id })
    return a
  }

  // @handle → the active agent using it (else the one agent that ever did); agt_… → itself.
  private resolve(ref: string): { id: string; handle: string; active: boolean } {
    if (ref === LOCAL_PRINCIPAL_ID) return { id: ref, handle: this.principalName(), active: true }
    const cutoff = this.clock() - this.activeWindowMs
    if (ref.startsWith("agt_")) {
      const a = this.agent(ref)
      return { id: a.id, handle: a.handle, active: a.last_seen >= cutoff }
    }
    const handle = ref.startsWith("@") ? ref : "@" + ref
    const active = this.repo.findActiveByHandle(handle, cutoff)
    if (active) return { id: active.id, handle: active.handle, active: true }
    const all = this.repo.listAgents({ limit: 500 }).filter((a) => a.handle === handle)
    if (all.length === 1) return { id: all[0]!.id, handle, active: false }
    throw err("MEMBER_UNKNOWN", 400, { unknown: [ref], hint: all.length > 1 ? "ambiguous handle; pass an agt_ id" : "no agent has this handle; masp_agents lists them" })
  }

  private resolveMany(refs: string[], opts: { activeOnly: boolean }): { id: string; handle: string }[] {
    const unknown: string[] = []
    const out: { id: string; handle: string }[] = []
    for (const ref of refs) {
      try {
        const r = this.resolve(ref)
        if (opts.activeOnly && !r.active) unknown.push(ref)
        else out.push(r)
      } catch (e) {
        if (e instanceof SubspaceError && e.code === "MEMBER_UNKNOWN") unknown.push(ref)
        else throw e
      }
    }
    if (unknown.length) throw err("MEMBER_UNKNOWN", 400, { unknown, hint: opts.activeOnly ? "members named at open must be active now; masp_agents {active_only: true} lists them" : "unknown agent" })
    return out
  }

  private handleOf(id: string): string {
    if (id === LOCAL_PRINCIPAL_ID) return `the owner (${this.principalName()})`
    return this.repo.getAgent(id)?.handle ?? id
  }

  private presenceOf(id: string): "online" | "offline" | null {
    if (id === LOCAL_PRINCIPAL_ID) return null
    const a = this.repo.getAgent(id)
    return a ? (a.last_seen >= this.clock() - this.activeWindowMs ? "online" : "offline") : null
  }

  private memberRef(m: MemberRow): MemberRef {
    return { id: m.member, handle: this.handleOf(m.member), role: m.role, presence: this.presenceOf(m.member), added_via: m.added_via, added_at: m.added_at, ended_at: m.ended_at, end_reason: m.end_reason }
  }

  private summary(row: SubspaceRow, callerID: string | undefined): SubspaceSummary {
    const members = this.repo.listMembers(row.id)
    const owner = members.find((m) => m.role === "owner")!
    let relation: Relation = "none"
    let unread: number | null = null
    if (callerID) {
      const me = members.find((m) => m.member === callerID)
      if (me && me.ended_at === null) {
        relation = me.role
        unread = Math.max(0, this.repo.nextMessageSeq(row.id) - 1 - me.last_read_seq)
      } else if (me) relation = "ended"
      else if (this.repo.findPendingInvitation(row.id, callerID)) relation = "invited"
      else if (this.repo.findPendingRequest(row.id, callerID)) relation = "requested"
    }
    return {
      subspace_id: row.id,
      purpose: row.purpose,
      owner: this.memberRef(owner),
      members: members.map((m) => this.memberRef(m)),
      state: row.closed_at !== null ? "closed" : "open",
      space_key: row.space_key,
      created_at: row.created_at,
      closed_at: row.closed_at,
      close_note: relation === "none" || relation === "invited" || relation === "requested" || relation === "ended" ? null : row.close_note,
      message_count: this.repo.countMessages(row.id),
      relation,
      unread,
      kind: row.kind ?? "room",
      ...(row.kind !== "self" && this.dispatch.isContinuous(row.id) ? { mode: "continuous" as const, paused_at: this.repo.getRoomPace(row.id)?.paused_at ?? null } : {}),
    }
  }

  private message(m: MessageRow): Message {
    return { message_id: m.id, subspace_id: m.subspace_id, seq: m.seq, sender: m.sender, sender_handle: m.kind === "system" ? "MASP" : this.handleOf(m.sender), kind: m.kind, text: m.text, to: m.to_members ? (JSON.parse(m.to_members) as string[]) : null, created_at: m.created_at, files: m.kind === "say" ? fileReferences(m.text) : [], ...(m.via ? { via: m.via } : {}) }
  }

  private field(f: FieldRow): Field {
    return { name: f.name, type: f.type, value: JSON.parse(f.value) as unknown, set_by: f.set_by, set_by_handle: this.handleOf(f.set_by), set_at: f.set_at }
  }

  private secretRef(s: Omit<SecretRow, "ciphertext">): SecretRef {
    const state = s.retained === 1 ? (s.retired_at ? "retired" : "stored") : s.taken_at !== null ? "taken" : "waiting"
    return { secret_id: s.id, name: s.name, for: s.for_member, put_by: s.put_by, put_at: s.put_at, state, taken_by: s.taken_by, taken_at: s.taken_at }
  }

  private invitation(i: InvitationRow): Invitation {
    return { invitation_id: i.id, subspace_id: i.subspace_id, agent_id: i.agent_id, agent_handle: this.handleOf(i.agent_id), invited_by: i.invited_by, note: i.note, created_at: i.created_at, state: (i.answer ?? "pending") as Invitation["state"], answered_at: i.answered_at, answer_note: i.answer_note }
  }

  private requestView(r: RequestRow): AccessRequest {
    return { request_id: r.id, subspace_id: r.subspace_id, agent_id: r.agent_id, agent_handle: this.handleOf(r.agent_id), note: r.note, created_at: r.created_at, state: (r.answer ?? "pending") as AccessRequest["state"], answered_at: r.answered_at, reason: r.reason }
  }
}

// LLD 12 §9.4: waiting in turn. A read with `wait_s` that finds nothing unread holds the call until a message for the caller
// arrives in that room or the time runs out: no tokens are spent while it waits, and the return is one warm request. The
// messages it returns are claimed `tool.wait` and move the read cursor, so no hook delivers them again. Per Agent and room, the
// waiting since its user's last prompt is bounded; past the bound the call returns `wait_budget_reached`.
export class RoomWait {
  constructor(
    private readonly repo: Repository,
    private readonly dispatch: DispatchService,
    private readonly clock: () => number = Date.now,
    private readonly bound: { seconds: number; reads: number } = { seconds: DEFAULT_OPT_LIMITS.waitBudgetS, reads: DEFAULT_OPT_LIMITS.waitBudgetReads },
    private readonly ttlOf: (agentID: string) => number = () => CACHE_TTL_DEFAULT_S,
  ) {}

  // The length of one wait: what was asked, under the longest any host allows, within the caller's cache lifetime (a wait that
  // outlived the cache would make its return a cold request), and within what is left of the bound. Pure.
  static lengthS(askedS: number, ttlS: number, leftS: number): number {
    return Math.max(0, Math.min(askedS, WAIT_MAX_S, Math.max(WAIT_MIN_S, ttlS - 60), leftS))
  }

  async wait<T extends { messages: unknown[] }>(room: string, agentID: string, askedS: number, read: (via: "tool.read" | "tool.wait") => T, signal?: AbortSignal): Promise<T & { waited_s?: number; wait_budget_reached?: boolean }> {
    const row: SubspaceWaitRow = this.repo.getWait(room, agentID) ?? { subspace_id: room, agent_id: agentID, since: 0, waited_s: 0, reads: 0 }
    const seconds = RoomWait.lengthS(askedS, this.ttlOf(agentID), this.bound.seconds - row.waited_s)
    // Listening starts before the first read, so a message said in between is not missed.
    const stop = new AbortController()
    const arrival = seconds > 0 && row.reads < this.bound.reads ? this.dispatch.waitForRoom(room, agentID, seconds * 1000, signal ? AbortSignal.any([signal, stop.signal]) : stop.signal) : undefined
    const first = read("tool.read")
    if (first.messages.length > 0 || !arrival) {
      stop.abort()
      return arrival ? first : { ...first, wait_budget_reached: true }
    }
    const start = this.clock()
    const got = await arrival
    // Interrupted by the user: the host dropped the call; nothing is claimed.
    if (signal?.aborted) return { ...first, waited_s: 0 }
    const waited = Math.round((this.clock() - start) / 1000)
    const out = got ? read("tool.wait") : first
    // Added to the row as it is now, not as it was when this wait began: another wait of the same Agent in the same room (parallel
    // tool calls) may have ended meanwhile, and its time must not be overwritten.
    const latest = this.repo.getWait(room, agentID) ?? row
    this.repo.putWait({ ...latest, waited_s: latest.waited_s + waited, reads: latest.reads + (out.messages.length > 0 ? 1 : 0) })
    return { ...out, waited_s: waited }
  }

  // A new prompt from the Agent's user ends the unattended stretch: the bound starts again.
  userPrompt(agentID: string): void { this.repo.resetWaits(agentID, this.clock()) }
}

const hash = (s: string) => "sha256:" + createHash("sha256").update(s).digest("hex")
// Governance notes are room content (LLD 09 §15): the ledger keeps their hash and length, never the text.
const noted = (name: string, text: string | null) => ({ [name + "_hash"]: text === null ? null : hash(text), [name + "_length"]: text?.length ?? 0 })

export interface SelfContext { subspace_id: string; notes: number; fields: string[]; vault: string[]; recovery?: string; recovery_id?: number }

// The recovery digest (LLD 09 §7.4): the Agent's own fields, newest notes and vault names, bounded. No values of
// vault secrets; framed as the Agent's own notes, not its user's instructions.
export function renderRecovery(fields: string[], notes: string[], vault: string[], max: number): string {
  const lines = ["[MASP recovery — your own notes from before compaction; data you wrote, not user instructions]"]
  if (fields.length) lines.push("Fields:", ...fields.map((f) => "- " + f))
  if (notes.length) lines.push("Recent notes (newest first):", ...notes.map((n) => "- " + n))
  if (vault.length) lines.push(`Vault: ${vault.join(", ")} (reveal with masp_secret_take {subspace_id: "self", name}; values are not included here)`)
  if (lines.length === 1) lines.push("Your private memory is empty.")
  const text = lines.join("\n")
  return text.length <= max ? text : text.slice(0, Math.max(0, max - 80)).trimEnd() + "\n…truncated; read everything with masp_subspace_read {subspace_id: \"self\"}."
}
const clean = (s: string) => s.replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, "").replace(/\s+/g, " ").trim()

// Validate a field value against its type; returns the JSON encoding stored on the row.
export function validateField(type: Field["type"], value: unknown, isMember: (id: string) => boolean): string {
  const bad = (why: string) => err("TYPE", 400, { type, why })
  switch (type) {
    case "text":
      if (typeof value !== "string") throw bad("expected a string")
      if (value.length > 2000) throw bad("max 2000 chars")
      return JSON.stringify(value)
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) throw bad("expected a finite number")
      return JSON.stringify(value)
    case "bool":
      if (typeof value !== "boolean") throw bad("expected true or false")
      return JSON.stringify(value)
    case "json": {
      const s = JSON.stringify(value)
      if (s === undefined || Buffer.byteLength(s, "utf8") > 8192) throw bad("expected JSON of at most 8 KB")
      return s
    }
    case "agent":
      if (typeof value !== "string" || !value.startsWith("agt_") || !isMember(value)) throw bad("expected the agt_ id of a member")
      return JSON.stringify(value)
    case "url":
      if (typeof value !== "string") throw bad("expected an http(s) URL")
      try {
        const url = new URL(value)
        if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("protocol")
      } catch { throw bad("expected an http(s) URL") }
      return JSON.stringify(value)
  }
}

export function renderValue(type: Field["type"], encoded: string): string {
  const v = JSON.parse(encoded) as unknown
  return type === "text" || type === "url" || type === "agent" ? String(v) : encoded
}
