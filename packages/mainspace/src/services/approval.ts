import { randomInt, randomUUID } from "node:crypto"
import { z } from "zod"
import { FIELD_NAME_PATTERN, SECRET_VALUE_MAX, LOCAL_PRINCIPAL_ID, SUBSPACE_TOOLS, type SubspaceToolName, type ApprovalRequired, type ApprovalView, type OpenSubspaceRequest, type SayRequest, type FieldSetRequest, type SecretPutRequest } from "@masp/shared"
import type { ApprovalRow, ConsentBasis, Repository, SubspaceRow } from "../db/repository.js"
import { SubspaceError, type RoomWait, type SubspaceService } from "./subspace.js"
import type { SecretKey } from "./secret.js"
import type { Ledger } from "./ledger.js"
import type { DispatchService } from "./dispatch.js"
import type { GlobalSecretService } from "./globalSecrets.js"
import type { PortService } from "./port.js"
import { isBoardName, type BoardService } from "./board.js"
import { AuthError, type AuthService, type Identity } from "./auth.js"
import { DEFAULT_ACTIVE_WINDOW_MS } from "./registry.js"

type Agent = Extract<Identity, { kind: "agent" }>
// LLD 14 §3, §4.8, §4.9: room actions that run at once, in one transaction with their ledger events. Since 2026-11-25 no tool
// reaches prepare() and the user's native form; prepare/decide remain only to finish an approval created before that.
const DIRECT = new Set<SubspaceToolName>(["masp_subspace_invite", "masp_subspace_approve", "masp_subspace_deny", "masp_subspace_leave", "masp_subspace_remove", "masp_subspace_close"])
const OWNER_ONLY = new Set<SubspaceToolName>(["masp_subspace_invite", "masp_subspace_approve", "masp_subspace_deny", "masp_subspace_remove", "masp_subspace_close"])
type Payload = Record<string, unknown>
// LLD 15 §9: the global secrets' inputs; `for` and `keep` mean nothing there and are ignored.
const GlobalPut = z.object({ name: z.string().regex(FIELD_NAME_PATTERN), value: z.string().min(1).max(SECRET_VALUE_MAX) })
const GlobalTake = z.object({ name: z.string().regex(FIELD_NAME_PATTERN) })
// LLD 14 §4.6 (owner Q16): the actions a typed confirmation may decide, and its code alphabet (no 0/O, 1/I/L).
const TYPED_ACTIONS = new Set<string>(["masp_secret_put", "masp_secret_take"])
const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"
export type TypedDecisionSource = "typed.claude-code" | "typed.codex" | "typed.opencode"
const canonical = (value: unknown): string => JSON.stringify(value, (_key, v: unknown) => v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v)

export class ApprovalService {
  constructor(private readonly repo: Repository, private readonly rooms: SubspaceService, private readonly ledger: Ledger,
    private readonly cipher: SecretKey, private readonly auth: AuthService, private readonly dispatch: DispatchService, private readonly now = Date.now, private readonly activeWindowMs = DEFAULT_ACTIVE_WINDOW_MS) {
    rooms.requireConsent((room, agent) => this.hasConsent(room, agent))
  }

  hasConsent(room: string, agent: string): boolean {
    const member = this.repo.getMember(room, agent)
    return Boolean(member && this.repo.hasConsent(room, agent, member.generation ?? 1))
  }

  private identity(id: string): Agent {
    const a = this.repo.getAgent(id)
    if (!a) throw new AuthError("FORBIDDEN", 403)
    return { kind: "agent", agentID: id, sessionID: a.host_session_id, principalID: a.principal_id }
  }

  private normalize(name: SubspaceToolName, input: Payload, actor: Agent): Payload {
    const parsed = SUBSPACE_TOOLS[name].input.parse({ ...input, agent_id: actor.agentID }) as Payload
    const resolve = (ref: unknown): string => {
      if (typeof ref !== "string") throw new SubspaceError("VALIDATION", 400)
      if (ref.startsWith("agt_") && this.repo.getAgent(ref)) return ref
      const handle = ref.startsWith("@") ? ref : "@" + ref
      const live = this.repo.findActiveByHandle(handle, this.now() - this.activeWindowMs)
      const candidates = live ? [live] : this.repo.listAgents({ limit: 10000 }).filter(a => a.handle === handle)
      if (candidates.length !== 1) throw new SubspaceError("MEMBER_UNKNOWN", 400)
      return candidates[0]!.id
    }
    for (const key of ["members", "to"]) if (Array.isArray(parsed[key])) parsed[key] = [...new Set((parsed[key] as unknown[]).map(resolve))]
    for (const key of ["agent", "member", "for"]) if (parsed[key] !== undefined && parsed[key] !== "*") parsed[key] = resolve(parsed[key])
    return parsed
  }

