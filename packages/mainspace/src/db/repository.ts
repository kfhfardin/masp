import type { AgentKind, DispatchMode, DispatchState, Origin, Platform, Presence } from "@masp/shared"

export interface AgentRow {
  id: string
  principal_id: string
  parent_agent_id: string | null
  kind: AgentKind
  platform: Platform
  host_session_id: string
  host_parent_session_id: string | null
  handle: string
  title: string | null
  directory: string
  project_id: string | null
  model_provider: string | null
  model_id: string | null
  host_version: string
  agent_key_hash: string
  origin: Origin
  presence: Presence
  created_at: number
  host_created_at: number
  host_updated_at: number
  last_seen: number
  first_online_at: number | null
  // Box 2 (schema v2)
  summary: string | null
  described_at: number | null
  working_on: string | null
  working_on_at: number | null
}

export interface NewEvent {
  id: string
  type: string
  actor: string
  subject_kind: string
  subject_id: string
  payload: Record<string, unknown>
  payload_hash: string
  created_at: number
}

export interface EventRow extends NewEvent {
  seq: number
}

export interface AgentCounts {
  total: number
  online: number
  threads: number
  subagents: number
  backfill: number
  by_platform: Partial<Record<Platform, { total: number; online: number }>>
}

export interface ListAgentsOptions {
  limit: number
  cursor?: string | undefined
  directory?: string | undefined
  platform?: Platform | undefined
  kind?: AgentKind | undefined
  origin?: Origin | undefined
  // Presence is derived: online means last_seen >= presence_cutoff. The service supplies the cutoff.
  presence?: Presence | undefined
  presence_cutoff?: number | undefined
  parent_agent_id?: string | undefined
}

export interface ListEventsOptions {
  since: number
  limit: number
  type?: string | undefined
  subject_id?: string | undefined
}

export class UniqueViolation extends Error {
  override readonly name = "UniqueViolation"
}

// Keyset cursor over (last_seen DESC, id DESC): most recently active first. Opaque to clients.
export function encodeCursor(row: Pick<AgentRow, "last_seen" | "id">): string {
  return Buffer.from(`${row.last_seen}:${row.id}`, "utf8").toString("base64url")
}

export function decodeCursor(cursor: string): [number, string] {
  const text = Buffer.from(cursor, "base64url").toString("utf8")
  const i = text.indexOf(":")
  const lastSeen = Number(text.slice(0, i))
  const id = text.slice(i + 1)
  if (i < 0 || !Number.isFinite(lastSeen) || !id) throw new InvalidCursor()
  return [lastSeen, id]
}

export class InvalidCursor extends Error {
  override readonly name = "InvalidCursor"
}

export interface PrincipalRow {
  id: string
  display_name: string
  created_at: number
}

export interface Repository {
  transaction<T>(fn: () => T): T
  ensurePrincipal(id: string, displayName: string, now: number): void
  getPrincipal(id: string): PrincipalRow | undefined
  countAgents(principalID: string, presenceCutoff: number): AgentCounts
  findAgentByHostSession(platform: Platform, hostSessionID: string): AgentRow | undefined
  insertAgent(row: AgentRow): void
  linkWaitingChildren(platform: Platform, hostSessionID: string, parentAgentID: string): AgentRow[]
  // Records activity: last_seen and host_updated_at move forward (never back), first_online_at is set if null,
  // title and working_on mirror the host's when given (working_on_at = at when it changes).
  touchAgent(id: string, at: number, title?: string, workingOn?: string): void
  // Box 2: the agent's own handle and summary (the third allowed UPDATE).
  describeAgent(id: string, patch: { handle?: string; summary?: string | null }, at: number): void
  findActiveByHandle(handle: string, presenceCutoff: number): AgentRow | undefined
  getAgent(id: string): AgentRow | undefined
  listAgents(opts: ListAgentsOptions): AgentRow[]
  appendEvent(e: NewEvent): EventRow
  listEvents(opts: ListEventsOptions): EventRow[]
  // Box 6 Part 1: dispatches. The two UPDATEs are conditional on the timestamp being NULL (once only).
  insertDispatch(row: DispatchRow): void
  nextDispatchSeq(): number
  getDispatch(id: string): DispatchRow | undefined
  findDispatchByIdempotency(sender: string, key: string): DispatchRow | undefined
  listDispatches(opts: ListDispatchesOptions): DispatchRow[]
  markDelivered(id: string, at: number, via: string): boolean
  acknowledgeDispatch(id: string, at: number, note: string | null): boolean
  health(): boolean
  close(): void
}

export interface DispatchRow {
  id: string
  agent_id: string
  sender: string
  text: string
  mode: DispatchMode
  idempotency_key: string | null
  created_seq: number
  created_at: number
  delivered_at: number | null
  delivered_via: string | null
  acknowledged_at: number | null
  ack_note: string | null
}

export interface ListDispatchesOptions {
  limit: number
  agent_id?: string | undefined
  platform?: Platform | undefined
  state?: DispatchState | undefined
  since?: number | undefined        // created_seq > since
  before_seq?: number | undefined   // created_seq < before (keyset, newest first)
  order?: "asc" | "desc" | undefined
}
