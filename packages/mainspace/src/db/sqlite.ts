import Database from "better-sqlite3"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import type { Platform } from "@masp/shared"
import {
  UniqueViolation,
  decodeCursor,
  type AgentCounts,
  type AgentRow,
  type ApprovalRow,
  type DispatchRow,
  type EventRow,
  type FieldRow,
  type InvitationRow,
  type MemberRow,
  type MessageRow,
  type RequestRow,
  type SecretRow,
  type SubspaceRow,
  type ListAgentsOptions,
  type ListDispatchesOptions,
  type ListEventsOptions,
  type NewEvent,
  type PrincipalRow,
  type Repository,
} from "./repository.js"

const here = dirname(fileURLToPath(import.meta.url))

type EventDbRow = Omit<EventRow, "payload"> & { payload: string }

export class SqliteRepository implements Repository {
  private constructor(private readonly db: Database.Database) {}

  static open(path: string): SqliteRepository {
    const db = new Database(path, { timeout: 5_000 })
    db.pragma("journal_mode = WAL")
    db.pragma("foreign_keys = ON")
    return new SqliteRepository(db)
  }

  // schema.sql sits next to this file in src/ and in the tsc output, and next to the bundle in dist/.
  migrate(): void {
    const candidates = [join(here, "schema.sql"), join(here, "db", "schema.sql")]
    const path = candidates.find((p) => existsSync(p))
    if (!path) throw new Error(`schema.sql not found; looked in ${candidates.join(", ")}`)
    this.db.exec(readFileSync(path, "utf8"))
    this.migrateV2()
  }

  // Schema v2 (Box 2): self-description and the live work line. SQLite has no ADD COLUMN IF NOT EXISTS, so
  // each column is added only when absent; forward-only, idempotent, no data rewritten.
  private migrateV2(): void {
    const have = new Set((this.db.prepare(`PRAGMA table_info(agent)`).all() as { name: string }[]).map((c) => c.name))
    const add: [string, string][] = [
      ["summary", "TEXT"],
      ["described_at", "INTEGER"],
      ["working_on", "TEXT"],
      ["working_on_at", "INTEGER"],
    ]
    for (const [col, type] of add) if (!have.has(col)) this.db.exec(`ALTER TABLE agent ADD COLUMN ${col} ${type}`)
    this.db.exec(`CREATE INDEX IF NOT EXISTS agent_handle_idx ON agent(handle)`)
    this.db.exec(`UPDATE schema_version SET version = 2 WHERE version < 2`)
    this.migrateV3()
  }