  private snapshot(actor: Agent, payload: Payload): string {
    const room = typeof payload.subspace_id === "string" ? this.repo.getSubspace(payload.subspace_id) : undefined
    const roomMembers = room ? this.repo.listMembers(room.id) : []
    // A prompt names agents by @handle, which any agent may change. Every agent the action touches is bound with its
    // current handle, so a rename while the user is deciding makes the proposal stale instead of acting on someone else.
    const named = new Set<string>([actor.agentID, ...roomMembers.map(m => m.member)])
    for (const key of ["members", "to"]) if (Array.isArray(payload[key])) for (const id of payload[key] as unknown[]) if (typeof id === "string") named.add(id)
    for (const key of ["agent", "member", "for"]) if (typeof payload[key] === "string" && payload[key] !== "*") named.add(payload[key] as string)
    return this.auth.digest(canonical({ actor: this.identity(actor.agentID), room,
      handles: [...named].sort().map(id => [id, this.repo.getAgent(id)?.handle ?? null]),
      members: room ? this.repo.listMembers(room.id).map(m => ({ member: m.member, role: m.role, generation: m.generation, ended_at: m.ended_at })) : [],
      invitations: room ? this.repo.listInvitations(room.id).map(i => [i.id, i.answer]) : [],
      requests: room ? this.repo.listRequests(room.id).map(r => [r.id, r.answer]) : [],
      secret: room && typeof payload.name === "string" ? this.repo.listSecrets(room.id).filter(s => s.name === payload.name).map(s => [s.id, s.for_member, s.taken_at, s.retired_at ?? null]) : [],
    }))
  }

  // LLD 12 §9.4: waiting in turn, when the server provides it.
  private roomWait: RoomWait | undefined
  waitWith(wait: RoomWait): void { this.roomWait = wait }

  // LLD 16: the Port and the board, when this MainSpace has them.
  private port: PortService | undefined
  private board: BoardService | undefined
  usePort(port: PortService, board: BoardService): void { this.port = port; this.board = board }
  // §7.11: every act a Port makes for its thread is on record as the Port's.
  private mark(actor: Agent, name: string, room: string | undefined): void {
    if (actor.via === "port") this.ledger.append({ type: "port.act", actor: actor.agentID, subject_kind: "agent", subject_id: actor.agentID, now: this.now(), payload: { tool: name, ...(room ? { subspace_id: room } : {}), via: "port" } })
  }
  private boardCommand(actor: Agent, name: SubspaceToolName, input: Payload, named?: SubspaceRow): unknown {
    const board = this.board
    if (!board || !isBoardName(input.subspace_id)) throw new SubspaceError("NOT_ENABLED", 404, { hint: "The work board is not turned on in this MainSpace." })
    if (name !== "masp_subspace_read" && name !== "masp_subspace_say") throw new SubspaceError("VALIDATION", 400, { hint: "A board is read and written; it has no members, fields or secrets." })
    const which = input.subspace_id
    const row = named ?? board.resolve(actor.agentID, which)
    const id = row.id
    const payload = this.normalize(name, { ...input, subspace_id: id }, actor)
    this.mark(actor, name, id)
    if (name === "masp_subspace_read") {
      const view = board.view(actor.agentID, which, payload.since_seq as number | undefined, row)
      return {
        subspace_id: view.subspace_id, purpose: view.purpose, state: "open", relation: "member", message_count: view.messages.length,
        messages: [...view.status.map((s) => ({ seq: s.seq, from: "MASP", kind: "system" as const, text: s.text })), ...view.messages.map((m) => ({ seq: m.seq, from: m.from, kind: "say" as const, text: m.text, ...(m.to ? { to: m.to } : {}), ...(m.via ? { via: m.via } : {}) }))].sort((a, b) => a.seq - b.seq),
        next_seq: view.next_seq, board: view.lines, more: view.more ?? "One line per agent, the status of open items, and the talk. `since_seq` returns what came after.",
        ...(this.port?.asksOf(actor.agentID, id).length ? { asks: this.port.asksOf(actor.agentID, id) } : {}),
      }
    }
    const to = Array.isArray(payload.to) ? payload.to as string[] : undefined
    const m = board.say(actor.agentID, which, payload.text as string, to, actor.via ?? null, payload.idempotency_key as string | undefined, payload.wake === true, row)
    const receipt = { message_id: m.message_id, subspace_id: m.subspace_id, seq: m.seq, kind: m.kind, created_at: m.created_at }
    // A thread's own word on the board closes its items there, as in a room.
    this.port?.threadSaid(actor.agentID, id, m.message_id, actor.via ?? null)
    if (!to?.length) return receipt
    const base = this.dispatch.deliveryFor(id, m.message_id, to, this.activeWindowMs)
    return { ...receipt, delivery: to.map((r, i) => this.port?.receipt(m.message_id, r) ?? base[i]).filter(Boolean) }
  }

