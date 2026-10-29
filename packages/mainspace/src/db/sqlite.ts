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
  type EventRow,
  type ListAgentsOptions,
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

  touchAgent(id: string, at: number, title?: string): void {
    this.db
      .prepare(
        `UPDATE agent
         SET last_seen = MAX(last_seen, ?), host_updated_at = MAX(host_updated_at, ?),
             first_online_at = COALESCE(first_online_at, ?), presence = 'online',
             title = COALESCE(?, title)
         WHERE id = ?`,
      )
      .run(at, at, at, title ?? null, id)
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
