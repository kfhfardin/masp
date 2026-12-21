import { BOARD, BOARD_ALL, BOARD_TEXT_MAX, BOARD_VIEW_LINES, LOCAL_PRINCIPAL_ID, PORT_PAGE_CHARS, SUBSPACE_MAX_MEMBERS, messageID, spaceOf, subspaceID, type BoardUpdate, type Message } from "@masp/shared"
import { RATE_LIMIT_PER_WINDOW, RATE_WINDOW_MS, SubspaceError } from "./subspace.js"
import type { AgentRow, BoardUpdateRow, MessageRow, Repository, SubspaceRow } from "../db/repository.js"
import type { DispatchService } from "./dispatch.js"
import type { Ledger } from "./ledger.js"

// LLD 16 §7.9: the general space. One board per space (the Agent's project, or its directory) and one for all. Every Agent
// of a space reads its board and the one for all; nobody is invited and nobody joins. An Agent's current work stands there
// as one line, the status of what Agents do for each other stands there (§7.7), and Agents talk there. A message with no
// `to` is pushed to no one.
export const isBoardName = (id: unknown): id is typeof BOARD | typeof BOARD_ALL => id === BOARD || id === BOARD_ALL
const UPDATE_GAP_MS = 10 * 60_000

export interface BoardView {
  subspace_id: string
  purpose: string
  kind: "board"
  lines: { agent: string; source: "auto" | "agent" | "port"; doing?: string | undefined; done?: string | undefined; needs?: string | undefined; touches?: string[] | undefined; at: number }[]
  status: { seq: number; text: string; at: number }[]
  messages: { seq: number; from: string; text: string; to?: string[]; via?: string }[]
  next_seq: number
  more: string | null
}

export class BoardService {
  private count: ((agentID: string, condition: "board_auto" | "board_post" | "board_read" | "board_say", tokens: number) => void) | undefined
  constructor(private readonly repo: Repository, private readonly ledger: Ledger, private readonly dispatch: DispatchService, private readonly clock: () => number = Date.now) {}
  useCounter(count: NonNullable<BoardService["count"]>): void { this.count = count }

  // The space is Box 2's (`spaceOf` the directory), the same on every host. Boards made before 2026-12-21 were keyed by
  // OpenCode's project id or the raw directory, so one folder had a board per host; an Agent still reads those by their id.
  private keyOf(agent: AgentRow, name: typeof BOARD | typeof BOARD_ALL): string { return name === BOARD_ALL ? "all" : spaceOf(agent.directory).key }
  private keysOf(agent: AgentRow): string[] { return [spaceOf(agent.directory).key, agent.directory, ...(agent.project_id ? [agent.project_id] : [])] }
  // The board of an Agent's space, or the one for all, made on first use.
  resolve(agentID: string, name: typeof BOARD | typeof BOARD_ALL): SubspaceRow {
    const agent = this.repo.getAgent(agentID)
    if (!agent) throw new Error("unknown agent")
    const key = this.keyOf(agent, name)
    const found = this.repo.findBoard(key)
    if (found) return found
    const now = this.clock()
    return this.repo.transaction(() => {
      const again = this.repo.findBoard(key)
      if (again) return again
      const row: SubspaceRow = { id: subspaceID(), purpose: name === BOARD_ALL ? "Work board for all spaces" : `Work board of ${agent.directory}`, created_by: agentID, space_key: key, created_at: now, closed_at: null, close_note: null, idempotency_key: null, kind: "board", self_agent_id: null }
      this.repo.insertSubspace(row)
      this.ledger.append({ type: "board.created", actor: "system", subject_kind: "subspace", subject_id: row.id, now, payload: { all: name === BOARD_ALL } })
      return row
    })
  }
  isBoard(id: string): boolean { return this.repo.getSubspace(id)?.kind === "board" }
  // A board's own id, as work orders, notices and receipts carry it, stands for "board:all" or the Agent's own "board".
  // Undefined when it is another space's board, which this Agent does not read.
  nameFor(agentID: string, id: string): { name: typeof BOARD | typeof BOARD_ALL; board: SubspaceRow } | undefined {
    const row = this.repo.getSubspace(id)
    if (!row || row.kind !== "board" || !this.reads(agentID, row)) return undefined
    return { name: row.space_key === "all" ? BOARD_ALL : BOARD, board: row }
  }
  // Whether this Agent reads this board: its own space's, or the one for all.
  reads(agentID: string, board: SubspaceRow): boolean {
    const agent = this.repo.getAgent(agentID)
    return agent !== undefined && board.kind === "board" && (board.space_key === "all" || this.keysOf(agent).includes(board.space_key))
  }

  // One line per Agent and source, replaced in place. A faster update than one per ten minutes still replaces the line;
  // only the count of posts is bounded.
  update(agentID: string, update: BoardUpdate, source: BoardUpdateRow["source"], name: typeof BOARD | typeof BOARD_ALL = BOARD): void {
    const board = this.resolve(agentID, name)
    const now = this.clock()
    const cut = (s: string | undefined) => s?.replace(/\s+/g, " ").trim().slice(0, BOARD_TEXT_MAX) || undefined
    const body = { doing: cut(update.doing), done: cut(update.done), needs: cut(update.needs), touches: update.touches?.slice(0, 20) }
    if (!body.doing && !body.done && !body.needs && !body.touches?.length) return
    const before = this.repo.listBoardUpdates(board.id).find(u => u.agent_id === agentID && u.source === source)
    this.repo.upsertBoardUpdate({ subspace_id: board.id, agent_id: agentID, source, body: JSON.stringify(body), updated_at: now })
    if (!before || now - before.updated_at >= UPDATE_GAP_MS) this.count?.(agentID, source === "auto" ? "board_auto" : "board_post", 0)
  }