  // LLD 15 §9: the global secrets, when this MainSpace has them.
  private globals: GlobalSecretService | undefined
  useGlobalSecrets(globals: GlobalSecretService): void { this.globals = globals }

  // A tool call may return a Promise (a waited read); callers await what they get. `signal` is the host's call: an interrupted
  // call ends the wait and claims nothing.
  command(actor: Agent, name: SubspaceToolName, input: Payload, signal?: AbortSignal): unknown {
    // LLD 09: "self" is the caller's own self-space. Another Agent's self-space does not exist for this caller.
    // LLD 15 §9: "all" is the global secrets every Agent can take; nothing else may take that name. They run at once.
    if (input.subspace_id === "all") {
      if (name !== "masp_secret_put" && name !== "masp_secret_take") throw new SubspaceError("NOT_FOUND", 404)
      this.mark(actor, name, undefined)
      if (!this.globals) throw new SubspaceError("NOT_ENABLED", 404, { hint: "Global secrets are not turned on in this MainSpace." })
      const agent = this.repo.getAgent(actor.agentID)
      if (!agent) throw new SubspaceError("NOT_FOUND", 404)
      if (name === "masp_secret_put") {
        const put = GlobalPut.safeParse(input)
        if (!put.success) throw new SubspaceError("VALIDATION", 400, { issues: put.error.issues })
        return this.globals.put(agent, put.data.name, put.data.value)
      }
      const take = GlobalTake.safeParse(input)
      if (!take.success) throw new SubspaceError("VALIDATION", 400, { issues: take.error.issues })
      return this.globals.take(agent, take.data.name)
    }
    // LLD 16 §7.9: "board" and "board:all" are the general space of the caller's space and the one for all. A board's own
    // id (what a work order or a receipt names) is the same board; a board has no members, so the room path cannot take it.
    if (typeof input.subspace_id === "string" && !isBoardName(input.subspace_id) && this.board?.isBoard(input.subspace_id)) {
      const found = this.board.nameFor(actor.agentID, input.subspace_id)
      if (!found) throw new SubspaceError("NOT_MEMBER", 403, { hint: 'That is the work board of another space. An agent reads its own space\'s board ("board") and the one for all ("board:all").' })
      return this.boardCommand(actor, name, { ...input, subspace_id: found.name }, found.board)
    }
    if (isBoardName(input.subspace_id)) return this.boardCommand(actor, name, input)
    if (input.subspace_id === "self") input = { ...input, subspace_id: this.rooms.resolveSelf(actor.agentID).id }
    const payload = this.normalize(name, input, actor)
    const room = payload.subspace_id as string | undefined
    const self = room ? this.rooms.isSelf(room) : undefined
    this.mark(actor, name, room)
    if (self) {
      if (self.self_agent_id !== actor.agentID) throw new SubspaceError("NOT_FOUND", 404)
      if (!["masp_subspace_read", "masp_subspace_say", "masp_field_set", "masp_secret_put", "masp_secret_take"].includes(name)) throw new SubspaceError("SELF_SPACE_PRIVATE", 403)
      // Storing in and revealing from one's own vault discloses nothing to anyone else (D3, LLD 14 §4.9).
      if (name === "masp_secret_put") return this.rooms.secretPut(room!, { ...payload, agent_id: actor.agentID } as SecretPutRequest)
      if (name === "masp_secret_take") return this.repo.transaction(() => this.execute(actor, name, { ...payload, keep: false }, "direct"))
    }
    if (name === "masp_subspaces") return this.rooms.listPage(actor.agentID, payload.scope as "mine" | "all", payload.state as "open" | "closed" | "all", payload.limit as number, payload.cursor as string | undefined)
    if (name === "masp_subspace_read") {
      const member = room && this.repo.getMember(room, actor.agentID)
      if (member && member.ended_at === null && !this.hasConsent(room!, actor.agentID)) this.join(actor, room!)
      const port = actor.via === "port"
      const read = (via: "tool.read" | "tool.wait") => {
        const view = this.rooms.readForAgent(room!, actor.agentID, payload.since_seq as number | undefined, payload.limit as number, payload.details === true, via, port)
        // LLD 16 §7.7: every room read says where the caller's own requests stand.
        const asks = self || !this.port ? [] : this.port.asksOf(actor.agentID, room!)
        return asks.length && !("fields" in view) ? { ...view, asks } : view
      }
      // A Port does not wait in a room: that is the thread's own turn, and its own bound.
      if (typeof payload.wait_s === "number" && !port && this.roomWait && !self && member && member.ended_at === null) return this.roomWait.wait(room!, actor.agentID, payload.wait_s, read, signal)
      return read("tool.read")
    }
    if (name === "masp_subspace_open") return this.repo.transaction(() => this.execute(actor, name, payload, "creator"))
    if (name === "masp_subspace_decline" || name === "masp_subspace_request") return this.repo.transaction(() => this.execute(actor, name, payload, "direct"))
    // LLD 14 §4.8 (owner, 2026-11-23): joining needs no confirmation, so an invited Agent's work is never stopped for it.
    if (name === "masp_subspace_accept") return this.join(actor, room!, payload.note as string | undefined)
    if (room) {
      const member = this.repo.getMember(room, actor.agentID)
      if (!member || member.ended_at !== null) throw new SubspaceError("NOT_MEMBER", 403)
      if (!this.hasConsent(room, actor.agentID)) this.join(actor, room)
      // LLD 14 §4.9 (owner, 2026-11-25): a room is members-only and sealed, so handing over or taking a secret runs at once;
      // the Agent that asks is enough and no user is asked.
      if (name === "masp_secret_put" || name === "masp_secret_take") return this.repo.transaction(() => this.execute(actor, name, payload, "direct"))
    }
    // Participation consent authorizes ordinary conversation in this room; no per-message approval records are created.
    if (name === "masp_subspace_say") {
      const m = this.rooms.say(room!, payload as unknown as SayRequest, actor.via ?? null)
      // LLD 16 §7.5: the thread's own reply in a room closes its items there.
      if (!self) this.port?.threadSaid(actor.agentID, room!, m.message_id, actor.via ?? null)
      const receipt = { message_id: m.message_id, subspace_id: m.subspace_id, seq: m.seq, kind: m.kind, created_at: m.created_at }
      if (self) return receipt
      // LLD 12 §9.5: where the message is now for each member it was sent to.
      const to = Array.isArray(payload.to) ? payload.to as string[] : undefined
      const recipients = this.repo.listMembers(room!).filter(x => x.ended_at === null && x.member !== actor.agentID && x.member !== LOCAL_PRINCIPAL_ID && (!to || to.includes(x.member)) && this.hasConsent(room!, x.member)).map(x => x.member)
      const base = this.dispatch.deliveryFor(room!, m.message_id, recipients, this.activeWindowMs)
      // LLD 16 §7.7: where a Port has the message, the receipt says so.
      return { ...receipt, delivery: this.port ? base.map((d, i) => this.port!.receipt(m.message_id, recipients[i]!) ?? d) : base }
    }
    if (name === "masp_field_set") {
      const field = this.rooms.fieldSet(room!, payload.name as string, payload as unknown as FieldSetRequest)
      // LLD 16 §7.4, §7.5: the thread asks its own Port by its self field `port`, and names the item it is on in `doing`.
      if (self && this.port && actor.via !== "port" && typeof payload.value === "string") {
        if (payload.name === "port") this.port.threadAsks(actor.agentID, payload.value)
        if (payload.name === "doing") this.port.setDoing(actor.agentID, payload.value)
      }
      return field
    }
    if (DIRECT.has(name)) {
      const space = this.repo.getSubspace(room!)
      if (space?.closed_at !== null && space?.closed_at !== undefined) throw new SubspaceError("CLOSED", 409)
      if (OWNER_ONLY.has(name) && space?.created_by !== actor.agentID) throw new SubspaceError("NOT_OWNER", 403)
      return this.repo.transaction(() => this.execute(actor, name, payload, "direct"))
    }
    return this.prepare(actor, name, payload)
  }

