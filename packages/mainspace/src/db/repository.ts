import type { AddedVia, AgentKind, DispatchKind, DispatchMode, DispatchState, FieldType, MemberRole, MessageKind, Origin, Platform, Presence } from "@masp/shared"
import type { LibraryRepository } from "./library.js"

// LLD 14 §4.6: a typed confirmation code, bound to one approval and its Agent. Issued and used once; never deleted.
export interface TypedCodeRow { id: string; code: string; approval_id: string; agent_id: string; created_at: number; expires_at: number; used_at: number | null; notified_at: number | null }

// How an Agent came to consent to a membership generation (LLD 07 §17, LLD 09 D1, LLD 14 §3).
export type ConsentBasis = "native" | "self" | "creator" | "requester" | "typed" | "standing"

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
  // Box 2 (schema v2). The schema-v2 working_on columns remain, cleared and never written (LLD 09 §16).
  summary: string | null
  described_at: number | null
  // Schema v13 (LLD 16): when the host last reported the session ended; cleared when a turn starts.
  session_ended_at?: number | null
  // Schema v7: the Agent's own title (masp_describe). It replaces the host's `title` wherever a title is shown.
  agent_title: string | null
  // LLD 15 §6.11 (schema v11): what the Agent was last told of, and the tool contract its adapter gave the session.
  tools_seen?: string | null
  tools_contract?: number | null
}

// LLD 11: one Agent's tokens for one model in one 10-minute bucket.
export interface UsageRow {
  agent_id: string
  bucket: number
  provider: string
  model: string
  requests: number
  input: number
  cache_write: number
  cache_read: number
  output: number
  reasoning: number
}

// LLD 11: how far the host's record of an Agent has been counted, and what the warnings need. `recent` and `warned` are JSON.
export interface UsageStateRow {
  agent_id: string
  cursor: number
  first_at: number | null
  last_at: number | null
  last_context: number
  peak_context: number
  recent: string
  warned: string
  // LLD 12 (schema v9): the newest stated cache lifetime, the model's window (stated or learned), the newest model, and the
  // optimization state (services/optimize.ts OptState, JSON). Optional for callers written before v9.
  cache_ttl_s?: number | null
  context_window?: number | null
  model?: string | null
  opt?: string
}

// LLD 12 §11.2: additive counters, one row per Agent, 10-minute bucket and condition.
export interface UsageConditionRow {
  agent_id: string
  bucket: number
  condition: string
  requests: number
  tokens: number
}

// LLD 12 §9.4: the unattended bound of waiting in turn, per Agent and room, since the Agent's last user prompt.
export interface SubspaceWaitRow {
  subspace_id: string
  agent_id: string
  since: number
  waited_s: number
  reads: number
}

