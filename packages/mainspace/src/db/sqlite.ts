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
  type DispatchRow,
  type EventRow,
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
  }

  insertDispatch(row: DispatchRow): void {
    this.db
      .prepare(
        `INSERT INTO dispatch (id, agent_id, sender, text, mode, idempotency_key, created_seq, created_at, delivered_at, delivered_via, acknowledged_at, ack_note)
         VALUES (@id, @agent_id, @sender, @text, @mode, @idempotency_key, @created_seq, @created_at, NULL, NULL, NULL, NULL)`,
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