  // LLD 14 §4.8: joining an invited room, or recording consent for a membership that has none, at once with basis `standing`.
  private join(actor: Agent, room: string, note?: string): unknown {
    return this.repo.transaction(() => this.execute(actor, "masp_subspace_accept", { subspace_id: room, ...(note ? { note } : {}) }, "direct", "standing"))
  }

  // LLD 14 §4.6 (Q16): when the form cannot reach the human (refused before it appeared, cancelled, or answered by the host
  // itself), a short one-time code bound to this pending approval and its Agent. It lives as long as the proposal. The code
  // goes to the human only (a local notice, Claude Code's user-only line); the model is told only that it was shown.
  typedCode(actor: Agent, approvalID: string): { code: string; expires_at: number; prompt: string } | undefined {
    const row = this.repo.getApproval(approvalID)
    if (!row || row.agent_id !== actor.agentID || row.host_session_id !== actor.sessionID) throw new AuthError("FORBIDDEN", 403)
    if (row.state !== "pending" || row.expires_at <= this.now() || !TYPED_ACTIONS.has(row.action)) return undefined
    const prompt = this.preview(actor, approvalID).prompt.split("\n")[0]!
    const open = this.repo.findTypedCodes({ approval_id: approvalID, open_at: this.now() })[0]
    if (open) return { code: open.code, expires_at: open.expires_at, prompt }
    const taken = new Set(this.repo.findTypedCodes({ agent_id: actor.agentID, open_at: this.now() }).map(c => c.code))
    let code = ""
    do code = Array.from({ length: 4 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join(""); while (taken.has(code))
    this.repo.transaction(() => {
      this.repo.insertTypedCode({ id: "tcd_" + randomUUID(), code, approval_id: approvalID, agent_id: actor.agentID, created_at: this.now(), expires_at: row.expires_at, used_at: null, notified_at: null })
      this.event("approval.code_issued", actor.agentID, row)
    })
    return { code, expires_at: row.expires_at, prompt }
  }

  // The human typed `masp allow <code>` or `masp deny <code>` in this Agent's own thread; the host's prompt hook relays it.
  // A wrong, used or expired code decides nothing. Consent recorded this way has basis `typed`.
  redeemTyped(actor: Agent, code: string, decision: "allow" | "deny", source: TypedDecisionSource): ApprovalView | { status: "unknown_code" } {
    const wanted = code.trim().toUpperCase()
    const row = this.repo.findTypedCodes({ agent_id: actor.agentID, open_at: this.now() }).find(c => c.code === wanted)
    if (!row || !this.repo.useTypedCode(row.id, this.now())) return { status: "unknown_code" }
    return this.decide(actor, row.approval_id, decision === "allow" ? "approve_once" : "deny", source)
  }

  // The local notice's view (adapter credential of that platform): codes not yet shown, with what each decides. Marks them shown.
  codesToShow(platform: string): { agent_id: string; agent_handle: string; code: string; prompt: string; expires_at: number }[] {
    const out: { agent_id: string; agent_handle: string; code: string; prompt: string; expires_at: number }[] = []
    for (const c of this.repo.findTypedCodes({ open_at: this.now(), unnotified: true })) {
      const agent = this.repo.getAgent(c.agent_id)
      if (!agent || agent.platform !== platform) continue
      const actor = this.identity(c.agent_id)
      let prompt: string
      try { prompt = this.preview(actor, c.approval_id).prompt.split("\n")[0]! } catch { continue }
      if (this.repo.markTypedCodeNotified(c.id, this.now())) out.push({ agent_id: c.agent_id, agent_handle: agent.handle, code: c.code, prompt, expires_at: c.expires_at })
    }
    return out
  }

  prepare(actor: Agent, action: SubspaceToolName, input: Payload): ApprovalRequired | ApprovalView {
    const payload = this.normalize(action, input, actor)
    if (typeof payload.subspace_id === "string") {
      const space = this.repo.getSubspace(payload.subspace_id)
      if (!space) throw new SubspaceError("NOT_FOUND", 404)
      if (space.closed_at !== null) throw new SubspaceError("CLOSED", 409)
      if (["masp_subspace_invite", "masp_subspace_approve", "masp_subspace_deny", "masp_subspace_remove", "masp_subspace_close"].includes(action) && space.created_by !== actor.agentID) throw new SubspaceError("NOT_OWNER", 403)
      if (action === "masp_subspace_accept") {
        const member = this.repo.getMember(space.id, actor.agentID)
        if ((!member || member.ended_at !== null) && !this.repo.findPendingInvitation(space.id, actor.agentID)) throw new SubspaceError("NOT_PENDING", 409)
      }
    }
    const digest = this.auth.digest(canonical({ action, payload }))
    const key = typeof payload.idempotency_key === "string" ? payload.idempotency_key : randomUUID()
    const previous = this.repo.findApproval(actor.agentID, key) ?? this.repo.listApprovals(actor.principalID, actor.agentID).find(r => r.state === "pending" && r.expires_at > this.now() && r.payload_hash === digest)
    if (previous) {
      if (previous.payload_hash !== digest) throw new SubspaceError("IDEMPOTENCY_CONFLICT", 409)
      if (previous.state === "pending" && previous.expires_at > this.now()) {
        if (previous.snapshot !== this.snapshot(actor, payload)) {
          this.repo.transaction(() => {
            if (!this.repo.decideApproval(previous.id, "stale", this.now(), null)) return
            this.event("approval.invalidated", actor.agentID, previous)
            this.notify(previous, "stale")
          })
          return this.view(this.repo.getApproval(previous.id)!)
        }
        return this.required(previous)
      }
      return this.view(previous)
    }
    const row: ApprovalRow = {
      id: "apr_" + randomUUID(), principal_id: actor.principalID, agent_id: actor.agentID, host_session_id: actor.sessionID,
      action, subspace_id: typeof payload.subspace_id === "string" ? payload.subspace_id : null,
      idempotency_key: key, payload: Buffer.alloc(0), payload_hash: digest, snapshot: this.snapshot(actor, payload),
      created_at: this.now(), expires_at: this.now() + 600_000, state: "pending", decided_at: null, result: null, result_taken_at: null,
    }
    row.payload = this.cipher.encrypt(row.id, "payload", canonical(payload))
    this.repo.transaction(() => {
      this.repo.insertApproval(row)
      this.event("approval.requested", actor.agentID, row)
    })
    return this.required(row)
  }

  private required(row: ApprovalRow): ApprovalRequired {
    return { status: "approval_required", error: "USER_APPROVAL_REQUIRED", approval_id: row.id, action: row.action, expires_at: row.expires_at }
  }

  private view(row: ApprovalRow): ApprovalView {
    return { approval_id: row.id, agent_id: row.agent_id, handle: this.repo.getAgent(row.agent_id)?.handle ?? row.agent_id,
      action: row.action, subspace_id: row.subspace_id, created_at: row.created_at, expires_at: row.expires_at,
      status: row.state === "pending" && row.expires_at <= this.now() ? "expired" : row.state as ApprovalView["status"] }
  }

  preview(actor: Agent, id: string): ApprovalView & { prompt: string } {
    const row = this.repo.getApproval(id)
    if (!row || row.agent_id !== actor.agentID || row.host_session_id !== actor.sessionID) throw new AuthError("FORBIDDEN", 403)
    const payload = JSON.parse(this.cipher.decrypt(row.id, "payload", row.payload)) as Payload
    if (row.action === "masp_secret_put") { delete payload.value; payload.value_hidden = true }
    const room = row.subspace_id ? this.repo.getSubspace(row.subspace_id) : undefined
    const handle = (ref: unknown) => typeof ref === "string" ? this.repo.getAgent(ref)?.handle ?? (ref === "*" ? "any member" : ref === "prn_local" ? "MainSpace owner" : ref) : ""
    const title = JSON.stringify(room?.purpose ?? payload.purpose)
    const members = room ? this.repo.listMembers(room.id).filter(m => m.ended_at === null && m.member !== "prn_local").map(m => handle(m.member)) : (payload.members as string[]).map(handle)
    if (room?.kind === "self") {
      const prompt = [`Allow ${handle(actor.agentID)} to reveal ${JSON.stringify(payload.name)} from its private vault?`, "The value is hidden from this prompt and is returned only to this thread.", "Accept to allow this action. Decline to refuse."].join("\n\n")
      return { ...this.view(row), prompt, preview: { name: payload.name, vault: true } }
    }
    const actions: Record<string, string> = {
      masp_subspace_open: `create ${title} and invite ${members.length ? members.join(", ") : "no other agents"}`,
      masp_subspace_accept: `join ${title}`,
      masp_secret_put: `share the secret ${JSON.stringify(payload.name)} with ${handle(payload.for)}`,
      masp_secret_take: `receive the secret ${JSON.stringify(payload.name)}${payload.keep ? " and keep it in its private vault" : ""}`,
      masp_subspace_invite: `invite ${handle(payload.agent)} to ${title}`,
      masp_subspace_request: `request access to ${title}`,
      masp_subspace_approve: `offer ${handle(payload.agent)} access to ${title}`,
      masp_subspace_deny: `deny ${handle(payload.agent)} access to ${title}`,
      masp_subspace_decline: `decline the invitation to ${title}`,
      masp_subspace_leave: `leave ${title}`,
      masp_subspace_remove: `remove ${handle(payload.member)} from ${title}`,
      masp_subspace_close: `close ${title}`,
    }
    const lines = [`Allow ${handle(actor.agentID)} to ${actions[row.action]}?`]
    if (room && !["masp_subspace_accept", "masp_subspace_open"].includes(row.action)) lines.push(`Room: ${title}`)
    if (["masp_subspace_open", "masp_subspace_accept"].includes(row.action)) {
      if (members.length) lines.push(`With: ${members.join(", ")}.`)
      lines.push("Joining allows ongoing messages, shared fields and file references. Only member agents can read retained room content; the MainSpace owner sees the purpose and members only. Secrets need separate permission.")
    }
    if (payload.fields) lines.push(`Initial shared fields: ${JSON.stringify(payload.fields)}`)
    if (payload.note || payload.reason) lines.push(`Note: ${JSON.stringify(payload.note ?? payload.reason)}`)
    if (row.action.startsWith("masp_secret_")) lines.push("The secret value is hidden from this prompt.")
    lines.push("Accept to allow this action. Decline to refuse.")
    return { ...this.view(row), prompt: lines.join("\n\n"), preview: { ...payload, room_purpose: room?.purpose, members } }
  }

  status(actor: Agent, id: string): ApprovalView
  status(actor: Agent, id?: string): ApprovalView | undefined
  status(actor: Agent, id?: string): ApprovalView | undefined {
    if (id === undefined) {
      id = this.repo.listApprovals(actor.principalID, actor.agentID).find(r => r.state === "pending" && r.expires_at > this.now())?.id
      if (id === undefined) return undefined
    }
    const row = this.repo.getApproval(id)
    if (!row || row.agent_id !== actor.agentID || row.host_session_id !== actor.sessionID) throw new AuthError("FORBIDDEN", 403)
    const out = this.view(row)
    return this.repo.transaction(() => {
      if (row.state === "executed" && row.result) {
        if (row.action === "masp_secret_take") {
          if (!this.repo.takeApprovalResult(id, this.now())) throw new SubspaceError("TAKEN", 409)
          this.event("approval.result_taken", actor.agentID, row)
        }
        out.result = JSON.parse(this.cipher.decrypt(row.id, "result", row.result)) as unknown
      }
      const notice = this.repo.findDispatchByIdempotency(actor.agentID, "approval:" + row.id)
      if (notice?.delivered_at === null) this.dispatch.markDelivered(notice.id, actor.agentID, "tool.approval")
      return out
    })
  }

  decide(actor: Agent, id: string, decision: "approve_once" | "deny", source: "opencode.permission" | "claude-code.elicitation" | "codex.elicitation" | TypedDecisionSource): ApprovalView {
    return this.repo.transaction(() => {
      const row = this.repo.getApproval(id)
      if (!row || row.principal_id !== actor.principalID || row.agent_id !== actor.agentID || row.host_session_id !== actor.sessionID) throw new AuthError("FORBIDDEN", 403)
      if (row.state !== "pending") return this.view(row)
      const payload = JSON.parse(this.cipher.decrypt(id, "payload", row.payload)) as Payload
      const expired = row.expires_at <= this.now()
      const stale = expired || row.snapshot !== this.snapshot(actor, payload)
      if (stale || decision === "deny") {
        const state = expired ? "expired" : stale ? "stale" : "denied"
        if (this.repo.decideApproval(id, state, this.now(), null)) {
          this.event(stale ? "approval.invalidated" : "approval.decided", actor.principalID, row, { decision, source })
          this.notify(row, state)
        }
        return this.view(this.repo.getApproval(id)!)
      }
      if (!this.repo.decideApproval(id, "executed", this.now(), null)) return this.view(this.repo.getApproval(id)!)
      this.event("approval.decided", actor.principalID, row, { decision, source })
      const result = this.execute(actor, row.action as SubspaceToolName, payload, row.id, source.startsWith("typed.") ? "typed" : "native")
      this.repo.storeApprovalResult(id, this.cipher.encrypt(id, "result", JSON.stringify(result)))
      this.event("approval.executed", actor.agentID, row)
      this.notify(row, "executed")
      return this.view(this.repo.getApproval(id)!)
    })
  }

  private notify(row: ApprovalRow, state: Exclude<ApprovalView["status"], "pending">): void {
    const outcome = state === "executed"
      ? "Your user approved it and the action has already completed. If its result did not reach you, retrieve it with masp_approval_status using the approval_id below. Do not repeat the action. Continue the original task when appropriate."
      : state === "denied" ? "Your user declined it. Nothing was executed. Do not retry unless your user requests it."
      : "The request expired or its context changed. Nothing was executed; a new action needs fresh confirmation."
    this.dispatch.create(row.agent_id, {
      text: `Permission result: ${row.action} — ${state}.\n${outcome}\napproval_id: ${row.id}\nDo not ask your user to relay this answer. No reply to this system notice is needed.`,
      mode: "queue", idempotency_key: "approval:" + row.id,
    }, row.agent_id, { kind: "system", ref: row.id })
  }

  // basis: "native" (the user's form), "creator" (opened the room, LLD 14 §3), "requester" (asked to join, then approved).
  private consent(room: string, agentID: string, approvalID: string, basis: ConsentBasis = "native"): void {
    const member = this.repo.getMember(room, agentID)
    if (!member || member.ended_at !== null) throw new SubspaceError("NOT_MEMBER", 403)
    this.repo.insertConsent(room, agentID, member.generation ?? 1, approvalID, this.now(), basis)
  }

  private execute(actor: Agent, name: SubspaceToolName, p: Payload, approvalID: string, basis: "native" | "typed" | "standing" = "native"): unknown {
    const a = actor.agentID, id = p.subspace_id as string, note = p.note as string | undefined
    switch (name) {
      case "masp_subspace_open": {
        const req = p as unknown as OpenSubspaceRequest
        const opened = this.rooms.open({ ...req, agent_id: a }, true), room = opened.subspace
        if (!opened.created) return room                                      // a retried open: the same room, no second invitation
        this.consent(room.subspace_id, a, approvalID, approvalID === "creator" ? "creator" : "native")
        const targets = [...new Set(req.members)].filter(t => t !== a)
        for (const target of targets) this.rooms.invite(room.subspace_id, a, target)
        return room
      }
      case "masp_subspace_accept": {
        const space = this.repo.getSubspace(id)
        if (!space || space.closed_at !== null) throw new SubspaceError("CLOSED", 409)
        const member = this.repo.getMember(id, a)
        if (member && member.ended_at === null && this.hasConsent(id, a)) return this.rooms.list(a, "mine", "all").find(s => s.subspace_id === id)!
        if (!member || member.ended_at !== null) this.rooms.answerInvitation(id, a, "accept", note)
        this.consent(id, a, approvalID, basis)
        return this.rooms.list(a, "mine", "all").find(s => s.subspace_id === id)!
      }
      case "masp_secret_put": return this.rooms.secretPut(id, { ...p, agent_id: a } as SecretPutRequest)
      case "masp_secret_take": return this.rooms.secretTake(id, p.name as string, a, p.keep === true)
      case "masp_subspace_invite": return this.rooms.invite(id, a, p.agent as string, note)
      case "masp_subspace_request": return this.rooms.request(id, a, note!)
      case "masp_subspace_approve": {
        // LLD 14 §3 (Q8): the requester asked, so it joins on the owner's approval with no form of its own.
        const result = this.rooms.answerRequest(id, a, p.agent as string, "approve")
        this.consent(id, result.request.agent_id, result.request.request_id, "requester")
        return result.request
      }
      case "masp_subspace_deny": return this.rooms.answerRequest(id, a, p.agent as string, "deny", p.reason as string | undefined).request
      case "masp_subspace_decline": return this.rooms.answerInvitation(id, a, "decline", note).invitation
      case "masp_subspace_leave": return this.rooms.leave(id, a, note)
      case "masp_subspace_remove": return this.rooms.remove(id, a, p.member as string, p.reason as string)
      case "masp_subspace_close": return this.rooms.close(id, a, note)
      default: throw new SubspaceError("VALIDATION", 400)
    }
  }
  private event(type: string, actor: string, row: ApprovalRow, extra: Payload = {}): void {
    this.ledger.append({ type, actor, subject_kind: "approval", subject_id: row.id, now: this.now(), payload: { agent_id: row.agent_id, action: row.action, subspace_id: row.subspace_id, ...extra } })
  }
}