export interface UsageWarningRow {
  id: string
  agent_id: string
  rule: string
  detail: string
  created_at: number
  notified_at: number | null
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

// LLD 09 §15: room content is sealed at rest. The repository seals on write and opens on read; `aad` binds a
// ciphertext to its row. A value without the sealed prefix is legacy plaintext and is returned unchanged.
export interface ContentCipher {
  seal(aad: string, text: string): string
  open(aad: string, stored: string): string
  isSealed(stored: string): boolean
}

export const PLAIN_CONTENT: ContentCipher = { seal: (_aad, text) => text, open: (_aad, stored) => stored, isSealed: () => false }

export interface PlaintextBatch {
  table: string
  sealed: number
}

export interface CompactionRow {
  id: number
  agent_id: string
  source: string
  observed_at: number
  recovery_delivered_at: number | null
}

export interface PrincipalRow {
  id: string
  display_name: string
  created_at: number
}

// LLD 15 §6.2 (schema v11): the connector catalog. Children are keyed by the connector's stable `key`.
export type ConnectorOrigin = "host_user" | "host_project" | "repository"
export type ConnectorOwnerBlock = "none" | "off" | "retired"

export interface ConnectorRow {
  key: string
  name: string
  identity: string
  origin: ConnectorOrigin
  category: string
  created_by_agent_id: string | null
  created_at: number
  retired_at: number | null
  retired_by: "owner" | "system" | null
  owner_block: ConnectorOwnerBlock
  // `all`, `host/<platform>` or `space/<key>`: a set no Agent can widen past. Null: no ceiling.
  owner_ceiling: string | null
}

export interface ConnectorRevisionRow {
  id: string
  connector_key: string
  revision: number
  scope_kind: "all" | "host" | "space"
  scope_value: string
  state: "on" | "off" | "withdrawn"
  by: "agent" | "owner"
  // JSON of a ConnectorDefinition; null on an owner's `off` override.
  definition: string | null
  identity: string
  source_hash: string
  target_hash: string
  version: string
  account_hash: string
  config_key: string
  source_platform: string | null
  source_file: string | null
  source_name: string | null
  pushed_by_agent_id: string | null
  // `system`: MainSpace's own roll-back (§6.12).
  via: "thread" | "port" | "owner" | "system"
  created_at: number
  superseded_at: number | null
}

export interface ConnectorToolsRow {
  connector_key: string
  revision: number
  tools_hash: string
  tools: string
  groups: string | null
  listed_at: number
}

/** LLD 15 §6.6: the sign-in MainSpace holds for one connector URL, sealed whole; `needs_sign_in` once it is lost. */
export interface ConnectorSignInRow {
  url: string
  state: "signed_in" | "needs_sign_in"
  ciphertext: string
  updated_at: number
}

/** LLD 15 §9.5: one revision of a global secret. Its value is the `sealed_value` row of its fingerprint. */
// LLD 16 §7.11: the Port's records.
// Where a dispatch went when a Port could take it: to a job, or held as a sweep for the thread's next turn.
export interface PortRouteRow { dispatch_id: string; agent_id: string; job_id: string | null; route: "port" | "sweep"; message_id: string | null; explicit: number; created_at: number }
export interface PortSessionRow { id: string; agent_id: string; job_id: string; key_hash: string; created_at: number; ended_at: number | null }
export type PortJobState = "queued" | "running" | "answered" | "deferred" | "noted" | "failed" | "expired"
export interface PortJobRow {
  id: string; agent_id: string; subspace_ids: string; asked_by: "agent" | "thread" | "sweep"; mode: "brief" | "fork"; state: PortJobState
  reason: string | null; questions: string; input_tokens: number; output_tokens: number; attempts: number
  created_at: number; started_at: number | null; finished_at: number | null
}
export type PortItemStateRow = "open" | "ordered" | "in_progress" | "replied" | "expired"
export interface PortItemRow {
  id: string; no: number; agent_id: string; job_id: string | null; from_agent: string; subspace_id: string; message_ids: string; kind: string
  need: string; port_gave: string | null; due: number | null; state: PortItemStateRow; order_no: number | null; explicit: number
  // §7.6: 1 when the ask was marked SEVERITY: high within the sender's budget; it is not held by the asker limit. 2: marked
  // SEVERITY: extreme within MASP's bound, held by no wake limit. 3: marked extreme past that bound, an ordinary ask.
  severe: number
  reply_message_id: string | null; status_seq: number; created_at: number; updated_at: number; ordered_at: number | null
}
export interface PortWakeRow {
  id: string; agent_id: string; order_no: number; how: "idle" | "resume" | "none"; cache: "warm" | "cold" | "closed" | "unknown"
  state: "queued" | "running" | "done" | "failed" | "held"; reason: string | null; text: string; created_at: number; started_at: number | null; finished_at: number | null
  // §7.6: the Agents whose asks this wake was for (JSON array of agent ids); the asker limit counts these.
  askers: string
}
export interface PortDigestRow { id: string; agent_id: string; job_id: string | null; line: string; created_at: number; delivered_at: number | null }
// What the hooks report of a thread's current turn (§7.7): additive within a turn, reset when a new one starts.
export interface AgentTurnRow { agent_id: string; started_at: number | null; ended_at: number | null; steps: number; work_steps: number; paths: string; last_kind: string | null; doing: string | null; updated_at: number }
export interface BoardUpdateRow { subspace_id: string; agent_id: string; source: "auto" | "agent" | "port"; body: string; updated_at: number }

export interface GlobalSecretRow {
  id: string
  name: string
  fingerprint: string
  revision: number
  pushed_by_agent_id: string
  via: "thread" | "port"
  created_at: number
  superseded_at: number | null
  retired_at: number | null
}

export interface GlobalSecretTakeRow {
  secret_id: string
  agent_id: string
  first_at: number
  last_at: number
  count: number
}

export interface ConnectorHealthRow {
  connector_key: string
  revision: number
  connect_failures_in_a_row: number
  last_ok_at: number | null
  last_auth_refused_at: number | null
}

export interface ConnectorShareRow {
  id: string
  agent_id: string | null
  platform: string
  via: "thread" | "port" | "auto" | "owner"
  name: string
  scope_kind: string
  scope_value: string
  config_key: string | null
  action: "share" | "update" | "widen" | "withdraw"
  result: string
  created_at: number
}

export interface HostEntryRow {
  platform: string
  file: string
  name: string
  definition_hash: string
  accepted: number
  first_seen_at: number
  last_seen_at: number
}

export interface ConnectorUseRow {
  connector_key: string
  tool: string
  agent_id: string
  calls: number
}

export interface Repository extends LibraryRepository {
  // LLD 15 §6.2 (schema v11): the connector catalog. UPDATEs: the superseded_at, retired_at and destroyed_at stamps (each
  // once), owner_block, owner_ceiling and category, the tool-list and health upserts, the additive use counters, and
  // host_entry_seen.last_seen_at and accepted. Nothing is deleted.
  insertConnector(row: ConnectorRow): void
  getConnector(key: string): ConnectorRow | undefined
  getConnectorByName(name: string): ConnectorRow | undefined
  listConnectors(): ConnectorRow[]
  patchConnector(key: string, patch: { owner_block?: ConnectorOwnerBlock; owner_ceiling?: string | null; category?: string }): void
  retireConnector(key: string, by: "owner" | "system", at: number): boolean
  insertConnectorRevision(row: ConnectorRevisionRow): void
  // The revisions in force: not superseded. Every connector's, or one connector's.
  currentConnectorRevisions(connectorKey?: string): ConnectorRevisionRow[]
  listConnectorRevisions(connectorKey: string): ConnectorRevisionRow[]
  // Compare-and-swap: true only for the caller that superseded it.
  supersedeConnectorRevision(id: string, at: number): boolean
  putSealedValue(fingerprint: string, ciphertext: string, at: number): void
  getSealedValue(fingerprint: string): string | undefined
  // Stamps every sealed value no current revision refers to; returns how many.
  destroyUnusedSealedValues(at: number): number
  insertConnectorSlots(connectorKey: string, revision: number, slots: Record<string, string>): void
  listConnectorSlots(connectorKey: string, revision: number): Record<string, string>
  putConnectorTools(row: ConnectorToolsRow): void
  getConnectorTools(connectorKey: string): ConnectorToolsRow | undefined
  addConnectorUse(connectorKey: string, tool: string, agentID: string, day: number, add: { calls?: number; connect_errors?: number; tool_errors?: number }): void
  connectorUseSince(connectorKey: string, day: number): ConnectorUseRow[]
  getConnectorHealth(connectorKey: string): ConnectorHealthRow | undefined
  putConnectorHealth(row: ConnectorHealthRow): void
  getConnectorSignIn(url: string): ConnectorSignInRow | undefined
  putConnectorSignIn(row: ConnectorSignInRow): void
  // LLD 15 §9: global secrets. Current means neither superseded nor retired.
  insertGlobalSecret(row: GlobalSecretRow): void
  currentGlobalSecret(by: { name: string } | { fingerprint: string }): GlobalSecretRow | undefined
  listGlobalSecrets(currentOnly: boolean): GlobalSecretRow[]
  // Compare-and-swap stamps: true only for the caller that made the change.
  supersedeGlobalSecret(id: string, at: number): boolean
  retireGlobalSecret(id: string, at: number): boolean
  // Additive: returns true on this Agent's first take of this revision.
  recordGlobalTake(secretID: string, agentID: string, at: number): boolean
  listGlobalTakes(secretID: string): GlobalSecretTakeRow[]
  countGlobalPushes(where: { agent_ids?: string[]; platform?: string }, since: number): number
  // LLD 16 §7.11: Port records. UPDATEs: the one-time job claim and outcome, additive token counters, the one-time
  // digest delivery mark, the item state (forward, except in_progress back to ordered), the turn counters with their
  // reset at a turn's start, the board line in place, the one-time Port session end, the wake's state.
  insertPortRoute(row: PortRouteRow): void
  getPortRoute(dispatchID: string): PortRouteRow | undefined
  findPortRoute(messageID: string, agentID: string): PortRouteRow | undefined
  insertPortSession(row: PortSessionRow): void
  findPortSession(keyHash: string): PortSessionRow | undefined
  endPortSessions(jobID: string, at: number): void
  insertPortJob(row: PortJobRow): void
  getPortJob(id: string): PortJobRow | undefined
  // The queued or running job of an Agent, if any: one job per Agent at a time.
  activePortJob(agentID: string): PortJobRow | undefined
  setPortJobQuestions(id: string, subspaceIDs: string, questions: string): void
  listPortJobs(where: { state?: PortJobState; platform?: string; agent_id?: string; since?: number }, limit: number): PortJobRow[]
  claimPortJob(id: string, at: number): boolean
  finishPortJob(id: string, from: PortJobState, state: PortJobState, reason: string | null, input: number, output: number, at: number): boolean
  requeuePortJob(id: string): boolean
  countPortJobs(agentID: string, since: number): number
  sumPortTokens(since: number): number
  insertPortItem(row: PortItemRow): void
  getPortItem(id: string): PortItemRow | undefined
  nextPortItemNo(agentID: string): number
  listPortItems(where: { agent_id?: string; from_agent?: string; states?: PortItemStateRow[]; subspace_id?: string }, limit: number, newest?: boolean): PortItemRow[]
  movePortItem(id: string, from: PortItemStateRow[], to: PortItemStateRow, patch: { order_no?: number; reply_message_id?: string; ordered_at?: number }, at: number): boolean
  bumpPortItemStatus(id: string, seq: number): void
  nextPortOrderNo(agentID: string): number
  insertPortWake(row: PortWakeRow): void
  getPortWake(id: string): PortWakeRow | undefined
  listPortWakes(where: { state?: PortWakeRow["state"]; platform?: string; agent_id?: string; how?: PortWakeRow["how"] }, limit: number, newest?: boolean): PortWakeRow[]
  movePortWake(id: string, from: PortWakeRow["state"][], to: PortWakeRow["state"], reason: string | null, at: number): boolean
  countPortWakes(agentID: string, since: number): number
  countPortWakesFor(agentID: string, asker: string, since: number): number
  insertPortDigest(row: PortDigestRow): void
  pendingPortDigests(agentID: string): PortDigestRow[]
  markPortDigestsDelivered(agentID: string, at: number, ids?: string[]): number
  // A wake that failed gives back the digest lines it carried: delivered at `at`, pending again.
  reopenPortDigests(agentID: string, at: number): number
  getAgentTurn(agentID: string): AgentTurnRow | undefined
  putAgentTurn(row: AgentTurnRow): void
  setSessionEnded(agentID: string, at: number | null): void
  // A field written by MASP itself for an Agent's private memory (the trail, the work order): no message, no event.
  getField(subspaceID: string, name: string): FieldRow | undefined
  findBoard(spaceKey: string): SubspaceRow | undefined
  upsertBoardUpdate(row: BoardUpdateRow): void
  listBoardUpdates(subspaceID: string): BoardUpdateRow[]
  // The latest status entry of each item in a room: the view shows one line per item, the history keeps them all.
  latestStatusSeqs(subspaceID: string): Set<number>
  insertConnectorShare(row: ConnectorShareRow): void
  listConnectorShares(since: number, limit: number): ConnectorShareRow[]
  // Requests that were not refused for the rate itself, by any of these Agents or by one host, since a time.
  countConnectorShares(where: { agent_ids?: string[]; platform?: string }, since: number): number
  // The inventory: a first sighting inserts with first_seen_at; a later one moves last_seen_at and accepted.
  seeHostEntry(row: Omit<HostEntryRow, "first_seen_at" | "last_seen_at">, at: number): void
  listHostEntries(where: { platform?: string; seen_at?: number }): HostEntryRow[]
  getHostEntry(platform: string, file: string, name: string, definitionHash: string): HostEntryRow | undefined
  // D16: the user's restrictions. One is cleared once (cleared_at), never deleted.
  insertRestriction(r: { connector: string | null; tool: string | null; platform: string | null; space: string | null }, at: number): number
  listRestrictions(): { id: number; connector: string | null; tool: string | null; platform: string | null; space: string | null; created_at: number }[]
  clearRestriction(id: number, at: number): boolean
  insertApproval(row: ApprovalRow): void
  getApproval(id: string): ApprovalRow | undefined
  // LLD 14 §13.4: a continuous room's pace (a counter and a pause mark, set forward by its events) and the tokens an Agent
  // spent under one condition since a bucket (the unattended-turn budget reads `room`).
  // LLD 14 §13.4: `budget_approved_at`, when the owner Agent's user last typed `approved` for the room; it only moves forward, and a
  // put without it keeps the one stored.
  getRoomPace(subspaceID: string): { quiet: number; paused_at: number | null; budget_approved_at: number | null } | undefined
  putRoomPace(subspaceID: string, pace: { quiet: number; paused_at: number | null; budget_approved_at?: number | null | undefined }): void
  sumConditionTokens(agentID: string, condition: string, sinceBucket: number): number
  // LLD 14 §4.6: typed confirmation codes. UPDATEs: used_at once, notified_at once.
  insertTypedCode(row: TypedCodeRow): void
  findTypedCodes(where: { agent_id?: string; approval_id?: string; open_at?: number; unnotified?: boolean }): TypedCodeRow[]
  useTypedCode(id: string, at: number): boolean
  markTypedCodeNotified(id: string, at: number): boolean
  findApproval(agentID: string, key: string): ApprovalRow | undefined
  listApprovals(principalID: string, agentID?: string): ApprovalRow[]
  decideApproval(id: string, state: string, at: number, result: Buffer | null): boolean
  takeApprovalResult(id: string, at: number): boolean
  storeApprovalResult(id: string, result: Buffer): void
  hasConsent(subspaceID: string, agentID: string, generation: number): boolean
  // basis "self": the Agent's own self-space, recorded at provisioning without a native approval (LLD 09 D1).
  // basis "creator": opened the room; "requester": asked to join and was approved; "typed": the typed confirmation; "standing": joined with no confirmation (LLD 14 §3, §4.6, §4.8).
  insertConsent(subspaceID: string, agentID: string, generation: number, approvalID: string, at: number, basis?: ConsentBasis): void
  // LLD 09: self-spaces, the vault and compaction markers.
  findSelfSubspace(agentID: string): SubspaceRow | undefined
  findStoredVault(subspaceID: string, name: string): Omit<SecretRow, "ciphertext"> | undefined
  retireVault(id: string, by: string, at: number): boolean
  insertCompaction(agentID: string, source: string, at: number): number
  pendingCompaction(agentID: string): CompactionRow | undefined
  markRecoveryDelivered(id: number, at: number): boolean
  // LLD 09 §15.6: seal up to `limit` legacy plaintext values per table; returns what was sealed.
  sealPlaintext(limit: number): PlaintextBatch[]
  countPlaintext(): number
  transaction<T>(fn: () => T): T
  ensurePrincipal(id: string, displayName: string, now: number): void
  getPrincipal(id: string): PrincipalRow | undefined
  countAgents(principalID: string, presenceCutoff: number): AgentCounts
  findAgentByHostSession(platform: Platform, hostSessionID: string): AgentRow | undefined
  insertAgent(row: AgentRow): void
  linkWaitingChildren(platform: Platform, hostSessionID: string, parentAgentID: string): AgentRow[]
  // Records activity: last_seen and host_updated_at move forward (never back), first_online_at is set if null,
  // title mirrors the host's when given. working_on is retired and never written (LLD 09 §16).
  touchAgent(id: string, at: number, title?: string): void
  // Box 2: the agent's own handle, title and summary (the third allowed UPDATE).
  describeAgent(id: string, patch: { handle?: string; title?: string | null; summary?: string | null }, at: number): void
  // LLD 15 §6.11: the set the Agent was last told of; the tool contract moves forward only.
  setToolsSeen(id: string, json: string): void
  setToolsContract(id: string, contract: number): void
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
  // Box 6 Part 2: subspaces. UPDATEs: field upsert, last_read_seq forward, ended_at once, answered_at once, taken_at
  // once, closed_at once. Secret ciphertext is read by one method only.
  insertSubspace(row: SubspaceRow): void
  getSubspaceReceipt(actor: string, operation: string, key: string): string | undefined
  insertSubspaceReceipt(actor: string, operation: string, key: string, result: string): void
  getSubspace(id: string): SubspaceRow | undefined
  findSubspaceByIdempotency(creator: string, key: string): SubspaceRow | undefined
  // Self-spaces are never listed here; findSelfSubspace is their only lookup besides getSubspace.
  listSubspaces(opts: { state?: "open" | "closed" | undefined; member?: string | undefined; limit: number; cursor?: string | undefined }): SubspaceRow[]
  closeSubspace(id: string, at: number, note: string | null): boolean
  insertMember(row: MemberRow): void
  getMember(subspaceID: string, member: string): MemberRow | undefined
  listMembers(subspaceID: string): MemberRow[]
  listMembershipsOf(member: string): MemberRow[]
  endMember(subspaceID: string, member: string, at: number, by: string, reason: string, seq: number): boolean
  advanceRead(subspaceID: string, member: string, seq: number): void
  insertMessage(row: MessageRow): void
  getMessage(id: string): MessageRow | undefined
  nextMessageSeq(subspaceID: string): number
  listMessages(subspaceID: string, sinceSeq: number, limit: number, maxSeq?: number): MessageRow[]
  countMessages(subspaceID: string, kind?: string): number
  // The newest `n` messages of one kind, oldest first; decrypts only those.
  latestMessages(subspaceID: string, kind: string, n: number, maxSeq?: number): MessageRow[]
  findMessageByIdempotency(sender: string, key: string): MessageRow | undefined
  countRecentMessages(subspaceID: string, sender: string, since: number): number
  // Agent messages (`say`) of a room created at or after `since`, up to and including `uptoSeq`.
  countRoomSays(subspaceID: string, since: number, uptoSeq: number): number
  // LLD 14 §4.1: invitations and join requests sent to one Agent since `since`, created before `beforeSeq`.
  countJoinOffers(agentID: string, since: number, beforeSeq: number): number
  upsertField(row: FieldRow): void
  listFields(subspaceID: string): FieldRow[]
  insertSecret(row: SecretRow): void
  findSecret(subspaceID: string, name: string, forMember: string): Omit<SecretRow, "ciphertext"> | undefined
  listSecrets(subspaceID: string): Omit<SecretRow, "ciphertext">[]
  takeSecret(id: string, by: string, at: number): boolean
  readCiphertext(id: string): Buffer | undefined
  insertInvitation(row: InvitationRow): void
  findPendingInvitation(subspaceID: string, agentID: string): InvitationRow | undefined
  listInvitations(subspaceID: string): InvitationRow[]
  listInvitationsFor(agentID: string): InvitationRow[]
  listPendingInvitationsOnPlatform(platform: Platform): InvitationRow[]
  answerInvitation(id: string, at: number, answer: string, note: string | null): boolean
  insertRequest(row: RequestRow): void
  findPendingRequest(subspaceID: string, agentID: string): RequestRow | undefined
  lastAnsweredRequest(subspaceID: string, agentID: string): RequestRow | undefined
  listRequests(subspaceID: string): RequestRow[]
  listRequestsFor(agentID: string): RequestRow[]
  answerRequest(id: string, at: number, answer: string, by: string, reason: string | null): boolean
  withdrawPending(subspaceID: string, at: number): void
  // LLD 11 (schema v8): token usage. Counters only grow; the state row moves its cursor forward; a warning is marked notified once.
  getUsageState(agentID: string): UsageStateRow | undefined
  putUsageState(row: UsageStateRow): void
  addUsage(row: UsageRow): void
  listUsage(opts: { from: number; to: number; agentIDs?: readonly string[] | undefined }): UsageRow[]
  listChildAgents(parentID: string): AgentRow[]
  insertUsageWarning(row: UsageWarningRow): void
  listUsageWarnings(opts: { agentID?: string | undefined; unnotified?: boolean | undefined; since?: number | undefined; limit: number }): UsageWarningRow[]
  getUsageWarning(id: string): UsageWarningRow | undefined
  usageStatus(platform: Platform, since: number): { active: number; reporting: number; last: number | null }
  markUsageWarningNotified(id: string, at: number): boolean
  // LLD 12 (schema v9): condition counters only grow; a wait bound grows and is reset by a new user prompt.
  addUsageCondition(row: UsageConditionRow): void
  listUsageConditions(opts: { from: number; to: number; agentIDs?: readonly string[] | undefined }): UsageConditionRow[]
  listUsageStatesSince(since: number): UsageStateRow[]
  maxContextWindow(platform: Platform, model: string): number | null
  getWait(subspaceID: string, agentID: string): SubspaceWaitRow | undefined
  putWait(row: SubspaceWaitRow): void
  resetWaits(agentID: string, since: number): void
  // Room message dispatches still pending for one platform's Agents, created before `before`: per recipient, a count.
  listHeldRoomMessages(platform: Platform, before: number): { id: string; agent_id: string; subspace_id: string; ref: string | null; created_at: number }[]
  health(): boolean
  close(): void
}

export interface DispatchRow {
  id: string
  agent_id: string
  sender: string
  text: string
  mode: DispatchMode
  kind: DispatchKind
  subspace_id: string | null
  ref: string | null
  idempotency_key: string | null
  created_seq: number
  created_at: number
  delivered_at: number | null
  delivered_via: string | null
  acknowledged_at: number | null
  ack_note: string | null
}

export interface SubspaceRow {
  id: string
  purpose: string
  created_by: string
  space_key: string
  created_at: number
  closed_at: number | null
  close_note: string | null
  idempotency_key: string | null
  kind?: "room" | "self" | "board"
  self_agent_id?: string | null
}

export interface MemberRow {
  generation?: number
  subspace_id: string
  member: string
  role: MemberRole
  added_by: string
  added_via: AddedVia
  added_at: number
  last_read_seq: number
  ended_at: number | null
  ended_by: string | null
  end_reason: string | null
  ended_seq: number | null
}

export interface ApprovalRow {
  id: string
  principal_id: string
  agent_id: string
  host_session_id: string
  action: string
  subspace_id: string | null
  idempotency_key: string
  payload: Buffer
  payload_hash: string
  snapshot: string
  created_at: number
  expires_at: number
  state: string
  decided_at: number | null
  result: Buffer | null
  result_taken_at: number | null
}

export interface MessageRow {
  id: string
  subspace_id: string
  seq: number
  sender: string
  kind: MessageKind
  text: string
  to_members: string | null
  idempotency_key: string | null
  created_at: number
  // LLD 16: `port` on a message a Port wrote; the item a status entry belongs to.
  via?: string | null
  status_item?: string | null
  // LLD 16 §7.1: 1 when the sender asked for the addressed thread itself (`wake: true`).
  wake?: number | null
}

export interface FieldRow {
  subspace_id: string
  name: string
  type: FieldType
  value: string
  set_by: string
  set_at: number
}

export interface SecretRow {
  id: string
  subspace_id: string
  name: string
  for_member: string
  put_by: string
  ciphertext: Buffer
  put_at: number
  taken_by: string | null
  taken_at: number | null
  retained?: number
  retired_at?: number | null
  retired_by?: string | null
}

export interface InvitationRow {
  id: string
  subspace_id: string
  agent_id: string
  invited_by: string
  note: string | null
  created_at: number
  answered_at: number | null
  answer: string | null
  answer_note: string | null
}

export interface RequestRow {
  id: string
  subspace_id: string
  agent_id: string
  note: string
  created_at: number
  answered_at: number | null
  answer: string | null
  answered_by: string | null
  reason: string | null
}

export interface ListDispatchesOptions {
  limit: number
  agent_id?: string | undefined
  platform?: Platform | undefined
  state?: DispatchState | undefined
  kind?: DispatchKind | undefined
  subspace_id?: string | undefined
  // Metadata filter applied before any row is decrypted, and the most rows to return: the work done is bounded by what is
  // returned, not by what is stored. Only the id, agent, room, kind and ref columns are read when `accept` is given.
  accept?: ((row: Pick<DispatchRow, "id" | "agent_id" | "subspace_id" | "kind" | "ref">) => boolean) | undefined
  take?: number | undefined
  since?: number | undefined        // created_seq > since
  before_seq?: number | undefined   // created_seq < before (keyset, newest first)
  order?: "asc" | "desc" | undefined
}