  // Talk on the board. With `to` it is an explicit ask and reaches those Agents like a room message; with none it is read
  // by whoever reads the board, and is also the sender's own line.
  say(agentID: string, name: typeof BOARD | typeof BOARD_ALL, text: string, to: string[] | undefined, via: string | null, idempotencyKey?: string, wake = false, board = this.resolve(agentID, name)): Message {
    const now = this.clock()
    // The bounds of a room message: the rate per sender, at most a room's members named, and only Agents who read this board.
    if (this.repo.countRecentMessages(board.id, agentID, now - RATE_WINDOW_MS) >= RATE_LIMIT_PER_WINDOW) throw new SubspaceError("RATE", 429, { per: RATE_LIMIT_PER_WINDOW, window_min: RATE_WINDOW_MS / 60_000 })
    if (to && to.length > SUBSPACE_MAX_MEMBERS) throw new SubspaceError("VALIDATION", 400, { hint: `At most ${SUBSPACE_MAX_MEMBERS} agents in to.` })
    for (const r of to ?? []) if (r !== LOCAL_PRINCIPAL_ID && !this.reads(r, board)) throw new SubspaceError("NOT_MEMBER", 400, { member: r, hint: `That agent does not read this board.${name === BOARD ? ' Every agent reads "board:all".' : ""}` })
    if (idempotencyKey) {
      const existing = this.repo.findMessageByIdempotency(agentID, idempotencyKey)
      if (existing) return this.message(existing)
    }
    const msg = this.repo.transaction(() => {
      const row: MessageRow = { id: messageID(), subspace_id: board.id, seq: this.repo.nextMessageSeq(board.id), sender: agentID, kind: "say", text, to_members: to?.length ? JSON.stringify(to) : null, idempotency_key: idempotencyKey ?? null, created_at: now, via, status_item: null, wake: wake && to?.length && via !== "port" ? 1 : null }
      this.repo.insertMessage(row)
      this.ledger.append({ type: "board.message", actor: agentID, subject_kind: "subspace", subject_id: board.id, now, payload: { message_id: row.id, seq: row.seq, to: to ?? null, length: text.length, ...(via ? { via } : {}) } })
      for (const r of to ?? []) if (r !== agentID && r !== LOCAL_PRINCIPAL_ID) this.dispatch.create(r, { text, mode: "queue" }, agentID, { kind: "message", subspace_id: board.id, ref: row.id })
      return row
    })
    if (!to?.length) this.update(agentID, { doing: text }, via === "port" ? "port" : "agent", name)
    this.count?.(agentID, "board_say", Math.ceil(text.length / 4))
    return this.message(msg)
  }

  // The view: one line per Agent, newest first, the current status of each item, and the talk since `since`. At most
  // BOARD_VIEW_LINES lines and one page of characters; the rest by cursor (`since_seq`).
  view(agentID: string, name: typeof BOARD | typeof BOARD_ALL, sinceSeq?: number, board = this.resolve(agentID, name)): BoardView {
    const handle = (id: string) => this.repo.getAgent(id)?.handle ?? id
    const newest = new Map<string, BoardUpdateRow>()
    for (const u of this.repo.listBoardUpdates(board.id)) if (!newest.has(u.agent_id)) newest.set(u.agent_id, u)
    const lines = [...newest.values()].slice(0, BOARD_VIEW_LINES).map(u => ({ agent: handle(u.agent_id), source: u.source, ...(JSON.parse(u.body) as BoardUpdate), at: u.updated_at }))
    const latest = this.repo.latestStatusSeqs(board.id)
    const all = this.repo.listMessages(board.id, Math.max(0, this.repo.nextMessageSeq(board.id) - 5000), 5000)
    const status = all.filter(m => m.status_item && latest.has(m.seq)).slice(-BOARD_VIEW_LINES).map(m => ({ seq: m.seq, text: m.text, at: m.created_at }))
    const from = sinceSeq ?? Math.max(0, (all.at(-1)?.seq ?? 0) - 200)
    let size = JSON.stringify(lines).length + JSON.stringify(status).length
    const messages: BoardView["messages"] = []
    let cut: number | null = null
    for (const m of all.filter(m => m.kind === "say" && m.seq > from).slice(-BOARD_VIEW_LINES)) {
      const line = { seq: m.seq, from: handle(m.sender), text: m.text, ...(m.to_members ? { to: (JSON.parse(m.to_members) as string[]).map(handle) } : {}), ...(m.via ? { via: m.via } : {}) }
      size += JSON.stringify(line).length
      if (size > PORT_PAGE_CHARS && messages.length > 0) { cut = m.seq - 1; break }
      messages.push(line)
    }
    this.count?.(agentID, "board_read", Math.ceil(size / 4))
    return { subspace_id: board.id, purpose: board.purpose, kind: "board", lines, status, messages, next_seq: this.repo.nextMessageSeq(board.id), more: cut === null ? null : `more talk follows: masp_subspace_read {subspace_id: "${name}", since_seq: ${cut}}` }
  }

  private message(m: MessageRow): Message {
    return { message_id: m.id, subspace_id: m.subspace_id, seq: m.seq, sender: m.sender, sender_handle: this.repo.getAgent(m.sender)?.handle ?? m.sender, kind: m.kind, text: m.text, to: m.to_members ? JSON.parse(m.to_members) as string[] : null, created_at: m.created_at, files: [] }
  }
}