  // Schema v3 (Box 6 Part 1): dispatches. State is derived from the timestamps, never stored.
  private migrateV3(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS dispatch (
        id               TEXT PRIMARY KEY,
        agent_id         TEXT NOT NULL REFERENCES agent(id),
        sender           TEXT NOT NULL,
        text             TEXT NOT NULL,
        mode             TEXT NOT NULL DEFAULT 'queue',
        idempotency_key  TEXT,
        created_seq      INTEGER NOT NULL,
        created_at       INTEGER NOT NULL,
        delivered_at     INTEGER,
        delivered_via    TEXT,
        acknowledged_at  INTEGER,
        ack_note         TEXT
      );
      CREATE INDEX IF NOT EXISTS dispatch_agent_idx ON dispatch(agent_id, created_seq);
      CREATE INDEX IF NOT EXISTS dispatch_pending_idx ON dispatch(delivered_at, created_seq);
      CREATE UNIQUE INDEX IF NOT EXISTS dispatch_idem_idx ON dispatch(sender, idempotency_key) WHERE idempotency_key IS NOT NULL;
      UPDATE schema_version SET version = 3 WHERE version < 3;
    `)
    this.migrateV4()
  }

  // Schema v4 (Box 6 Part 2): subspaces. Dispatches gain a kind so one delivery path carries owner work, subspace
  // messages, invitations and requests.
  private migrateV4(): void {
    const have = new Set((this.db.prepare(`PRAGMA table_info(dispatch)`).all() as { name: string }[]).map((c) => c.name))
    if (!have.has("kind")) this.db.exec(`ALTER TABLE dispatch ADD COLUMN kind TEXT NOT NULL DEFAULT 'owner'`)
    if (!have.has("subspace_id")) this.db.exec(`ALTER TABLE dispatch ADD COLUMN subspace_id TEXT`)
    if (!have.has("ref")) this.db.exec(`ALTER TABLE dispatch ADD COLUMN ref TEXT`)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS subspace (
        id              TEXT PRIMARY KEY,
        purpose         TEXT NOT NULL,
        created_by      TEXT NOT NULL REFERENCES agent(id),
        space_key       TEXT NOT NULL,
        created_at      INTEGER NOT NULL,
        closed_at       INTEGER,
        close_note      TEXT,
        idempotency_key TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS subspace_idem_idx ON subspace(created_by, idempotency_key) WHERE idempotency_key IS NOT NULL;
      CREATE TABLE IF NOT EXISTS subspace_receipt (
        actor TEXT NOT NULL, operation TEXT NOT NULL, key TEXT NOT NULL, result TEXT NOT NULL,
        PRIMARY KEY (actor, operation, key)
      );
      CREATE TABLE IF NOT EXISTS subspace_member (
        subspace_id   TEXT NOT NULL REFERENCES subspace(id),
        member        TEXT NOT NULL,
        generation    INTEGER NOT NULL,
        role          TEXT NOT NULL,
        added_by      TEXT NOT NULL,
        added_via     TEXT NOT NULL DEFAULT 'open',
        added_at      INTEGER NOT NULL,
        last_read_seq INTEGER NOT NULL DEFAULT 0,
        ended_at      INTEGER,
        ended_by      TEXT,
        end_reason    TEXT,
        ended_seq     INTEGER,
        PRIMARY KEY (subspace_id, member, generation)
      );
      CREATE INDEX IF NOT EXISTS subspace_member_of_idx ON subspace_member(member);
      CREATE TABLE IF NOT EXISTS subspace_message (
        id              TEXT PRIMARY KEY,
        subspace_id     TEXT NOT NULL REFERENCES subspace(id),
        seq             INTEGER NOT NULL,
        sender          TEXT NOT NULL,
        kind            TEXT NOT NULL,
        text            TEXT NOT NULL,
        to_members      TEXT,
        idempotency_key TEXT,
        created_at      INTEGER NOT NULL,
        UNIQUE (subspace_id, seq)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS subspace_message_idem_idx ON subspace_message(sender, idempotency_key) WHERE idempotency_key IS NOT NULL;
      CREATE TABLE IF NOT EXISTS subspace_field (
        subspace_id TEXT NOT NULL REFERENCES subspace(id),
        name        TEXT NOT NULL,
        type        TEXT NOT NULL,
        value       TEXT NOT NULL,
        set_by      TEXT NOT NULL,
        set_at      INTEGER NOT NULL,
        PRIMARY KEY (subspace_id, name)
      );
      CREATE TABLE IF NOT EXISTS subspace_secret (
        id          TEXT PRIMARY KEY,
        subspace_id TEXT NOT NULL REFERENCES subspace(id),
        name        TEXT NOT NULL,
        for_member  TEXT NOT NULL,
        put_by      TEXT NOT NULL,
        ciphertext  BLOB NOT NULL,
        put_at      INTEGER NOT NULL,
        taken_by    TEXT,
        taken_at    INTEGER
      );
      CREATE INDEX IF NOT EXISTS subspace_secret_idx ON subspace_secret(subspace_id, name, for_member, taken_at);
      CREATE UNIQUE INDEX IF NOT EXISTS subspace_secret_waiting_idx ON subspace_secret(subspace_id, name, for_member) WHERE taken_at IS NULL;
      CREATE TABLE IF NOT EXISTS subspace_invitation (
        id          TEXT PRIMARY KEY,
        subspace_id TEXT NOT NULL REFERENCES subspace(id),
        agent_id    TEXT NOT NULL,
        invited_by  TEXT NOT NULL,
        note        TEXT,
        created_at  INTEGER NOT NULL,
        answered_at INTEGER,
        answer      TEXT,
        answer_note TEXT
      );
      CREATE INDEX IF NOT EXISTS subspace_invitation_idx ON subspace_invitation(subspace_id, agent_id, answered_at);
      CREATE INDEX IF NOT EXISTS subspace_invitation_for_idx ON subspace_invitation(agent_id, answered_at);
      CREATE UNIQUE INDEX IF NOT EXISTS subspace_invitation_pending_idx ON subspace_invitation(subspace_id, agent_id) WHERE answered_at IS NULL;
      CREATE TABLE IF NOT EXISTS subspace_request (
        id          TEXT PRIMARY KEY,
        subspace_id TEXT NOT NULL REFERENCES subspace(id),
        agent_id    TEXT NOT NULL,
        note        TEXT NOT NULL,
        created_at  INTEGER NOT NULL,
        answered_at INTEGER,
        answer      TEXT,
        answered_by TEXT,
        reason      TEXT
      );
      CREATE INDEX IF NOT EXISTS subspace_request_idx ON subspace_request(subspace_id, agent_id, answered_at);
      CREATE INDEX IF NOT EXISTS subspace_request_for_idx ON subspace_request(agent_id, answered_at);
      CREATE UNIQUE INDEX IF NOT EXISTS subspace_request_pending_idx ON subspace_request(subspace_id, agent_id) WHERE answered_at IS NULL;
      UPDATE schema_version SET version = 4 WHERE version < 4;
    `)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS action_approval (
        id TEXT PRIMARY KEY, principal_id TEXT NOT NULL, agent_id TEXT NOT NULL,
        host_session_id TEXT NOT NULL, action TEXT NOT NULL, subspace_id TEXT,
        idempotency_key TEXT NOT NULL, payload BLOB NOT NULL, payload_hash TEXT NOT NULL,
        snapshot TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
        state TEXT NOT NULL DEFAULT 'pending', decided_at INTEGER, result BLOB, result_taken_at INTEGER,
        UNIQUE(agent_id, idempotency_key)
      );
      CREATE TABLE IF NOT EXISTS membership_consent (
        subspace_id TEXT NOT NULL, agent_id TEXT NOT NULL, generation INTEGER NOT NULL,
        approval_id TEXT NOT NULL, created_at INTEGER NOT NULL,
        PRIMARY KEY(subspace_id, agent_id, generation)
      );
      UPDATE schema_version SET version = 5 WHERE version < 5;
    `)
  }

  insertApproval(row: ApprovalRow): void {
    this.db.prepare(`INSERT INTO action_approval (id,principal_id,agent_id,host_session_id,action,subspace_id,idempotency_key,payload,payload_hash,snapshot,created_at,expires_at,state)
      VALUES (@id,@principal_id,@agent_id,@host_session_id,@action,@subspace_id,@idempotency_key,@payload,@payload_hash,@snapshot,@created_at,@expires_at,'pending')`).run(row)
  }
  getApproval(id: string): ApprovalRow | undefined {
    return this.db.prepare(`SELECT * FROM action_approval WHERE id = ?`).get(id) as ApprovalRow | undefined
  }
  findApproval(agentID: string, key: string): ApprovalRow | undefined {
    return this.db.prepare(`SELECT * FROM action_approval WHERE agent_id = ? AND idempotency_key = ?`).get(agentID, key) as ApprovalRow | undefined
  }
  listApprovals(principalID: string, agentID?: string): ApprovalRow[] {
    return this.db.prepare(`SELECT * FROM action_approval WHERE principal_id = ? AND (? IS NULL OR agent_id = ?) ORDER BY created_at DESC LIMIT 200`).all(principalID, agentID ?? null, agentID ?? null) as ApprovalRow[]
  }
  decideApproval(id: string, state: string, at: number, result: Buffer | null): boolean {
    return this.db.prepare(`UPDATE action_approval SET state = ?, decided_at = ?, result = ? WHERE id = ? AND state = 'pending'`).run(state, at, result, id).changes === 1
  }
  takeApprovalResult(id: string, at: number): boolean {
    return this.db.prepare(`UPDATE action_approval SET result_taken_at = ? WHERE id = ? AND state = 'executed' AND result_taken_at IS NULL`).run(at, id).changes === 1
  }
  storeApprovalResult(id: string, result: Buffer): void {
    this.db.prepare(`UPDATE action_approval SET result = ? WHERE id = ? AND state = 'executed' AND result IS NULL`).run(result, id)
  }
  hasConsent(subspaceID: string, agentID: string, generation: number): boolean {
    return Boolean(this.db.prepare(`SELECT 1 FROM membership_consent WHERE subspace_id = ? AND agent_id = ? AND generation = ?`).get(subspaceID, agentID, generation))
  }
  insertConsent(subspaceID: string, agentID: string, generation: number, approvalID: string, at: number): void {
    this.db.prepare(`INSERT OR IGNORE INTO membership_consent VALUES (?, ?, ?, ?, ?)`).run(subspaceID, agentID, generation, approvalID, at)
  }

  insertDispatch(row: DispatchRow): void {
    this.db
      .prepare(
        `INSERT INTO dispatch (id, agent_id, sender, text, mode, kind, subspace_id, ref, idempotency_key, created_seq, created_at, delivered_at, delivered_via, acknowledged_at, ack_note)
         VALUES (@id, @agent_id, @sender, @text, @mode, @kind, @subspace_id, @ref, @idempotency_key, @created_seq, @created_at, NULL, NULL, NULL, NULL)`,
      )
      .run(row)
  }

  nextDispatchSeq(): number {
    const r = this.db.prepare(`SELECT COALESCE(MAX(created_seq), 0) + 1 AS n FROM dispatch`).get() as { n: number }
    return r.n
  }

  getDispatch(id: string): DispatchRow | undefined {
    return this.db.prepare(`SELECT * FROM dispatch WHERE id = ?`).get(id) as DispatchRow | undefined
  }

  findDispatchByIdempotency(sender: string, key: string): DispatchRow | undefined {
    return this.db.prepare(`SELECT * FROM dispatch WHERE sender = ? AND idempotency_key = ?`).get(sender, key) as DispatchRow | undefined
  }

  listDispatches(opts: ListDispatchesOptions): DispatchRow[] {
    const where: string[] = []
    const params: unknown[] = []
    if (opts.agent_id) { where.push(`d.agent_id = ?`); params.push(opts.agent_id) }
    if (opts.platform) { where.push(`a.platform = ?`); params.push(opts.platform) }
    if (opts.state === "pending") where.push(`d.delivered_at IS NULL`)
    else if (opts.state === "delivered") where.push(`d.delivered_at IS NOT NULL AND d.acknowledged_at IS NULL`)
    else if (opts.state === "acknowledged") where.push(`d.acknowledged_at IS NOT NULL`)
    if (opts.kind) { where.push(`d.kind = ?`); params.push(opts.kind) }
    if (opts.subspace_id) { where.push(`d.subspace_id = ?`); params.push(opts.subspace_id) }
    if (opts.since !== undefined) { where.push(`d.created_seq > ?`); params.push(opts.since) }
    if (opts.before_seq !== undefined) { where.push(`d.created_seq < ?`); params.push(opts.before_seq) }
    const order = opts.order === "asc" ? "ASC" : "DESC"
    const sql = `SELECT d.* FROM dispatch d JOIN agent a ON a.id = d.agent_id ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY d.created_seq ${order} LIMIT ?`
    params.push(opts.limit)
    return this.db.prepare(sql).all(...params) as DispatchRow[]
  }

  // Once only: the row changes only while delivered_at is NULL. Returns whether this call did it.
  markDelivered(id: string, at: number, via: string): boolean {
    return this.db.prepare(`UPDATE dispatch SET delivered_at = ?, delivered_via = ? WHERE id = ? AND delivered_at IS NULL`).run(at, via, id).changes === 1
  }

  acknowledgeDispatch(id: string, at: number, note: string | null): boolean {
    return this.db.prepare(`UPDATE dispatch SET acknowledged_at = ?, ack_note = ? WHERE id = ? AND acknowledged_at IS NULL`).run(at, note, id).changes === 1
  }

  // Box 6 Part 2: subspaces.
  getSubspaceReceipt(actor: string, operation: string, key: string): string | undefined {
    return (this.db.prepare(`SELECT result FROM subspace_receipt WHERE actor = ? AND operation = ? AND key = ?`).get(actor, operation, key) as { result: string } | undefined)?.result
  }

  insertSubspaceReceipt(actor: string, operation: string, key: string, result: string): void {
    this.db.prepare(`INSERT INTO subspace_receipt (actor, operation, key, result) VALUES (?, ?, ?, ?)`).run(actor, operation, key, result)
  }

  insertSubspace(row: SubspaceRow): void {
    this.db.prepare(`INSERT INTO subspace (id, purpose, created_by, space_key, created_at, closed_at, close_note, idempotency_key) VALUES (@id, @purpose, @created_by, @space_key, @created_at, NULL, NULL, @idempotency_key)`).run(row)
  }

  getSubspace(id: string): SubspaceRow | undefined {
    return this.db.prepare(`SELECT * FROM subspace WHERE id = ?`).get(id) as SubspaceRow | undefined
  }

  findSubspaceByIdempotency(creator: string, key: string): SubspaceRow | undefined {
    return this.db.prepare(`SELECT * FROM subspace WHERE created_by = ? AND idempotency_key = ?`).get(creator, key) as SubspaceRow | undefined
  }

  listSubspaces(opts: { state?: "open" | "closed" | undefined; member?: string | undefined; limit: number; cursor?: string | undefined }): SubspaceRow[] {
    const where: string[] = []
    const params: unknown[] = []
    if (opts.state === "open") where.push(`s.closed_at IS NULL`)
    else if (opts.state === "closed") where.push(`s.closed_at IS NOT NULL`)
    if (opts.member) { where.push(`EXISTS (SELECT 1 FROM subspace_member m WHERE m.subspace_id = s.id AND m.member = ? AND m.ended_at IS NULL)`); params.push(opts.member) }
    if (opts.cursor) { where.push(`s.id < ?`); params.push(opts.cursor) }
    params.push(opts.limit)
    return this.db.prepare(`SELECT s.* FROM subspace s ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY s.id DESC LIMIT ?`).all(...params) as SubspaceRow[]
  }

  closeSubspace(id: string, at: number, note: string | null): boolean {
    return this.db.prepare(`UPDATE subspace SET closed_at = ?, close_note = ? WHERE id = ? AND closed_at IS NULL`).run(at, note, id).changes === 1
  }

  insertMember(row: MemberRow): void {
    this.db.prepare(`INSERT INTO subspace_member (subspace_id, member, generation, role, added_by, added_via, added_at, last_read_seq, ended_at, ended_by, end_reason, ended_seq) VALUES (@subspace_id, @member, (SELECT COALESCE(MAX(generation), 0) + 1 FROM subspace_member WHERE subspace_id = @subspace_id AND member = @member), @role, @added_by, @added_via, @added_at, @last_read_seq, NULL, NULL, NULL, NULL)`).run(row)
  }

  getMember(subspaceID: string, member: string): MemberRow | undefined {
    return this.db.prepare(`SELECT * FROM subspace_member WHERE subspace_id = ? AND member = ? ORDER BY generation DESC LIMIT 1`).get(subspaceID, member) as MemberRow | undefined
  }

  listMembers(subspaceID: string): MemberRow[] {
    return this.db.prepare(`SELECT m.* FROM subspace_member m WHERE subspace_id = ? AND generation = (SELECT MAX(generation) FROM subspace_member x WHERE x.subspace_id = m.subspace_id AND x.member = m.member) ORDER BY added_at, member`).all(subspaceID) as MemberRow[]
  }

  listMembershipsOf(member: string): MemberRow[] {
    return this.db.prepare(`SELECT * FROM subspace_member WHERE member = ? AND ended_at IS NULL`).all(member) as MemberRow[]
  }

  endMember(subspaceID: string, member: string, at: number, by: string, reason: string, seq: number): boolean {
    return this.db.prepare(`UPDATE subspace_member SET ended_at = ?, ended_by = ?, end_reason = ?, ended_seq = ? WHERE subspace_id = ? AND member = ? AND ended_at IS NULL`).run(at, by, reason, seq, subspaceID, member).changes === 1
  }

  advanceRead(subspaceID: string, member: string, seq: number): void {
    this.db.prepare(`UPDATE subspace_member SET last_read_seq = MAX(last_read_seq, ?) WHERE subspace_id = ? AND member = ? AND ended_at IS NULL`).run(seq, subspaceID, member)
  }

  insertMessage(row: MessageRow): void {
    this.db.prepare(`INSERT INTO subspace_message (id, subspace_id, seq, sender, kind, text, to_members, idempotency_key, created_at) VALUES (@id, @subspace_id, @seq, @sender, @kind, @text, @to_members, @idempotency_key, @created_at)`).run(row)
  }

  nextMessageSeq(subspaceID: string): number {
    return (this.db.prepare(`SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM subspace_message WHERE subspace_id = ?`).get(subspaceID) as { n: number }).n
  }

  getMessage(id: string): MessageRow | undefined {
    return this.db.prepare(`SELECT * FROM subspace_message WHERE id = ?`).get(id) as MessageRow | undefined
  }

  listMessages(subspaceID: string, sinceSeq: number, limit: number, maxSeq?: number): MessageRow[] {
    return this.db.prepare(`SELECT * FROM subspace_message WHERE subspace_id = ? AND seq > ? AND seq <= ? ORDER BY seq LIMIT ?`).all(subspaceID, sinceSeq, maxSeq ?? Number.MAX_SAFE_INTEGER, limit) as MessageRow[]
  }

  countMessages(subspaceID: string): number {
    return (this.db.prepare(`SELECT COUNT(*) AS n FROM subspace_message WHERE subspace_id = ?`).get(subspaceID) as { n: number }).n
  }

  findMessageByIdempotency(sender: string, key: string): MessageRow | undefined {
    return this.db.prepare(`SELECT * FROM subspace_message WHERE sender = ? AND idempotency_key = ?`).get(sender, key) as MessageRow | undefined
  }

  countRecentMessages(subspaceID: string, sender: string, since: number): number {
    return (this.db.prepare(`SELECT COUNT(*) AS n FROM subspace_message WHERE subspace_id = ? AND sender = ? AND kind = 'say' AND created_at >= ?`).get(subspaceID, sender, since) as { n: number }).n
  }

  upsertField(row: FieldRow): void {
    this.db.prepare(`INSERT INTO subspace_field (subspace_id, name, type, value, set_by, set_at) VALUES (@subspace_id, @name, @type, @value, @set_by, @set_at)
      ON CONFLICT (subspace_id, name) DO UPDATE SET type = excluded.type, value = excluded.value, set_by = excluded.set_by, set_at = excluded.set_at`).run(row)
  }

  listFields(subspaceID: string): FieldRow[] {
    return this.db.prepare(`SELECT * FROM subspace_field WHERE subspace_id = ? ORDER BY name`).all(subspaceID) as FieldRow[]
  }

  insertSecret(row: SecretRow): void {
    this.db.prepare(`INSERT INTO subspace_secret (id, subspace_id, name, for_member, put_by, ciphertext, put_at, taken_by, taken_at) VALUES (@id, @subspace_id, @name, @for_member, @put_by, @ciphertext, @put_at, NULL, NULL)`).run(row)
  }

  // The untaken secret under this name for this addressee, if any.
  findSecret(subspaceID: string, name: string, forMember: string): Omit<SecretRow, "ciphertext"> | undefined {
    return this.db.prepare(`SELECT id, subspace_id, name, for_member, put_by, put_at, taken_by, taken_at FROM subspace_secret WHERE subspace_id = ? AND name = ? AND for_member = ? AND taken_at IS NULL ORDER BY put_at DESC LIMIT 1`).get(subspaceID, name, forMember) as Omit<SecretRow, "ciphertext"> | undefined
  }

  listSecrets(subspaceID: string): Omit<SecretRow, "ciphertext">[] {
    return this.db.prepare(`SELECT id, subspace_id, name, for_member, put_by, put_at, taken_by, taken_at FROM subspace_secret WHERE subspace_id = ? ORDER BY put_at`).all(subspaceID) as Omit<SecretRow, "ciphertext">[]
  }

  takeSecret(id: string, by: string, at: number): boolean {
    return this.db.prepare(`UPDATE subspace_secret SET taken_by = ?, taken_at = ? WHERE id = ? AND taken_at IS NULL`).run(by, at, id).changes === 1
  }

  readCiphertext(id: string): Buffer | undefined {
    return (this.db.prepare(`SELECT ciphertext FROM subspace_secret WHERE id = ?`).get(id) as { ciphertext: Buffer } | undefined)?.ciphertext
  }

  insertInvitation(row: InvitationRow): void {
    this.db.prepare(`INSERT INTO subspace_invitation (id, subspace_id, agent_id, invited_by, note, created_at, answered_at, answer, answer_note) VALUES (@id, @subspace_id, @agent_id, @invited_by, @note, @created_at, NULL, NULL, NULL)`).run(row)
  }

  findPendingInvitation(subspaceID: string, agentID: string): InvitationRow | undefined {
    return this.db.prepare(`SELECT * FROM subspace_invitation WHERE subspace_id = ? AND agent_id = ? AND answered_at IS NULL`).get(subspaceID, agentID) as InvitationRow | undefined
  }

  listInvitations(subspaceID: string): InvitationRow[] {
    return this.db.prepare(`SELECT * FROM subspace_invitation WHERE subspace_id = ? ORDER BY created_at`).all(subspaceID) as InvitationRow[]
  }

  listInvitationsFor(agentID: string): InvitationRow[] {
    return this.db.prepare(`SELECT * FROM subspace_invitation WHERE agent_id = ? AND answered_at IS NULL ORDER BY created_at`).all(agentID) as InvitationRow[]
  }

  answerInvitation(id: string, at: number, answer: string, note: string | null): boolean {
    return this.db.prepare(`UPDATE subspace_invitation SET answered_at = ?, answer = ?, answer_note = ? WHERE id = ? AND answered_at IS NULL`).run(at, answer, note, id).changes === 1
  }

  insertRequest(row: RequestRow): void {
    this.db.prepare(`INSERT INTO subspace_request (id, subspace_id, agent_id, note, created_at, answered_at, answer, answered_by, reason) VALUES (@id, @subspace_id, @agent_id, @note, @created_at, NULL, NULL, NULL, NULL)`).run(row)
  }

  findPendingRequest(subspaceID: string, agentID: string): RequestRow | undefined {
    return this.db.prepare(`SELECT * FROM subspace_request WHERE subspace_id = ? AND agent_id = ? AND answered_at IS NULL`).get(subspaceID, agentID) as RequestRow | undefined
  }

  lastAnsweredRequest(subspaceID: string, agentID: string): RequestRow | undefined {
    return this.db.prepare(`SELECT * FROM subspace_request WHERE subspace_id = ? AND agent_id = ? AND answered_at IS NOT NULL ORDER BY answered_at DESC LIMIT 1`).get(subspaceID, agentID) as RequestRow | undefined
  }

  listRequests(subspaceID: string): RequestRow[] {
    return this.db.prepare(`SELECT * FROM subspace_request WHERE subspace_id = ? ORDER BY created_at`).all(subspaceID) as RequestRow[]
  }

  listRequestsFor(agentID: string): RequestRow[] {
    return this.db.prepare(`SELECT * FROM subspace_request WHERE agent_id = ? AND answered_at IS NULL ORDER BY created_at`).all(agentID) as RequestRow[]
  }

  answerRequest(id: string, at: number, answer: string, by: string, reason: string | null): boolean {
    return this.db.prepare(`UPDATE subspace_request SET answered_at = ?, answer = ?, answered_by = ?, reason = ? WHERE id = ? AND answered_at IS NULL`).run(at, answer, by, reason, id).changes === 1
  }

  // On close: every pending invitation and request is withdrawn (answered once, like any answer).
  withdrawPending(subspaceID: string, at: number): void {
    this.db.prepare(`UPDATE subspace_invitation SET answered_at = ?, answer = 'withdrawn' WHERE subspace_id = ? AND answered_at IS NULL`).run(at, subspaceID)
    this.db.prepare(`UPDATE subspace_request SET answered_at = ?, answer = 'withdrawn' WHERE subspace_id = ? AND answered_at IS NULL`).run(at, subspaceID)
  }

  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn)()
  }

  ensurePrincipal(id: string, displayName: string, now: number): void {
    this.db
      .prepare("INSERT OR IGNORE INTO principal (id, display_name, created_at) VALUES (?, ?, ?)")
      .run(id, displayName, now)
  }

  getPrincipal(id: string): PrincipalRow | undefined {
    return this.db.prepare("SELECT * FROM principal WHERE id = ?").get(id) as PrincipalRow | undefined
  }

  countAgents(principalID: string, presenceCutoff: number): AgentCounts {
    const totals = this.db
      .prepare(
        `SELECT COUNT(*) AS total,
                SUM(last_seen >= ?) AS online,
                SUM(kind = 'thread') AS threads,
                SUM(kind = 'subagent') AS subagents,
                SUM(origin = 'backfill') AS backfill
         FROM agent WHERE principal_id = ?`,
      )
      .get(presenceCutoff, principalID) as Omit<AgentCounts, "by_platform">
    const rows = this.db
      .prepare(`SELECT platform, COUNT(*) AS total, SUM(last_seen >= ?) AS online FROM agent WHERE principal_id = ? GROUP BY platform`)
      .all(presenceCutoff, principalID) as { platform: Platform; total: number; online: number }[]
    const by_platform: AgentCounts["by_platform"] = {}
    for (const r of rows) by_platform[r.platform] = { total: r.total, online: r.online ?? 0 }
    return { ...totals, by_platform }
  }

  touchAgent(id: string, at: number, title?: string, workingOn?: string): void {
    this.db
      .prepare(
        `UPDATE agent
         SET last_seen = MAX(last_seen, ?), host_updated_at = MAX(host_updated_at, ?),
             first_online_at = COALESCE(first_online_at, ?), presence = 'online',
             title = COALESCE(?, title),
             working_on_at = CASE WHEN ? IS NOT NULL AND (working_on IS NULL OR working_on != ?) THEN ? ELSE working_on_at END,
             working_on = COALESCE(?, working_on)
         WHERE id = ?`,
      )
      .run(at, at, at, title ?? null, workingOn ?? null, workingOn ?? null, at, workingOn ?? null, id)
  }

  describeAgent(id: string, patch: { handle?: string; summary?: string | null }, at: number): void {
    this.db
      .prepare(
        `UPDATE agent
         SET handle = COALESCE(?, handle),
             summary = CASE WHEN ? THEN ? ELSE summary END,
             described_at = ?
         WHERE id = ?`,
      )
      .run(patch.handle ?? null, patch.summary !== undefined ? 1 : 0, patch.summary ?? null, at, id)
  }

  findActiveByHandle(handle: string, presenceCutoff: number): AgentRow | undefined {
    return this.db
      .prepare(`SELECT * FROM agent WHERE handle = ? AND last_seen >= ? ORDER BY last_seen DESC LIMIT 1`)
      .get(handle, presenceCutoff) as AgentRow | undefined
  }

  findAgentByHostSession(platform: Platform, hostSessionID: string): AgentRow | undefined {
    return this.db
      .prepare("SELECT * FROM agent WHERE platform = ? AND host_session_id = ?")
      .get(platform, hostSessionID) as AgentRow | undefined
  }

  insertAgent(row: AgentRow): void {
    try {
      this.db
        .prepare(
          `INSERT INTO agent (
            id, principal_id, parent_agent_id, kind, platform, host_session_id, host_parent_session_id,
            handle, title, directory, project_id, model_provider, model_id, host_version, agent_key_hash,
            origin, presence, created_at, host_created_at, host_updated_at, last_seen, first_online_at
          ) VALUES (
            @id, @principal_id, @parent_agent_id, @kind, @platform, @host_session_id, @host_parent_session_id,
            @handle, @title, @directory, @project_id, @model_provider, @model_id, @host_version, @agent_key_hash,
            @origin, @presence, @created_at, @host_created_at, @host_updated_at, @last_seen, @first_online_at
          )`,
        )
        .run(row)
    } catch (e) {
      if (e instanceof Error && /UNIQUE constraint failed/.test(e.message)) throw new UniqueViolation(e.message)
      throw e
    }
  }

  linkWaitingChildren(platform: Platform, hostSessionID: string, parentAgentID: string): AgentRow[] {
    const waiting = this.db
      .prepare(
        `SELECT * FROM agent
         WHERE platform = ? AND host_parent_session_id = ? AND parent_agent_id IS NULL`,
      )
      .all(platform, hostSessionID) as AgentRow[]
    if (waiting.length === 0) return []
    this.db
      .prepare(
        `UPDATE agent SET parent_agent_id = ?
         WHERE platform = ? AND host_parent_session_id = ? AND parent_agent_id IS NULL`,
      )
      .run(parentAgentID, platform, hostSessionID)
    return waiting.map((r) => ({ ...r, parent_agent_id: parentAgentID }))
  }

  getAgent(id: string): AgentRow | undefined {
    return this.db.prepare("SELECT * FROM agent WHERE id = ?").get(id) as AgentRow | undefined
  }

  listAgents(opts: ListAgentsOptions): AgentRow[] {
    const where: string[] = []
    const params: unknown[] = []
    if (opts.directory !== undefined) { where.push("directory = ?"); params.push(opts.directory) }
    if (opts.platform !== undefined) { where.push("platform = ?"); params.push(opts.platform) }
    if (opts.kind !== undefined) { where.push("kind = ?"); params.push(opts.kind) }
    if (opts.origin !== undefined) { where.push("origin = ?"); params.push(opts.origin) }
    if (opts.presence !== undefined && opts.presence_cutoff !== undefined) {
      where.push(opts.presence === "online" ? "last_seen >= ?" : "last_seen < ?")
      params.push(opts.presence_cutoff)
    }
    if (opts.parent_agent_id !== undefined) { where.push("parent_agent_id = ?"); params.push(opts.parent_agent_id) }
    if (opts.cursor !== undefined) {
      const [lastSeen, id] = decodeCursor(opts.cursor)
      where.push("(last_seen < ? OR (last_seen = ? AND id < ?))")
      params.push(lastSeen, lastSeen, id)
    }
    const sql = `SELECT * FROM agent${where.length ? " WHERE " + where.join(" AND ") : ""}
                 ORDER BY last_seen DESC, id DESC LIMIT ?`
    params.push(opts.limit)
    return this.db.prepare(sql).all(...params) as AgentRow[]
  }

  appendEvent(e: NewEvent): EventRow {
    const info = this.db
      .prepare(
        `INSERT INTO event (id, type, actor, subject_kind, subject_id, payload, payload_hash, created_at)
         VALUES (@id, @type, @actor, @subject_kind, @subject_id, @payload, @payload_hash, @created_at)`,
      )
      .run({ ...e, payload: JSON.stringify(e.payload) })
    return { ...e, seq: Number(info.lastInsertRowid) }
  }

  listEvents(opts: ListEventsOptions): EventRow[] {
    const where = ["seq > ?"]
    const params: unknown[] = [opts.since]
    if (opts.type !== undefined) { where.push("type = ?"); params.push(opts.type) }
    if (opts.subject_id !== undefined) { where.push("subject_id = ?"); params.push(opts.subject_id) }
    params.push(opts.limit)
    const rows = this.db
      .prepare(`SELECT * FROM event WHERE ${where.join(" AND ")} ORDER BY seq ASC LIMIT ?`)
      .all(...params) as EventDbRow[]
    return rows.map((r) => ({ ...r, payload: JSON.parse(r.payload) as Record<string, unknown> }))
  }

  health(): boolean {
    return this.db.prepare("SELECT 1 AS ok").get() !== undefined
  }

  close(): void {
    this.db.close()
  }
}
