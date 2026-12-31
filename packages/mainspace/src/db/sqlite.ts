import Database from "better-sqlite3"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import type { Platform } from "@masp/shared"
import type { ConflictRow, RuleCounter, SkillCounter, CiteRow, FtsHit, FtsRow, VectorHit, VectorRow, VectorText, LibraryScope, SourceRow, RuleRevisionRow, RuleRow, RuleState, SkillRevisionRow, SkillRevisionState, SkillRow, SkillSectionRow, SkillReportRow, SkillReportEntryRow, SkillReportView, SkillReportCounts } from "./library.js"

const SKILL_REVISION_COLUMNS = "id, skill_id, follows, description, front_matter, body, hash, source_host, source_path, author_agent, regression, state, created_at"
// Every column of a rule revision but its vector, which only search reads.
const RULE_REVISION_COLUMNS = "id, rule_id, title, keys, verify, enforce, settles, holds, body, hash, source_host, source_path, author_agent, state, confirmed_by, carried_by, created_at, confirmed_at"
import {
  PLAIN_CONTENT,
  UniqueViolation,
  decodeCursor,
  type CompactionRow,
  type ConsentBasis,
  type TypedCodeRow,
  type ContentCipher,
  type PlaintextBatch,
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
  type SubspaceWaitRow,
  type UsageConditionRow,
  type UsageRow,
  type UsageStateRow,
  type UsageWarningRow,
  type ConnectorHealthRow, type ConnectorSignInRow, type GlobalSecretRow, type GlobalSecretTakeRow, type PortSessionRow, type PortRouteRow, type PortJobRow, type PortJobState, type PortItemRow, type PortItemStateRow, type PortWakeRow, type PortDigestRow, type AgentTurnRow, type BoardUpdateRow,
  type ConnectorOwnerBlock,
  type ConnectorRevisionRow,
  type ConnectorRow,
  type ConnectorShareRow,
  type ConnectorToolsRow,
  type ConnectorUseRow,
  type HostEntryRow,
} from "./repository.js"

const here = dirname(fileURLToPath(import.meta.url))

type EventDbRow = Omit<EventRow, "payload"> & { payload: string }

const uniqueOr = (error: unknown): unknown => (error instanceof Error && /UNIQUE constraint failed/.test(error.message) ? new UniqueViolation(error.message) : error)

// Columns holding room content (LLD 09 §15): sealed on write, opened on read. `aad` binds each value to its row.
const SEALED: { table: string; column: string; key: string; aad: (r: Record<string, string>) => string }[] = [
  { table: "subspace_message", column: "text", key: "id", aad: r => `msg|${r.id}` },
  { table: "subspace_field", column: "value", key: "subspace_id, name", aad: r => `field|${r.subspace_id}|${r.name}` },
  { table: "dispatch", column: "text", key: "id", aad: r => `dsp|${r.id}` },
  { table: "subspace_invitation", column: "note", key: "id", aad: r => `inv-note|${r.id}` },
  { table: "subspace_invitation", column: "answer_note", key: "id", aad: r => `inv-answer|${r.id}` },
  { table: "subspace_request", column: "note", key: "id", aad: r => `req-note|${r.id}` },
  { table: "subspace_request", column: "reason", key: "id", aad: r => `req-reason|${r.id}` },
  { table: "subspace", column: "close_note", key: "id", aad: r => `close|${r.id}` },
  { table: "subspace_receipt", column: "result", key: "actor, operation, key", aad: r => `receipt|${r.actor}|${r.operation}|${r.key}` },
]

export class SqliteRepository implements Repository {
  private constructor(private readonly db: Database.Database, private readonly cipher: ContentCipher) {}

  // `cipher` seals room content at rest. Without it values are stored as given (unit tests only).
  static open(path: string, cipher: ContentCipher = PLAIN_CONTENT): SqliteRepository {
    const db = new Database(path, { timeout: 5_000 })
    db.pragma("journal_mode = WAL")
    db.pragma("foreign_keys = ON")
    return new SqliteRepository(db, cipher)
  }

  private seal(aad: string, v: string): string
  private seal(aad: string, v: string | null): string | null
  private seal(aad: string, v: string | null): string | null { return v === null ? null : this.cipher.seal(aad, v) }
  private unseal(aad: string, v: string): string
  private unseal(aad: string, v: string | null): string | null
  private unseal(aad: string, v: string | null): string | null { return v === null ? null : this.cipher.open(aad, v) }
  private msg = (r: MessageRow | undefined): MessageRow | undefined => r && { ...r, text: this.unseal(`msg|${r.id}`, r.text) }
  private dsp = (r: DispatchRow | undefined): DispatchRow | undefined => r && { ...r, text: this.unseal(`dsp|${r.id}`, r.text) }
  private inv = (r: InvitationRow | undefined): InvitationRow | undefined => r && { ...r, note: this.unseal(`inv-note|${r.id}`, r.note), answer_note: this.unseal(`inv-answer|${r.id}`, r.answer_note) }
  private req = (r: RequestRow | undefined): RequestRow | undefined => r && { ...r, note: this.unseal(`req-note|${r.id}`, r.note), reason: this.unseal(`req-reason|${r.id}`, r.reason) }
  private room = (r: SubspaceRow | undefined): SubspaceRow | undefined => r && { ...r, close_note: this.unseal(`close|${r.id}`, r.close_note) }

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
    // Only before schema v6, which replaces this index with subspace_secret_live_idx. Every start runs every step, and a
    // retained vault row that a newer put retired (taken_at still NULL) would violate it: the server could not restart.
    if (!(this.db.prepare(`PRAGMA table_info(subspace_secret)`).all() as { name: string }[]).some((c) => c.name === "retired_at")) {
      this.db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS subspace_secret_waiting_idx ON subspace_secret(subspace_id, name, for_member) WHERE taken_at IS NULL`)
    }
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
    this.migrateV6()
  }

  // Schema v6 (LLD 09): self-spaces, the retained vault, compaction markers and the consent basis. The retired
  // working_on line is cleared once (host metadata, not domain history; LLD 09 §16).
  private migrateV6(): void {
    const cols = (table: string) => new Set((this.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name))
    const room = cols("subspace")
    if (!room.has("kind")) this.db.exec(`ALTER TABLE subspace ADD COLUMN kind TEXT NOT NULL DEFAULT 'room'`)
    if (!room.has("self_agent_id")) this.db.exec(`ALTER TABLE subspace ADD COLUMN self_agent_id TEXT`)
    const secret = cols("subspace_secret")
    if (!secret.has("retained")) this.db.exec(`ALTER TABLE subspace_secret ADD COLUMN retained INTEGER NOT NULL DEFAULT 0`)
    if (!secret.has("retired_at")) this.db.exec(`ALTER TABLE subspace_secret ADD COLUMN retired_at INTEGER`)
    if (!secret.has("retired_by")) this.db.exec(`ALTER TABLE subspace_secret ADD COLUMN retired_by TEXT`)
    if (!cols("membership_consent").has("basis")) this.db.exec(`ALTER TABLE membership_consent ADD COLUMN basis TEXT NOT NULL DEFAULT 'native'`)
    const version = (this.db.prepare(`SELECT MAX(version) AS v FROM schema_version`).get() as { v: number }).v
    this.db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS subspace_self_idx ON subspace(self_agent_id) WHERE kind = 'self';
      DROP INDEX IF EXISTS subspace_secret_waiting_idx;
      CREATE UNIQUE INDEX IF NOT EXISTS subspace_secret_live_idx ON subspace_secret(subspace_id, name, for_member) WHERE taken_at IS NULL AND retired_at IS NULL;
      CREATE TABLE IF NOT EXISTS agent_compaction (
        id                    INTEGER PRIMARY KEY AUTOINCREMENT,
        agent_id              TEXT NOT NULL REFERENCES agent(id),
        source                TEXT NOT NULL,
        observed_at           INTEGER NOT NULL,
        recovery_delivered_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS agent_compaction_idx ON agent_compaction(agent_id, recovery_delivered_at);
    `)
    if (version < 6) this.db.exec(`UPDATE agent SET working_on = NULL, working_on_at = NULL WHERE working_on IS NOT NULL OR working_on_at IS NOT NULL`)
    this.db.exec(`UPDATE schema_version SET version = 6 WHERE version < 6`)
    this.migrateV7()
  }

  // Schema v7: the Agent's own title (masp_describe), kept apart from the host's session title so a host report never
  // overwrites it and the owner can be shown the Agent's words without the host's. Additive; no data rewritten.
  private migrateV7(): void {
    const have = new Set((this.db.prepare(`PRAGMA table_info(agent)`).all() as { name: string }[]).map((c) => c.name))
    if (!have.has("agent_title")) this.db.exec(`ALTER TABLE agent ADD COLUMN agent_title TEXT`)
    this.db.exec(`UPDATE schema_version SET version = 7 WHERE version < 7`)
    this.migrateV8()
  }

  // Schema v8 (LLD 11): the tokens each Agent consumed, per model and 10-minute bucket; the reading position and recent
  // requests per Agent; and the warnings. New tables only; counters only ever grow and nothing is deleted.
  private migrateV8(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS agent_usage (
        agent_id     TEXT NOT NULL REFERENCES agent(id),
        bucket       INTEGER NOT NULL,
        provider     TEXT NOT NULL,
        model        TEXT NOT NULL,
        requests     INTEGER NOT NULL,
        input        INTEGER NOT NULL,
        cache_write  INTEGER NOT NULL,
        cache_read   INTEGER NOT NULL,
        output       INTEGER NOT NULL,
        reasoning    INTEGER NOT NULL,
        PRIMARY KEY (agent_id, bucket, provider, model)
      );
      CREATE INDEX IF NOT EXISTS agent_usage_bucket_idx ON agent_usage(bucket);
      CREATE TABLE IF NOT EXISTS agent_usage_state (
        agent_id      TEXT PRIMARY KEY REFERENCES agent(id),
        cursor        INTEGER NOT NULL,
        first_at      INTEGER,
        last_at       INTEGER,
        last_context  INTEGER NOT NULL,
        peak_context  INTEGER NOT NULL,
        recent        TEXT NOT NULL,
        warned        TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS usage_warning (
        id           TEXT PRIMARY KEY,
        agent_id     TEXT NOT NULL REFERENCES agent(id),
        rule         TEXT NOT NULL,
        detail       TEXT NOT NULL,
        created_at   INTEGER NOT NULL,
        notified_at  INTEGER
      );
      CREATE INDEX IF NOT EXISTS usage_warning_agent_idx ON usage_warning(agent_id, created_at);
      CREATE INDEX IF NOT EXISTS usage_warning_created_idx ON usage_warning(created_at);
    `)
    this.db.exec(`UPDATE schema_version SET version = 8 WHERE version < 8`)
    this.migrateV9()
    this.migrateV10()
    this.migrateV11()
    this.migrateV12()
    this.migrateV13()
    this.migrateV14()
    this.migrateV15()
  }

  // Schema v15 (LLD 17 §7.8): what Agents report about the skills they were given. New tables only; rows are only added.
  private migrateV15(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS skill_report (
        id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES agent(id), space_key TEXT NOT NULL, platform TEXT, task TEXT, new_skill TEXT, created_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS skill_report_agent_idx ON skill_report(agent_id, created_at);
      CREATE INDEX IF NOT EXISTS skill_report_created_idx ON skill_report(created_at);
      CREATE TABLE IF NOT EXISTS skill_report_entry (
        report_id TEXT NOT NULL REFERENCES skill_report(id), idx INTEGER NOT NULL, skill_path TEXT NOT NULL, skill_id TEXT,
        read INTEGER NOT NULL, used TEXT NOT NULL CHECK (used IN ('yes', 'part', 'no')), why TEXT NOT NULL, update_needed INTEGER NOT NULL, evidence TEXT,
        PRIMARY KEY (report_id, idx));
      CREATE INDEX IF NOT EXISTS skill_report_entry_skill_idx ON skill_report_entry(skill_path);
      CREATE TABLE IF NOT EXISTS skill_report_link (
        report_id TEXT NOT NULL REFERENCES skill_report(id), revision_id TEXT NOT NULL REFERENCES skill_revision(id), created_at INTEGER NOT NULL,
        PRIMARY KEY (report_id, revision_id));
      UPDATE schema_version SET version = 15 WHERE version < 15;`)
  }

  // Schema v14 (LLD 17, common rules and skills; owner 2026-12-24). New tables only; nothing existing is altered.
  private migrateV14(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS rule (
        id TEXT PRIMARY KEY, scope TEXT NOT NULL CHECK (scope IN ('space', 'all')), space_key TEXT NOT NULL DEFAULT '', path TEXT NOT NULL,
        confirmed_revision TEXT, state TEXT NOT NULL CHECK (state IN ('active', 'blocked', 'retired')),
        delivered INTEGER NOT NULL DEFAULT 0, verified INTEGER NOT NULL DEFAULT 0, enforced INTEGER NOT NULL DEFAULT 0, misses INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE (scope, space_key, path));
      CREATE TABLE IF NOT EXISTS rule_revision (
        id TEXT PRIMARY KEY, rule_id TEXT NOT NULL REFERENCES rule(id), title TEXT NOT NULL, keys TEXT NOT NULL, verify TEXT,
        enforce INTEGER NOT NULL DEFAULT 0, settles TEXT, holds TEXT, body TEXT NOT NULL, hash TEXT NOT NULL,
        source_host TEXT, source_path TEXT, author_agent TEXT,
        state TEXT NOT NULL CHECK (state IN ('proposed', 'confirmed', 'superseded')), confirmed_by TEXT, carried_by TEXT,
        created_at INTEGER NOT NULL, confirmed_at INTEGER);
      CREATE INDEX IF NOT EXISTS rule_revision_rule_idx ON rule_revision(rule_id, state, created_at);
      CREATE TABLE IF NOT EXISTS skill (
        id TEXT PRIMARY KEY, scope TEXT NOT NULL CHECK (scope IN ('space', 'all')), space_key TEXT NOT NULL DEFAULT '', name TEXT NOT NULL,
        path TEXT NOT NULL, current_revision TEXT, state TEXT NOT NULL CHECK (state IN ('active', 'blocked', 'retired')),
        hinted INTEGER NOT NULL DEFAULT 0, read INTEGER NOT NULL DEFAULT 0, required_blocks INTEGER NOT NULL DEFAULT 0, misses INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE (scope, space_key, name));
      CREATE TABLE IF NOT EXISTS skill_revision (
        id TEXT PRIMARY KEY, skill_id TEXT NOT NULL REFERENCES skill(id), follows TEXT, description TEXT NOT NULL, front_matter TEXT NOT NULL,
        body TEXT NOT NULL, hash TEXT NOT NULL, manifest TEXT NOT NULL DEFAULT '[]', source_host TEXT, source_path TEXT, author_agent TEXT,
        update_rules TEXT NOT NULL DEFAULT '[]', regression TEXT,
        state TEXT NOT NULL CHECK (state IN ('current', 'superseded', 'failed', 'waiting', 'reverted')), created_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS skill_revision_skill_idx ON skill_revision(skill_id, state, created_at);
      CREATE TABLE IF NOT EXISTS skill_section (
        revision_id TEXT NOT NULL REFERENCES skill_revision(id), path TEXT NOT NULL, file TEXT NOT NULL DEFAULT 'SKILL.md', title TEXT NOT NULL,
        level INTEGER NOT NULL, summary TEXT NOT NULL, keys TEXT, derived TEXT NOT NULL DEFAULT '{}', required INTEGER NOT NULL DEFAULT 0,
        inject INTEGER NOT NULL DEFAULT 0, text TEXT NOT NULL, tokens INTEGER NOT NULL, unread INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (revision_id, path));
      CREATE TABLE IF NOT EXISTS registry_check (
        agent_id TEXT PRIMARY KEY, run INTEGER NOT NULL DEFAULT 0, found INTEGER NOT NULL DEFAULT 0, late INTEGER NOT NULL DEFAULT 0,
        skipped INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS skill_idea (
        scope TEXT NOT NULL CHECK (scope IN ('space', 'all')), space_key TEXT NOT NULL DEFAULT '', path TEXT NOT NULL, name TEXT NOT NULL,
        line TEXT NOT NULL, parent TEXT, formed TEXT NOT NULL CHECK (formed IN ('declared', 'source', 'name', 'meaning')),
        skills INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, PRIMARY KEY (scope, space_key, path));
      CREATE TABLE IF NOT EXISTS skill_place (
        skill_id TEXT NOT NULL REFERENCES skill(id), path TEXT NOT NULL, main INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (skill_id, path));
      CREATE TABLE IF NOT EXISTS registry_cite (
        from_kind TEXT NOT NULL CHECK (from_kind IN ('rule', 'skill')), from_revision TEXT NOT NULL, from_section TEXT NOT NULL DEFAULT '',
        to_kind TEXT NOT NULL CHECK (to_kind IN ('rule', 'skill', 'file')), to_path TEXT NOT NULL, to_id TEXT,
        state TEXT NOT NULL CHECK (state IN ('resolved', 'waiting', 'broken')), served INTEGER NOT NULL DEFAULT 0, followed INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (from_revision, from_section, to_kind, to_path));
      CREATE INDEX IF NOT EXISTS registry_cite_to_idx ON registry_cite(to_kind, to_id);
      CREATE TABLE IF NOT EXISTS registry_conflict (
        id TEXT PRIMARY KEY, a_kind TEXT NOT NULL, a_id TEXT NOT NULL, b_kind TEXT NOT NULL, b_id TEXT NOT NULL,
        found TEXT NOT NULL CHECK (found IN ('marked', 'met')), state TEXT NOT NULL CHECK (state IN ('open', 'asking', 'settled')),
        asker TEXT, asked_at INTEGER, settlement TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE (a_id, b_id));
      CREATE TABLE IF NOT EXISTS registry_source (
        kind TEXT NOT NULL CHECK (kind IN ('rule', 'skill')), entry_id TEXT NOT NULL, platform TEXT NOT NULL, path TEXT NOT NULL,
        hash TEXT NOT NULL, revision_id TEXT, seen_at INTEGER NOT NULL, absent_at INTEGER, PRIMARY KEY (kind, entry_id, platform, path));
      CREATE INDEX IF NOT EXISTS registry_source_hash_idx ON registry_source(kind, entry_id, hash);
      CREATE VIRTUAL TABLE IF NOT EXISTS registry_fts USING fts5(
        kind UNINDEXED, entry_id UNINDEXED, revision_id UNINDEXED, section UNINDEXED, path, title, keywords, summary, body, line UNINDEXED,
        tokenize = 'porter unicode61');
      CREATE TABLE IF NOT EXISTS registry_vector (
        kind TEXT NOT NULL CHECK (kind IN ('skill', 'section', 'rule')), entry_id TEXT NOT NULL, revision_id TEXT NOT NULL, section TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL, path TEXT NOT NULL, title TEXT NOT NULL, summary TEXT NOT NULL, vector BLOB NOT NULL,
        PRIMARY KEY (kind, revision_id, section, model));
      CREATE INDEX IF NOT EXISTS registry_vector_entry_idx ON registry_vector(kind, model, entry_id);
      UPDATE schema_version SET version = 14 WHERE version < 14;`)
  }

  // Schema v11 (LLD 15 §6.2): the connector catalog. New tables and two agent columns only; nothing rewritten.
  private migrateV11(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS connector (
        key                  TEXT PRIMARY KEY,
        name                 TEXT NOT NULL UNIQUE,
        identity             TEXT NOT NULL,
        origin               TEXT NOT NULL CHECK (origin IN ('host_user', 'host_project', 'repository')),
        category             TEXT NOT NULL,
        created_by_agent_id  TEXT REFERENCES agent(id),
        created_at           INTEGER NOT NULL,
        retired_at           INTEGER,
        retired_by           TEXT CHECK (retired_by IN ('owner', 'system')),
        owner_block          TEXT NOT NULL DEFAULT 'none' CHECK (owner_block IN ('none', 'off', 'retired')),
        owner_ceiling        TEXT
      );
      CREATE INDEX IF NOT EXISTS connector_identity_idx ON connector(identity);
      CREATE TABLE IF NOT EXISTS connector_revision (
        id                  TEXT PRIMARY KEY,
        connector_key       TEXT NOT NULL REFERENCES connector(key),
        revision            INTEGER NOT NULL,
        scope_kind          TEXT NOT NULL CHECK (scope_kind IN ('all', 'host', 'space')),
        scope_value         TEXT NOT NULL,
        state               TEXT NOT NULL CHECK (state IN ('on', 'off', 'withdrawn')),
        "by"                TEXT NOT NULL CHECK ("by" IN ('agent', 'owner')),
        definition          TEXT,
        identity            TEXT NOT NULL,
        source_hash         TEXT NOT NULL,
        target_hash         TEXT NOT NULL,
        version             TEXT NOT NULL,
        account_hash        TEXT NOT NULL,
        config_key          TEXT NOT NULL,
        source_platform     TEXT,
        source_file         TEXT,
        source_name         TEXT,
        pushed_by_agent_id  TEXT REFERENCES agent(id),
        via                 TEXT NOT NULL CHECK (via IN ('thread', 'port', 'owner', 'system')),
        created_at          INTEGER NOT NULL,
        superseded_at       INTEGER,
        UNIQUE (connector_key, revision)
      );
      -- One current Agent revision per connector, one current listing per (identity, config), one current override per set.
      CREATE UNIQUE INDEX IF NOT EXISTS connector_revision_agent_idx ON connector_revision(connector_key) WHERE superseded_at IS NULL AND "by" = 'agent';
      CREATE UNIQUE INDEX IF NOT EXISTS connector_revision_config_idx ON connector_revision(identity, config_key) WHERE superseded_at IS NULL AND "by" = 'agent';
      CREATE UNIQUE INDEX IF NOT EXISTS connector_revision_override_idx ON connector_revision(connector_key, scope_kind, scope_value) WHERE superseded_at IS NULL AND "by" = 'owner';
      CREATE TABLE IF NOT EXISTS sealed_value (
        fingerprint   TEXT PRIMARY KEY,
        ciphertext    TEXT NOT NULL,
        created_at    INTEGER NOT NULL,
        destroyed_at  INTEGER
      );
      CREATE TABLE IF NOT EXISTS connector_slot (
        connector_key  TEXT NOT NULL REFERENCES connector(key),
        revision       INTEGER NOT NULL,
        slot           TEXT NOT NULL,
        fingerprint    TEXT NOT NULL REFERENCES sealed_value(fingerprint),
        PRIMARY KEY (connector_key, revision, slot)
      );
      CREATE INDEX IF NOT EXISTS connector_slot_fingerprint_idx ON connector_slot(fingerprint);
      CREATE TABLE IF NOT EXISTS connector_token (
        connector_key   TEXT PRIMARY KEY REFERENCES connector(key),
        ciphertext      TEXT NOT NULL,
        issued_for_url  TEXT NOT NULL,
        expires_at      INTEGER,
        updated_at      INTEGER NOT NULL
      );
      -- §6.6: the sign-in MainSpace owns for one connector URL, sealed whole. (connector_token above is not used.)
      CREATE TABLE IF NOT EXISTS connector_signin (
        url         TEXT PRIMARY KEY,
        state       TEXT NOT NULL CHECK (state IN ('signed_in', 'needs_sign_in')),
        ciphertext  TEXT NOT NULL,
        updated_at  INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS connector_tools (
        connector_key  TEXT PRIMARY KEY REFERENCES connector(key),
        revision       INTEGER NOT NULL,
        tools_hash     TEXT NOT NULL,
        tools          TEXT NOT NULL,
        groups         TEXT,
        listed_at      INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS connector_use (
        connector_key   TEXT NOT NULL REFERENCES connector(key),
        tool            TEXT NOT NULL,
        agent_id        TEXT NOT NULL REFERENCES agent(id),
        day             INTEGER NOT NULL,
        calls           INTEGER NOT NULL DEFAULT 0,
        connect_errors  INTEGER NOT NULL DEFAULT 0,
        tool_errors     INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (connector_key, tool, agent_id, day)
      );
      CREATE TABLE IF NOT EXISTS connector_health (
        connector_key              TEXT PRIMARY KEY REFERENCES connector(key),
        revision                   INTEGER NOT NULL,
        connect_failures_in_a_row  INTEGER NOT NULL,
        last_ok_at                 INTEGER,
        last_auth_refused_at       INTEGER
      );
      CREATE TABLE IF NOT EXISTS connector_share (
        id           TEXT PRIMARY KEY,
        agent_id     TEXT REFERENCES agent(id),
        platform     TEXT NOT NULL,
        via          TEXT NOT NULL,
        name         TEXT NOT NULL,
        scope_kind   TEXT NOT NULL,
        scope_value  TEXT NOT NULL,
        config_key   TEXT,
        action       TEXT NOT NULL CHECK (action IN ('share', 'update', 'widen', 'withdraw')),
        result       TEXT NOT NULL,
        created_at   INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS connector_share_time_idx ON connector_share(created_at);
      CREATE INDEX IF NOT EXISTS connector_share_agent_idx ON connector_share(agent_id, created_at);
      CREATE TABLE IF NOT EXISTS host_entry_seen (
        platform         TEXT NOT NULL,
        file             TEXT NOT NULL,
        name             TEXT NOT NULL,
        definition_hash  TEXT NOT NULL,
        accepted         INTEGER NOT NULL,
        first_seen_at    INTEGER NOT NULL,
        last_seen_at     INTEGER NOT NULL,
        PRIMARY KEY (platform, file, name, definition_hash)
      );
      -- D16: the restrictions the user set. None by default; one is cleared, never deleted.
      CREATE TABLE IF NOT EXISTS connector_restriction (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        connector   TEXT,
        tool        TEXT,
        platform    TEXT,
        space       TEXT,
        created_at  INTEGER NOT NULL,
        cleared_at  INTEGER
      );
      UPDATE schema_version SET version = 11 WHERE version < 11;
    `)
    const have = new Set((this.db.prepare(`PRAGMA table_info(agent)`).all() as { name: string }[]).map((c) => c.name))
    // §6.11: what the Agent was last told of (connector name to revision) and its adapter's tool-contract version.
    if (!have.has("tools_seen")) this.db.exec(`ALTER TABLE agent ADD COLUMN tools_seen TEXT`)
    if (!have.has("tools_contract")) this.db.exec(`ALTER TABLE agent ADD COLUMN tools_contract INTEGER`)
  }

  // Schema v12 (LLD 15 §9.5, global secrets; owner 2026-12-10: built before LLD 16, which moves to v13). Two new tables;
  // nothing rewritten. The value is the `sealed_value` row of the fingerprint, shared with any connector that uses it.
  private migrateV12(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS global_secret (
        id                  TEXT PRIMARY KEY,
        name                TEXT NOT NULL,
        fingerprint         TEXT NOT NULL,
        revision            INTEGER NOT NULL,
        pushed_by_agent_id  TEXT NOT NULL REFERENCES agent(id),
        via                 TEXT NOT NULL CHECK (via IN ('thread', 'port')),
        created_at          INTEGER NOT NULL,
        superseded_at       INTEGER,
        retired_at          INTEGER,
        UNIQUE (name, revision)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS global_secret_name_idx ON global_secret(name) WHERE superseded_at IS NULL AND retired_at IS NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS global_secret_fingerprint_idx ON global_secret(fingerprint) WHERE superseded_at IS NULL AND retired_at IS NULL;
      CREATE INDEX IF NOT EXISTS global_secret_time_idx ON global_secret(created_at);
      CREATE TABLE IF NOT EXISTS global_secret_take (
        secret_id   TEXT NOT NULL REFERENCES global_secret(id),
        agent_id    TEXT NOT NULL REFERENCES agent(id),
        first_at    INTEGER NOT NULL,
        last_at     INTEGER NOT NULL,
        count       INTEGER NOT NULL,
        PRIMARY KEY (secret_id, agent_id)
      );
      UPDATE schema_version SET version = 12 WHERE version < 12;
    `)
  }

  insertConnector(row: ConnectorRow): void {
    try {
      this.db.prepare(`INSERT INTO connector (key, name, identity, origin, category, created_by_agent_id, created_at, retired_at, retired_by, owner_block, owner_ceiling) VALUES (@key, @name, @identity, @origin, @category, @created_by_agent_id, @created_at, @retired_at, @retired_by, @owner_block, @owner_ceiling)`).run(row)
    } catch (error) { throw uniqueOr(error) }
  }
  getConnector(key: string): ConnectorRow | undefined { return this.db.prepare(`SELECT * FROM connector WHERE key = ?`).get(key) as ConnectorRow | undefined }
  getConnectorByName(name: string): ConnectorRow | undefined { return this.db.prepare(`SELECT * FROM connector WHERE name = ?`).get(name) as ConnectorRow | undefined }
  listConnectors(): ConnectorRow[] { return this.db.prepare(`SELECT * FROM connector ORDER BY created_at, key`).all() as ConnectorRow[] }
  patchConnector(key: string, patch: { owner_block?: ConnectorOwnerBlock; owner_ceiling?: string | null; category?: string }): void {
    if (patch.owner_block !== undefined) this.db.prepare(`UPDATE connector SET owner_block = ? WHERE key = ?`).run(patch.owner_block, key)
    if (patch.owner_ceiling !== undefined) this.db.prepare(`UPDATE connector SET owner_ceiling = ? WHERE key = ?`).run(patch.owner_ceiling, key)
    if (patch.category !== undefined) this.db.prepare(`UPDATE connector SET category = ? WHERE key = ?`).run(patch.category, key)
  }
  retireConnector(key: string, by: "owner" | "system", at: number): boolean {
    return this.db.prepare(`UPDATE connector SET retired_at = ?, retired_by = ? WHERE key = ? AND retired_at IS NULL`).run(at, by, key).changes === 1
  }
  insertConnectorRevision(row: ConnectorRevisionRow): void {
    try {
      this.db.prepare(`INSERT INTO connector_revision (id, connector_key, revision, scope_kind, scope_value, state, "by", definition, identity, source_hash, target_hash, version, account_hash, config_key, source_platform, source_file, source_name, pushed_by_agent_id, via, created_at, superseded_at)
        VALUES (@id, @connector_key, @revision, @scope_kind, @scope_value, @state, @by, @definition, @identity, @source_hash, @target_hash, @version, @account_hash, @config_key, @source_platform, @source_file, @source_name, @pushed_by_agent_id, @via, @created_at, @superseded_at)`).run(row)
    } catch (error) { throw uniqueOr(error) }
  }
  currentConnectorRevisions(connectorKey?: string): ConnectorRevisionRow[] {
    return (connectorKey === undefined
      ? this.db.prepare(`SELECT * FROM connector_revision WHERE superseded_at IS NULL ORDER BY created_at, id`).all()
      : this.db.prepare(`SELECT * FROM connector_revision WHERE superseded_at IS NULL AND connector_key = ? ORDER BY created_at, id`).all(connectorKey)) as ConnectorRevisionRow[]
  }
  listConnectorRevisions(connectorKey: string): ConnectorRevisionRow[] {
    return this.db.prepare(`SELECT * FROM connector_revision WHERE connector_key = ? ORDER BY revision`).all(connectorKey) as ConnectorRevisionRow[]
  }
  supersedeConnectorRevision(id: string, at: number): boolean {
    return this.db.prepare(`UPDATE connector_revision SET superseded_at = ? WHERE id = ? AND superseded_at IS NULL`).run(at, id).changes === 1
  }
  putSealedValue(fingerprint: string, ciphertext: string, at: number): void {
    // One sealed copy per value. A value destroyed earlier and shared again is stored anew.
    this.db.prepare(`INSERT INTO sealed_value (fingerprint, ciphertext, created_at, destroyed_at) VALUES (?, ?, ?, NULL)
      ON CONFLICT(fingerprint) DO UPDATE SET ciphertext = excluded.ciphertext, created_at = excluded.created_at, destroyed_at = NULL WHERE sealed_value.destroyed_at IS NOT NULL`).run(fingerprint, ciphertext, at)
  }
  getSealedValue(fingerprint: string): string | undefined {
    return (this.db.prepare(`SELECT ciphertext FROM sealed_value WHERE fingerprint = ? AND destroyed_at IS NULL`).get(fingerprint) as { ciphertext: string } | undefined)?.ciphertext
  }
  destroyUnusedSealedValues(at: number): number {
    // The ciphertext is overwritten, the row is kept: destruction of a credential, not deletion of history. A value stays
    // while any revision that can still be restored (its connector not retired) or a current global secret refers to it.
    return this.db.prepare(`UPDATE sealed_value SET ciphertext = '', destroyed_at = ? WHERE destroyed_at IS NULL AND fingerprint NOT IN (
      SELECT s.fingerprint FROM connector_slot s JOIN connector c ON c.key = s.connector_key WHERE c.retired_at IS NULL)
      AND fingerprint NOT IN (SELECT fingerprint FROM global_secret WHERE superseded_at IS NULL AND retired_at IS NULL)`).run(at).changes
  }
  insertConnectorSlots(connectorKey: string, revision: number, slots: Record<string, string>): void {
    const insert = this.db.prepare(`INSERT INTO connector_slot (connector_key, revision, slot, fingerprint) VALUES (?, ?, ?, ?)`)
    for (const [slot, fingerprint] of Object.entries(slots)) insert.run(connectorKey, revision, slot, fingerprint)
  }
  listConnectorSlots(connectorKey: string, revision: number): Record<string, string> {
    const rows = this.db.prepare(`SELECT slot, fingerprint FROM connector_slot WHERE connector_key = ? AND revision = ? ORDER BY slot`).all(connectorKey, revision) as { slot: string; fingerprint: string }[]
    return Object.fromEntries(rows.map((r) => [r.slot, r.fingerprint]))
  }
  putConnectorTools(row: ConnectorToolsRow): void {
    this.db.prepare(`INSERT INTO connector_tools (connector_key, revision, tools_hash, tools, groups, listed_at) VALUES (@connector_key, @revision, @tools_hash, @tools, @groups, @listed_at)
      ON CONFLICT(connector_key) DO UPDATE SET revision = excluded.revision, tools_hash = excluded.tools_hash, tools = excluded.tools, groups = excluded.groups, listed_at = excluded.listed_at`).run(row)
  }
  getConnectorTools(connectorKey: string): ConnectorToolsRow | undefined {
    return this.db.prepare(`SELECT * FROM connector_tools WHERE connector_key = ?`).get(connectorKey) as ConnectorToolsRow | undefined
  }
  addConnectorUse(connectorKey: string, tool: string, agentID: string, day: number, add: { calls?: number; connect_errors?: number; tool_errors?: number }): void {
    this.db.prepare(`INSERT INTO connector_use (connector_key, tool, agent_id, day, calls, connect_errors, tool_errors) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(connector_key, tool, agent_id, day) DO UPDATE SET calls = calls + excluded.calls, connect_errors = connect_errors + excluded.connect_errors, tool_errors = tool_errors + excluded.tool_errors`)
      .run(connectorKey, tool, agentID, day, add.calls ?? 0, add.connect_errors ?? 0, add.tool_errors ?? 0)
  }
  connectorUseSince(connectorKey: string, day: number): ConnectorUseRow[] {
    return this.db.prepare(`SELECT connector_key, tool, agent_id, SUM(calls) AS calls FROM connector_use WHERE connector_key = ? AND day >= ? GROUP BY tool, agent_id HAVING SUM(calls) > 0 ORDER BY tool, agent_id`).all(connectorKey, day) as ConnectorUseRow[]
  }
  getConnectorSignIn(url: string): ConnectorSignInRow | undefined {
    return this.db.prepare(`SELECT * FROM connector_signin WHERE url = ?`).get(url) as ConnectorSignInRow | undefined
  }
  // LLD 16: the MASP Port. Additive.
  private migrateV13(): void {
    const cols = (t: string) => new Set((this.db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map(c => c.name))
    const msg = cols("subspace_message")
    if (!msg.has("via")) this.db.exec(`ALTER TABLE subspace_message ADD COLUMN via TEXT`)
    if (!msg.has("status_item")) this.db.exec(`ALTER TABLE subspace_message ADD COLUMN status_item TEXT`)
    if (!msg.has("wake")) this.db.exec(`ALTER TABLE subspace_message ADD COLUMN wake INTEGER`)
    if (!cols("agent").has("session_ended_at")) this.db.exec(`ALTER TABLE agent ADD COLUMN session_ended_at INTEGER`)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS port_job (
        id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES agent(id), subspace_ids TEXT NOT NULL,
        asked_by TEXT NOT NULL CHECK (asked_by IN ('agent', 'thread', 'sweep')), mode TEXT NOT NULL CHECK (mode IN ('brief', 'fork')),
        state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'answered', 'deferred', 'noted', 'failed', 'expired')),
        reason TEXT, questions TEXT NOT NULL, input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0,
        attempts INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER);
      CREATE INDEX IF NOT EXISTS port_job_agent_idx ON port_job(agent_id, created_at);
      CREATE INDEX IF NOT EXISTS port_job_state_idx ON port_job(state, created_at);
      CREATE TABLE IF NOT EXISTS port_route (
        dispatch_id TEXT PRIMARY KEY REFERENCES dispatch(id), agent_id TEXT NOT NULL REFERENCES agent(id), job_id TEXT REFERENCES port_job(id),
        route TEXT NOT NULL CHECK (route IN ('port', 'sweep')), message_id TEXT, explicit INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS port_route_message_idx ON port_route(message_id, agent_id);
      CREATE TABLE IF NOT EXISTS port_session (
        id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES agent(id), job_id TEXT NOT NULL REFERENCES port_job(id),
        key_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, ended_at INTEGER);
      CREATE TABLE IF NOT EXISTS port_item (
        id TEXT PRIMARY KEY, no INTEGER NOT NULL, agent_id TEXT NOT NULL REFERENCES agent(id), job_id TEXT REFERENCES port_job(id),
        from_agent TEXT NOT NULL, subspace_id TEXT NOT NULL REFERENCES subspace(id), message_ids TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('answer', 'decide', 'do', 'review')), need TEXT NOT NULL, port_gave TEXT, due INTEGER,
        state TEXT NOT NULL CHECK (state IN ('open', 'ordered', 'in_progress', 'replied', 'expired')), order_no INTEGER,
        explicit INTEGER NOT NULL DEFAULT 1, reply_message_id TEXT, status_seq INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, ordered_at INTEGER, UNIQUE (agent_id, no));
      CREATE INDEX IF NOT EXISTS port_item_agent_idx ON port_item(agent_id, state);
      CREATE INDEX IF NOT EXISTS port_item_from_idx ON port_item(from_agent, state);
      CREATE TABLE IF NOT EXISTS port_wake (
        id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES agent(id), order_no INTEGER NOT NULL,
        how TEXT NOT NULL CHECK (how IN ('idle', 'resume', 'none')), cache TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'done', 'failed', 'held')), reason TEXT, text TEXT NOT NULL,
        created_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER);
      CREATE INDEX IF NOT EXISTS port_wake_agent_idx ON port_wake(agent_id, created_at);
      CREATE TABLE IF NOT EXISTS port_digest (
        id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES agent(id), job_id TEXT, line TEXT NOT NULL,
        created_at INTEGER NOT NULL, delivered_at INTEGER);
      CREATE INDEX IF NOT EXISTS port_digest_agent_idx ON port_digest(agent_id, delivered_at);
      CREATE TABLE IF NOT EXISTS agent_turn (
        agent_id TEXT PRIMARY KEY REFERENCES agent(id), started_at INTEGER, ended_at INTEGER, steps INTEGER NOT NULL DEFAULT 0,
        work_steps INTEGER NOT NULL DEFAULT 0, paths TEXT NOT NULL DEFAULT '[]', last_kind TEXT, doing TEXT, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS board_update (
        subspace_id TEXT NOT NULL REFERENCES subspace(id), agent_id TEXT NOT NULL REFERENCES agent(id),
        source TEXT NOT NULL CHECK (source IN ('auto', 'agent', 'port')), body TEXT NOT NULL, updated_at INTEGER NOT NULL,
        PRIMARY KEY (subspace_id, agent_id, source));
      CREATE UNIQUE INDEX IF NOT EXISTS subspace_board_idx ON subspace(space_key) WHERE kind = 'board';
      CREATE INDEX IF NOT EXISTS subspace_message_status_idx ON subspace_message(subspace_id, status_item) WHERE status_item IS NOT NULL;
      UPDATE schema_version SET version = 13 WHERE version < 13;`)
    // LLD 16 §7.6 (owner, 2026-12-16): the asker limit. Added to v13 before its release; additive.
    if (!cols("port_item").has("severe")) this.db.exec(`ALTER TABLE port_item ADD COLUMN severe INTEGER NOT NULL DEFAULT 0`)
    if (!cols("port_wake").has("askers")) this.db.exec(`ALTER TABLE port_wake ADD COLUMN askers TEXT NOT NULL DEFAULT '[]'`)
  }

  insertPortRoute(row: PortRouteRow): void {
    this.db.prepare(`INSERT OR IGNORE INTO port_route (dispatch_id, agent_id, job_id, route, message_id, explicit, created_at) VALUES (@dispatch_id, @agent_id, @job_id, @route, @message_id, @explicit, @created_at)`).run(row)
  }
  getPortRoute(dispatchID: string): PortRouteRow | undefined { return this.db.prepare(`SELECT * FROM port_route WHERE dispatch_id = ?`).get(dispatchID) as PortRouteRow | undefined }
  findPortRoute(messageID: string, agentID: string): PortRouteRow | undefined {
    return this.db.prepare(`SELECT * FROM port_route WHERE message_id = ? AND agent_id = ?`).get(messageID, agentID) as PortRouteRow | undefined
  }
  insertPortSession(row: PortSessionRow): void {
    this.db.prepare(`INSERT INTO port_session (id, agent_id, job_id, key_hash, created_at, ended_at) VALUES (@id, @agent_id, @job_id, @key_hash, @created_at, @ended_at)`).run(row)
  }
  findPortSession(keyHash: string): PortSessionRow | undefined {
    return this.db.prepare(`SELECT * FROM port_session WHERE key_hash = ?`).get(keyHash) as PortSessionRow | undefined
  }
  endPortSessions(jobID: string, at: number): void {
    this.db.prepare(`UPDATE port_session SET ended_at = ? WHERE job_id = ? AND ended_at IS NULL`).run(at, jobID)
  }
  private job = (r: PortJobRow | undefined): PortJobRow | undefined => r && { ...r, questions: this.unseal(`pjb|${r.id}`, r.questions) }
  insertPortJob(row: PortJobRow): void {
    this.db.prepare(`INSERT INTO port_job (id, agent_id, subspace_ids, asked_by, mode, state, reason, questions, input_tokens, output_tokens, attempts, created_at, started_at, finished_at)
      VALUES (@id, @agent_id, @subspace_ids, @asked_by, @mode, @state, @reason, @questions, @input_tokens, @output_tokens, @attempts, @created_at, @started_at, @finished_at)`).run({ ...row, questions: this.seal(`pjb|${row.id}`, row.questions) })
  }
  getPortJob(id: string): PortJobRow | undefined { return this.job(this.db.prepare(`SELECT * FROM port_job WHERE id = ?`).get(id) as PortJobRow | undefined) }
  activePortJob(agentID: string): PortJobRow | undefined {
    return this.job(this.db.prepare(`SELECT * FROM port_job WHERE agent_id = ? AND state IN ('queued', 'running') ORDER BY created_at LIMIT 1`).get(agentID) as PortJobRow | undefined)
  }
  setPortJobQuestions(id: string, subspaceIDs: string, questions: string): void {
    this.db.prepare(`UPDATE port_job SET subspace_ids = ?, questions = ? WHERE id = ? AND state = 'queued'`).run(subspaceIDs, this.seal(`pjb|${id}`, questions), id)
  }
  listPortJobs(where: { state?: PortJobState; platform?: string; agent_id?: string; since?: number }, limit: number): PortJobRow[] {
    const cond: string[] = [], args: unknown[] = []
    if (where.state) { cond.push(`j.state = ?`); args.push(where.state) }
    if (where.platform) { cond.push(`a.platform = ?`); args.push(where.platform) }
    if (where.agent_id) { cond.push(`j.agent_id = ?`); args.push(where.agent_id) }
    if (where.since !== undefined) { cond.push(`j.created_at >= ?`); args.push(where.since) }
    return (this.db.prepare(`SELECT j.* FROM port_job j JOIN agent a ON a.id = j.agent_id${cond.length ? " WHERE " + cond.join(" AND ") : ""} ORDER BY j.created_at, j.id LIMIT ?`).all(...args, limit) as PortJobRow[]).map(r => this.job(r)!)
  }
  claimPortJob(id: string, at: number): boolean {
    return this.db.prepare(`UPDATE port_job SET state = 'running', started_at = ?, attempts = attempts + 1 WHERE id = ? AND state = 'queued'`).run(at, id).changes === 1
  }
  finishPortJob(id: string, from: PortJobState, state: PortJobState, reason: string | null, input: number, output: number, at: number): boolean {
    return this.db.prepare(`UPDATE port_job SET state = ?, reason = ?, input_tokens = input_tokens + ?, output_tokens = output_tokens + ?, finished_at = ? WHERE id = ? AND state = ?`).run(state, reason, input, output, at, id, from).changes === 1
  }
  requeuePortJob(id: string): boolean {
    return this.db.prepare(`UPDATE port_job SET state = 'queued', started_at = NULL WHERE id = ? AND state = 'running'`).run(id).changes === 1
  }
  countPortJobs(agentID: string, since: number): number {
    return (this.db.prepare(`SELECT COUNT(*) AS n FROM port_job WHERE agent_id = ? AND created_at >= ?`).get(agentID, since) as { n: number }).n
  }
  sumPortTokens(since: number): number {
    return (this.db.prepare(`SELECT COALESCE(SUM(input_tokens + output_tokens), 0) AS n FROM port_job WHERE created_at >= ?`).get(since) as { n: number }).n
  }
  private item = (r: PortItemRow | undefined): PortItemRow | undefined => r && { ...r, need: this.unseal(`pit-need|${r.id}`, r.need), port_gave: this.unseal(`pit-gave|${r.id}`, r.port_gave) }
  insertPortItem(row: PortItemRow): void {
    this.db.prepare(`INSERT INTO port_item (id, no, agent_id, job_id, from_agent, subspace_id, message_ids, kind, need, port_gave, due, state, order_no, explicit, severe, reply_message_id, status_seq, created_at, updated_at, ordered_at)
      VALUES (@id, @no, @agent_id, @job_id, @from_agent, @subspace_id, @message_ids, @kind, @need, @port_gave, @due, @state, @order_no, @explicit, @severe, @reply_message_id, @status_seq, @created_at, @updated_at, @ordered_at)`)
      .run({ ...row, need: this.seal(`pit-need|${row.id}`, row.need), port_gave: this.seal(`pit-gave|${row.id}`, row.port_gave) })
  }
  getPortItem(id: string): PortItemRow | undefined { return this.item(this.db.prepare(`SELECT * FROM port_item WHERE id = ?`).get(id) as PortItemRow | undefined) }
  nextPortItemNo(agentID: string): number {
    return (this.db.prepare(`SELECT COALESCE(MAX(no), 0) + 1 AS n FROM port_item WHERE agent_id = ?`).get(agentID) as { n: number }).n
  }
  listPortItems(where: { agent_id?: string; from_agent?: string; states?: PortItemStateRow[]; subspace_id?: string }, limit: number, newest = false): PortItemRow[] {
    const cond: string[] = [], args: unknown[] = []
    if (where.agent_id) { cond.push(`agent_id = ?`); args.push(where.agent_id) }
    if (where.from_agent) { cond.push(`from_agent = ?`); args.push(where.from_agent) }
    if (where.subspace_id) { cond.push(`subspace_id = ?`); args.push(where.subspace_id) }
    if (where.states?.length) { cond.push(`state IN (${where.states.map(() => "?").join(", ")})`); args.push(...where.states) }
    return (this.db.prepare(`SELECT * FROM port_item${cond.length ? " WHERE " + cond.join(" AND ") : ""} ORDER BY created_at ${newest ? "DESC" : "ASC"}, no ${newest ? "DESC" : "ASC"} LIMIT ?`).all(...args, limit) as PortItemRow[]).map(r => this.item(r)!)
  }
  movePortItem(id: string, from: PortItemStateRow[], to: PortItemStateRow, patch: { order_no?: number; reply_message_id?: string; ordered_at?: number }, at: number): boolean {
    return this.db.prepare(`UPDATE port_item SET state = ?, order_no = COALESCE(?, order_no), reply_message_id = COALESCE(?, reply_message_id), ordered_at = COALESCE(?, ordered_at), updated_at = ? WHERE id = ? AND state IN (${from.map(() => "?").join(", ")})`)
      .run(to, patch.order_no ?? null, patch.reply_message_id ?? null, patch.ordered_at ?? null, at, id, ...from).changes === 1
  }
  bumpPortItemStatus(id: string, seq: number): void { this.db.prepare(`UPDATE port_item SET status_seq = ? WHERE id = ?`).run(seq, id) }
  nextPortOrderNo(agentID: string): number {
    return (this.db.prepare(`SELECT COALESCE(MAX(order_no), 0) + 1 AS n FROM port_item WHERE agent_id = ?`).get(agentID) as { n: number }).n
  }
  private wake = (r: PortWakeRow | undefined): PortWakeRow | undefined => r && { ...r, text: this.unseal(`pwk|${r.id}`, r.text) }
  insertPortWake(row: PortWakeRow): void {
    this.db.prepare(`INSERT INTO port_wake (id, agent_id, order_no, how, cache, state, reason, text, created_at, started_at, finished_at, askers) VALUES (@id, @agent_id, @order_no, @how, @cache, @state, @reason, @text, @created_at, @started_at, @finished_at, @askers)`).run({ ...row, text: this.seal(`pwk|${row.id}`, row.text) })
  }
  getPortWake(id: string): PortWakeRow | undefined { return this.wake(this.db.prepare(`SELECT * FROM port_wake WHERE id = ?`).get(id) as PortWakeRow | undefined) }
  listPortWakes(where: { state?: PortWakeRow["state"]; platform?: string; agent_id?: string; how?: PortWakeRow["how"] }, limit: number, newest = false): PortWakeRow[] {
    const cond: string[] = [], args: unknown[] = []
    if (where.state) { cond.push(`w.state = ?`); args.push(where.state) }
    if (where.platform) { cond.push(`a.platform = ?`); args.push(where.platform) }
    if (where.agent_id) { cond.push(`w.agent_id = ?`); args.push(where.agent_id) }
    if (where.how) { cond.push(`w.how = ?`); args.push(where.how) }
    return (this.db.prepare(`SELECT w.* FROM port_wake w JOIN agent a ON a.id = w.agent_id${cond.length ? " WHERE " + cond.join(" AND ") : ""} ORDER BY w.created_at ${newest ? "DESC" : "ASC"}, w.id ${newest ? "DESC" : "ASC"} LIMIT ?`).all(...args, limit) as PortWakeRow[]).map(r => this.wake(r)!)
  }
  movePortWake(id: string, from: PortWakeRow["state"][], to: PortWakeRow["state"], reason: string | null, at: number): boolean {
    const stamp = to === "running" ? "started_at" : "finished_at"
    return this.db.prepare(`UPDATE port_wake SET state = ?, reason = COALESCE(?, reason), ${stamp} = ? WHERE id = ? AND state IN (${from.map(() => "?").join(", ")})`).run(to, reason, at, id, ...from).changes === 1
  }
  countPortWakes(agentID: string, since: number): number {
    return (this.db.prepare(`SELECT COUNT(*) AS n FROM port_wake WHERE agent_id = ? AND created_at >= ? AND how != 'none' AND state != 'held'`).get(agentID, since) as { n: number }).n
  }
  countPortWakesFor(agentID: string, asker: string, since: number): number {
    return (this.db.prepare(`SELECT COUNT(*) AS n FROM port_wake WHERE agent_id = ? AND created_at >= ? AND how != 'none' AND state != 'held' AND EXISTS (SELECT 1 FROM json_each(askers) WHERE value = ?)`).get(agentID, since, asker) as { n: number }).n
  }
  insertPortDigest(row: PortDigestRow): void {
    this.db.prepare(`INSERT INTO port_digest (id, agent_id, job_id, line, created_at, delivered_at) VALUES (@id, @agent_id, @job_id, @line, @created_at, @delivered_at)`).run({ ...row, line: this.seal(`pdg|${row.id}`, row.line) })
  }
  pendingPortDigests(agentID: string): PortDigestRow[] {
    return (this.db.prepare(`SELECT * FROM port_digest WHERE agent_id = ? AND delivered_at IS NULL ORDER BY created_at, id`).all(agentID) as PortDigestRow[]).map(r => ({ ...r, line: this.unseal(`pdg|${r.id}`, r.line) }))
  }
  markPortDigestsDelivered(agentID: string, at: number, ids?: string[]): number {
    if (ids) return ids.length === 0 ? 0 : this.db.prepare(`UPDATE port_digest SET delivered_at = ? WHERE agent_id = ? AND delivered_at IS NULL AND id IN (${ids.map(() => "?").join(", ")})`).run(at, agentID, ...ids).changes
    return this.db.prepare(`UPDATE port_digest SET delivered_at = ? WHERE agent_id = ? AND delivered_at IS NULL`).run(at, agentID).changes
  }
  reopenPortDigests(agentID: string, at: number): number {
    return this.db.prepare(`UPDATE port_digest SET delivered_at = NULL WHERE agent_id = ? AND delivered_at = ?`).run(agentID, at).changes
  }
  getAgentTurn(agentID: string): AgentTurnRow | undefined { return this.db.prepare(`SELECT * FROM agent_turn WHERE agent_id = ?`).get(agentID) as AgentTurnRow | undefined }
  putAgentTurn(row: AgentTurnRow): void {
    this.db.prepare(`INSERT INTO agent_turn (agent_id, started_at, ended_at, steps, work_steps, paths, last_kind, doing, updated_at) VALUES (@agent_id, @started_at, @ended_at, @steps, @work_steps, @paths, @last_kind, @doing, @updated_at)
      ON CONFLICT (agent_id) DO UPDATE SET started_at = excluded.started_at, ended_at = excluded.ended_at, steps = excluded.steps, work_steps = excluded.work_steps, paths = excluded.paths, last_kind = excluded.last_kind, doing = excluded.doing, updated_at = excluded.updated_at`).run(row)
  }
  setSessionEnded(agentID: string, at: number | null): void { this.db.prepare(`UPDATE agent SET session_ended_at = ? WHERE id = ?`).run(at, agentID) }
  getField(subspaceID: string, name: string): FieldRow | undefined {
    const f = this.db.prepare(`SELECT * FROM subspace_field WHERE subspace_id = ? AND name = ?`).get(subspaceID, name) as FieldRow | undefined
    return f && { ...f, value: this.unseal(`field|${f.subspace_id}|${f.name}`, f.value) }
  }
  findBoard(spaceKey: string): SubspaceRow | undefined {
    return this.room(this.db.prepare(`SELECT * FROM subspace WHERE kind = 'board' AND space_key = ?`).get(spaceKey) as SubspaceRow | undefined)
  }
  upsertBoardUpdate(row: BoardUpdateRow): void {
    this.db.prepare(`INSERT INTO board_update (subspace_id, agent_id, source, body, updated_at) VALUES (@subspace_id, @agent_id, @source, @body, @updated_at)
      ON CONFLICT (subspace_id, agent_id, source) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at`).run({ ...row, body: this.seal(`board|${row.subspace_id}|${row.agent_id}|${row.source}`, row.body) })
  }
  listBoardUpdates(subspaceID: string): BoardUpdateRow[] {
    return (this.db.prepare(`SELECT * FROM board_update WHERE subspace_id = ? ORDER BY updated_at DESC`).all(subspaceID) as BoardUpdateRow[]).map(r => ({ ...r, body: this.unseal(`board|${r.subspace_id}|${r.agent_id}|${r.source}`, r.body) }))
  }
  latestStatusSeqs(subspaceID: string): Set<number> {
    return new Set((this.db.prepare(`SELECT MAX(seq) AS seq FROM subspace_message WHERE subspace_id = ? AND status_item IS NOT NULL GROUP BY status_item`).all(subspaceID) as { seq: number }[]).map(r => r.seq))
  }

  insertGlobalSecret(row: GlobalSecretRow): void {
    try {
      this.db.prepare(`INSERT INTO global_secret (id, name, fingerprint, revision, pushed_by_agent_id, via, created_at, superseded_at, retired_at)
        VALUES (@id, @name, @fingerprint, @revision, @pushed_by_agent_id, @via, @created_at, @superseded_at, @retired_at)`).run(row)
    } catch (error) { throw uniqueOr(error) }
  }
  currentGlobalSecret(by: { name: string } | { fingerprint: string }): GlobalSecretRow | undefined {
    const [column, value] = "name" in by ? ["name", by.name] : ["fingerprint", by.fingerprint]
    return this.db.prepare(`SELECT * FROM global_secret WHERE ${column} = ? AND superseded_at IS NULL AND retired_at IS NULL`).get(value) as GlobalSecretRow | undefined
  }
  listGlobalSecrets(currentOnly: boolean): GlobalSecretRow[] {
    return this.db.prepare(`SELECT * FROM global_secret${currentOnly ? " WHERE superseded_at IS NULL AND retired_at IS NULL" : ""} ORDER BY name, revision`).all() as GlobalSecretRow[]
  }
  supersedeGlobalSecret(id: string, at: number): boolean {
    return this.db.prepare(`UPDATE global_secret SET superseded_at = ? WHERE id = ? AND superseded_at IS NULL AND retired_at IS NULL`).run(at, id).changes === 1
  }
  retireGlobalSecret(id: string, at: number): boolean {
    return this.db.prepare(`UPDATE global_secret SET retired_at = ? WHERE id = ? AND superseded_at IS NULL AND retired_at IS NULL`).run(at, id).changes === 1
  }
  recordGlobalTake(secretID: string, agentID: string, at: number): boolean {
    const first = this.db.prepare(`INSERT INTO global_secret_take (secret_id, agent_id, first_at, last_at, count) VALUES (?, ?, ?, ?, 1) ON CONFLICT(secret_id, agent_id) DO NOTHING`).run(secretID, agentID, at, at).changes === 1
    if (!first) this.db.prepare(`UPDATE global_secret_take SET count = count + 1, last_at = MAX(last_at, ?) WHERE secret_id = ? AND agent_id = ?`).run(at, secretID, agentID)
    return first
  }
  listGlobalTakes(secretID: string): GlobalSecretTakeRow[] {
    return this.db.prepare(`SELECT * FROM global_secret_take WHERE secret_id = ? ORDER BY first_at, agent_id`).all(secretID) as GlobalSecretTakeRow[]
  }
  countGlobalPushes(where: { agent_ids?: string[]; platform?: string }, since: number): number {
    const clauses = [`g.created_at >= ?`], args: unknown[] = [since]
    if (where.agent_ids) { clauses.push(`g.pushed_by_agent_id IN (${where.agent_ids.map(() => "?").join(", ") || "NULL"})`); args.push(...where.agent_ids) }
    if (where.platform) { clauses.push(`a.platform = ?`); args.push(where.platform) }
    return (this.db.prepare(`SELECT COUNT(*) AS n FROM global_secret g JOIN agent a ON a.id = g.pushed_by_agent_id WHERE ${clauses.join(" AND ")}`).get(...args) as { n: number }).n
  }
  putConnectorSignIn(row: ConnectorSignInRow): void {
    this.db.prepare(`INSERT INTO connector_signin (url, state, ciphertext, updated_at) VALUES (@url, @state, @ciphertext, @updated_at)
      ON CONFLICT(url) DO UPDATE SET state = excluded.state, ciphertext = excluded.ciphertext, updated_at = excluded.updated_at`).run(row)
  }
  getConnectorHealth(connectorKey: string): ConnectorHealthRow | undefined {
    return this.db.prepare(`SELECT * FROM connector_health WHERE connector_key = ?`).get(connectorKey) as ConnectorHealthRow | undefined
  }
  putConnectorHealth(row: ConnectorHealthRow): void {
    this.db.prepare(`INSERT INTO connector_health (connector_key, revision, connect_failures_in_a_row, last_ok_at, last_auth_refused_at) VALUES (@connector_key, @revision, @connect_failures_in_a_row, @last_ok_at, @last_auth_refused_at)
      ON CONFLICT(connector_key) DO UPDATE SET revision = excluded.revision, connect_failures_in_a_row = excluded.connect_failures_in_a_row, last_ok_at = excluded.last_ok_at, last_auth_refused_at = excluded.last_auth_refused_at`).run(row)
  }
  insertConnectorShare(row: ConnectorShareRow): void {
    this.db.prepare(`INSERT INTO connector_share (id, agent_id, platform, via, name, scope_kind, scope_value, config_key, action, result, created_at) VALUES (@id, @agent_id, @platform, @via, @name, @scope_kind, @scope_value, @config_key, @action, @result, @created_at)`).run(row)
  }
  listConnectorShares(since: number, limit: number): ConnectorShareRow[] {
    return this.db.prepare(`SELECT * FROM connector_share WHERE created_at >= ? ORDER BY created_at DESC, rowid DESC LIMIT ?`).all(since, limit) as ConnectorShareRow[]
  }
  countConnectorShares(where: { agent_ids?: string[]; platform?: string }, since: number): number {
    // Automatic shares at registration (via 'auto') are not the Agent's requests and do not count toward its limit.
    const clauses = [`created_at >= ?`, `result <> 'SHARE_LIMIT'`, `via <> 'auto'`], args: unknown[] = [since]
    if (where.agent_ids) { clauses.push(`agent_id IN (${where.agent_ids.map(() => "?").join(", ")})`); args.push(...where.agent_ids) }
    if (where.platform !== undefined) { clauses.push(`platform = ?`); args.push(where.platform) }
    return (this.db.prepare(`SELECT COUNT(*) AS n FROM connector_share WHERE ${clauses.join(" AND ")}`).get(...args) as { n: number }).n
  }
  seeHostEntry(row: Omit<HostEntryRow, "first_seen_at" | "last_seen_at">, at: number): void {
    this.db.prepare(`INSERT INTO host_entry_seen (platform, file, name, definition_hash, accepted, first_seen_at, last_seen_at) VALUES (@platform, @file, @name, @definition_hash, @accepted, @at, @at)
      ON CONFLICT(platform, file, name, definition_hash) DO UPDATE SET last_seen_at = MAX(last_seen_at, excluded.last_seen_at), accepted = excluded.accepted`).run({ ...row, at })
  }
  listHostEntries(where: { platform?: string; seen_at?: number }): HostEntryRow[] {
    const clauses: string[] = [], args: unknown[] = []
    if (where.platform !== undefined) { clauses.push(`platform = ?`); args.push(where.platform) }
    if (where.seen_at !== undefined) { clauses.push(`last_seen_at >= ?`); args.push(where.seen_at) }
    return this.db.prepare(`SELECT * FROM host_entry_seen${clauses.length ? " WHERE " + clauses.join(" AND ") : ""} ORDER BY platform, file, name, first_seen_at`).all(...args) as HostEntryRow[]
  }
  insertRestriction(r: { connector: string | null; tool: string | null; platform: string | null; space: string | null }, at: number): number {
    return Number(this.db.prepare(`INSERT INTO connector_restriction (connector, tool, platform, space, created_at, cleared_at) VALUES (?, ?, ?, ?, ?, NULL)`).run(r.connector, r.tool, r.platform, r.space, at).lastInsertRowid)
  }
  listRestrictions(): { id: number; connector: string | null; tool: string | null; platform: string | null; space: string | null; created_at: number }[] {
    return this.db.prepare(`SELECT id, connector, tool, platform, space, created_at FROM connector_restriction WHERE cleared_at IS NULL ORDER BY id`).all() as { id: number; connector: string | null; tool: string | null; platform: string | null; space: string | null; created_at: number }[]
  }
  clearRestriction(id: number, at: number): boolean {
    return this.db.prepare(`UPDATE connector_restriction SET cleared_at = ? WHERE id = ? AND cleared_at IS NULL`).run(at, id).changes === 1
  }
  getHostEntry(platform: string, file: string, name: string, definitionHash: string): HostEntryRow | undefined {
    return this.db.prepare(`SELECT * FROM host_entry_seen WHERE platform = ? AND file = ? AND name = ? AND definition_hash = ?`).get(platform, file, name, definitionHash) as HostEntryRow | undefined
  }

  // Schema v10 (LLD 14 §4.6): the typed confirmation codes. A code is issued and used once and never deleted.
  private migrateV10(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS typed_code (
        id          TEXT PRIMARY KEY,
        code        TEXT NOT NULL,
        approval_id TEXT NOT NULL REFERENCES action_approval(id),
        agent_id    TEXT NOT NULL REFERENCES agent(id),
        created_at  INTEGER NOT NULL,
        expires_at  INTEGER NOT NULL,
        used_at     INTEGER,
        notified_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS typed_code_agent_idx ON typed_code(agent_id, code);
      CREATE INDEX IF NOT EXISTS typed_code_approval_idx ON typed_code(approval_id);
      -- LLD 14 §13.4: a continuous room's pace: unattended turns in a row without progress, and since when it is paused.
      CREATE TABLE IF NOT EXISTS room_pace (
        subspace_id TEXT PRIMARY KEY REFERENCES subspace(id),
        quiet       INTEGER NOT NULL,
        paused_at   INTEGER
      );
      UPDATE schema_version SET version = 10 WHERE version < 10;
    `)
    // LLD 14 §13.4 (owner, 2026-11-23): when the owner Agent's user last let the room continue past the budget's hold.
    if (!(this.db.prepare(`PRAGMA table_info(room_pace)`).all() as { name: string }[]).some((c) => c.name === "budget_approved_at")) this.db.exec(`ALTER TABLE room_pace ADD COLUMN budget_approved_at INTEGER`)
  }

  getRoomPace(subspaceID: string): { quiet: number; paused_at: number | null; budget_approved_at: number | null } | undefined {
    return this.db.prepare(`SELECT quiet, paused_at, budget_approved_at FROM room_pace WHERE subspace_id = ?`).get(subspaceID) as { quiet: number; paused_at: number | null; budget_approved_at: number | null } | undefined
  }
  putRoomPace(subspaceID: string, pace: { quiet: number; paused_at: number | null; budget_approved_at?: number | null | undefined }): void {
    this.db.prepare(`INSERT INTO room_pace (subspace_id, quiet, paused_at, budget_approved_at) VALUES (?, ?, ?, ?) ON CONFLICT(subspace_id) DO UPDATE SET quiet = excluded.quiet, paused_at = excluded.paused_at,
      budget_approved_at = CASE WHEN excluded.budget_approved_at IS NULL THEN room_pace.budget_approved_at WHEN room_pace.budget_approved_at IS NULL THEN excluded.budget_approved_at ELSE MAX(room_pace.budget_approved_at, excluded.budget_approved_at) END`).run(subspaceID, pace.quiet, pace.paused_at, pace.budget_approved_at ?? null)
  }
  sumConditionTokens(agentID: string, condition: string, sinceBucket: number): number {
    return (this.db.prepare(`SELECT COALESCE(SUM(tokens), 0) AS n FROM usage_condition WHERE agent_id = ? AND condition = ? AND bucket >= ?`).get(agentID, condition, sinceBucket) as { n: number }).n
  }

  insertTypedCode(row: TypedCodeRow): void {
    this.db.prepare(`INSERT INTO typed_code (id, code, approval_id, agent_id, created_at, expires_at, used_at, notified_at) VALUES (@id, @code, @approval_id, @agent_id, @created_at, @expires_at, @used_at, @notified_at)`).run(row)
  }
  findTypedCodes(where: { agent_id?: string; approval_id?: string; open_at?: number; unnotified?: boolean }): TypedCodeRow[] {
    const clauses: string[] = [], args: unknown[] = []
    if (where.agent_id !== undefined) { clauses.push("agent_id = ?"); args.push(where.agent_id) }
    if (where.approval_id !== undefined) { clauses.push("approval_id = ?"); args.push(where.approval_id) }
    if (where.open_at !== undefined) { clauses.push("used_at IS NULL AND expires_at > ?"); args.push(where.open_at) }
    if (where.unnotified) clauses.push("notified_at IS NULL")
    return this.db.prepare(`SELECT * FROM typed_code${clauses.length ? " WHERE " + clauses.join(" AND ") : ""} ORDER BY created_at`).all(...args) as TypedCodeRow[]
  }
  useTypedCode(id: string, at: number): boolean {
    return this.db.prepare(`UPDATE typed_code SET used_at = ? WHERE id = ? AND used_at IS NULL`).run(at, id).changes === 1
  }
  markTypedCodeNotified(id: string, at: number): boolean {
    return this.db.prepare(`UPDATE typed_code SET notified_at = ? WHERE id = ? AND notified_at IS NULL`).run(at, id).changes === 1
  }

  // Schema v9 (LLD 12): the cache model's inputs and the optimization state per Agent, the condition counters, and the bound
  // of waiting in turn. Additive: new columns and tables only; nothing rewritten or deleted.
  private migrateV9(): void {
    const have = new Set((this.db.prepare(`PRAGMA table_info(agent_usage_state)`).all() as { name: string }[]).map((c) => c.name))
    if (!have.has("cache_ttl_s")) this.db.exec(`ALTER TABLE agent_usage_state ADD COLUMN cache_ttl_s INTEGER`)
    if (!have.has("context_window")) this.db.exec(`ALTER TABLE agent_usage_state ADD COLUMN context_window INTEGER`)
    if (!have.has("model")) this.db.exec(`ALTER TABLE agent_usage_state ADD COLUMN model TEXT`)
    if (!have.has("opt")) this.db.exec(`ALTER TABLE agent_usage_state ADD COLUMN opt TEXT NOT NULL DEFAULT '{}'`)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS usage_condition (
        agent_id  TEXT NOT NULL REFERENCES agent(id),
        bucket    INTEGER NOT NULL,
        condition TEXT NOT NULL,
        requests  INTEGER NOT NULL,
        tokens    INTEGER NOT NULL,
        PRIMARY KEY (agent_id, bucket, condition)
      );
      CREATE INDEX IF NOT EXISTS usage_condition_bucket_idx ON usage_condition(bucket);
      CREATE TABLE IF NOT EXISTS subspace_wait (
        subspace_id TEXT NOT NULL REFERENCES subspace(id),
        agent_id    TEXT NOT NULL REFERENCES agent(id),
        since       INTEGER NOT NULL,
        waited_s    INTEGER NOT NULL,
        reads       INTEGER NOT NULL,
        PRIMARY KEY (subspace_id, agent_id)
      );
      CREATE INDEX IF NOT EXISTS agent_usage_state_last_idx ON agent_usage_state(last_at);
      UPDATE schema_version SET version = 9 WHERE version < 9;
    `)
  }

  getUsageState(agentID: string): UsageStateRow | undefined {
    return this.db.prepare(`SELECT * FROM agent_usage_state WHERE agent_id = ?`).get(agentID) as UsageStateRow | undefined
  }
  putUsageState(row: UsageStateRow): void {
    this.db.prepare(`INSERT INTO agent_usage_state (agent_id, cursor, first_at, last_at, last_context, peak_context, recent, warned, cache_ttl_s, context_window, model, opt)
      VALUES (@agent_id, @cursor, @first_at, @last_at, @last_context, @peak_context, @recent, @warned, @cache_ttl_s, @context_window, @model, @opt)
      ON CONFLICT(agent_id) DO UPDATE SET cursor = excluded.cursor, first_at = excluded.first_at, last_at = excluded.last_at,
        last_context = excluded.last_context, peak_context = excluded.peak_context, recent = excluded.recent, warned = excluded.warned,
        cache_ttl_s = excluded.cache_ttl_s, context_window = excluded.context_window, model = excluded.model, opt = excluded.opt`)
      .run({ cache_ttl_s: null, context_window: null, model: null, opt: "{}", ...row })
  }
  addUsageCondition(row: UsageConditionRow): void {
    this.db.prepare(`INSERT INTO usage_condition (agent_id, bucket, condition, requests, tokens) VALUES (@agent_id, @bucket, @condition, @requests, @tokens)
      ON CONFLICT(agent_id, bucket, condition) DO UPDATE SET requests = requests + excluded.requests, tokens = tokens + excluded.tokens`).run(row)
  }
  listUsageConditions(opts: { from: number; to: number; agentIDs?: readonly string[] | undefined }): UsageConditionRow[] {
    const ids = opts.agentIDs
    if (ids && ids.length === 0) return []
    const where = ids ? ` AND agent_id IN (${ids.map(() => "?").join(", ")})` : ""
    return this.db.prepare(`SELECT * FROM usage_condition WHERE bucket >= ? AND bucket < ?${where} ORDER BY bucket`).all(opts.from, opts.to, ...(ids ?? [])) as UsageConditionRow[]
  }
  listUsageStatesSince(since: number): UsageStateRow[] {
    return this.db.prepare(`SELECT * FROM agent_usage_state WHERE last_at >= ?`).all(since) as UsageStateRow[]
  }
  maxContextWindow(platform: Platform, model: string): number | null {
    return (this.db.prepare(`SELECT MAX(s.context_window) AS w FROM agent_usage_state s JOIN agent a ON a.id = s.agent_id WHERE a.platform = ? AND s.model = ?`).get(platform, model) as { w: number | null }).w
  }
  getWait(subspaceID: string, agentID: string): SubspaceWaitRow | undefined {
    return this.db.prepare(`SELECT * FROM subspace_wait WHERE subspace_id = ? AND agent_id = ?`).get(subspaceID, agentID) as SubspaceWaitRow | undefined
  }
  putWait(row: SubspaceWaitRow): void {
    this.db.prepare(`INSERT INTO subspace_wait (subspace_id, agent_id, since, waited_s, reads) VALUES (@subspace_id, @agent_id, @since, @waited_s, @reads)
      ON CONFLICT(subspace_id, agent_id) DO UPDATE SET since = excluded.since, waited_s = excluded.waited_s, reads = excluded.reads`).run(row)
  }
  resetWaits(agentID: string, since: number): void {
    this.db.prepare(`UPDATE subspace_wait SET since = ?, waited_s = 0, reads = 0 WHERE agent_id = ? AND since < ?`).run(since, agentID, since)
  }
  listHeldRoomMessages(platform: Platform, before: number): { id: string; agent_id: string; subspace_id: string; ref: string | null; created_at: number }[] {
    // Only what the recipient could be given: a current member, with participation consent, of a room that is still open (the
    // same readability rule as DispatchService.pending), so a member who left, or never confirmed, is never announced.
    return this.db.prepare(`SELECT d.id AS id, d.agent_id AS agent_id, d.subspace_id AS subspace_id, d.ref AS ref, d.created_at AS created_at FROM dispatch d JOIN agent a ON a.id = d.agent_id
      JOIN subspace s ON s.id = d.subspace_id AND s.closed_at IS NULL
      JOIN subspace_member m ON m.subspace_id = d.subspace_id AND m.member = d.agent_id AND m.ended_at IS NULL
      JOIN membership_consent c ON c.subspace_id = d.subspace_id AND c.agent_id = d.agent_id AND c.generation = m.generation
      WHERE a.platform = ? AND d.kind = 'message' AND d.delivered_at IS NULL AND d.created_at < ? AND d.created_at >= ? ORDER BY d.created_at LIMIT 2000`).all(platform, before, before - 86_400_000) as { id: string; agent_id: string; subspace_id: string; ref: string | null; created_at: number }[]
  }
  addUsage(row: UsageRow): void {
    this.db.prepare(`INSERT INTO agent_usage (agent_id, bucket, provider, model, requests, input, cache_write, cache_read, output, reasoning)
      VALUES (@agent_id, @bucket, @provider, @model, @requests, @input, @cache_write, @cache_read, @output, @reasoning)
      ON CONFLICT(agent_id, bucket, provider, model) DO UPDATE SET requests = requests + excluded.requests, input = input + excluded.input,
        cache_write = cache_write + excluded.cache_write, cache_read = cache_read + excluded.cache_read, output = output + excluded.output,
        reasoning = reasoning + excluded.reasoning`).run(row)
  }
  listUsage(opts: { from: number; to: number; agentIDs?: readonly string[] | undefined }): UsageRow[] {
    const ids = opts.agentIDs
    if (ids && ids.length === 0) return []
    const where = ids ? ` AND agent_id IN (${ids.map(() => "?").join(", ")})` : ""
    return this.db.prepare(`SELECT * FROM agent_usage WHERE bucket >= ? AND bucket < ?${where} ORDER BY bucket`).all(opts.from, opts.to, ...(ids ?? [])) as UsageRow[]
  }
  listChildAgents(parentID: string): AgentRow[] {
    return this.db.prepare(`SELECT * FROM agent WHERE parent_agent_id = ? ORDER BY host_created_at, id`).all(parentID) as AgentRow[]
  }
  insertUsageWarning(row: UsageWarningRow): void {
    this.db.prepare(`INSERT INTO usage_warning (id, agent_id, rule, detail, created_at, notified_at) VALUES (@id, @agent_id, @rule, @detail, @created_at, @notified_at)`).run(row)
  }
  listUsageWarnings(opts: { agentID?: string | undefined; unnotified?: boolean | undefined; since?: number | undefined; limit: number }): UsageWarningRow[] {
    const where: string[] = [], args: (string | number)[] = []
    if (opts.agentID) { where.push("agent_id = ?"); args.push(opts.agentID) }
    if (opts.unnotified) where.push("notified_at IS NULL")
    if (opts.since !== undefined) { where.push("created_at >= ?"); args.push(opts.since) }
    return this.db.prepare(`SELECT * FROM usage_warning${where.length ? " WHERE " + where.join(" AND ") : ""} ORDER BY created_at DESC, id DESC LIMIT ?`).all(...args, opts.limit) as UsageWarningRow[]
  }
  usageStatus(platform: Platform, since: number): { active: number; reporting: number; last: number | null } {
    const counts = this.db.prepare(`SELECT COUNT(*) AS active, COALESCE(SUM(CASE WHEN s.last_at >= @since THEN 1 ELSE 0 END), 0) AS reporting FROM agent a LEFT JOIN agent_usage_state s ON s.agent_id = a.id WHERE a.platform = @platform AND a.last_seen >= @since`).get({ platform, since }) as { active: number; reporting: number }
    const last = this.db.prepare(`SELECT MAX(s.last_at) AS last FROM agent_usage_state s JOIN agent a ON a.id = s.agent_id WHERE a.platform = ?`).get(platform) as { last: number | null }
    return { active: counts.active, reporting: counts.reporting, last: last.last }
  }
  getUsageWarning(id: string): UsageWarningRow | undefined {
    return this.db.prepare(`SELECT * FROM usage_warning WHERE id = ?`).get(id) as UsageWarningRow | undefined
  }
  markUsageWarningNotified(id: string, at: number): boolean {
    return this.db.prepare(`UPDATE usage_warning SET notified_at = ? WHERE id = ? AND notified_at IS NULL`).run(at, id).changes === 1
  }

  findSelfSubspace(agentID: string): SubspaceRow | undefined {
    return this.room(this.db.prepare(`SELECT * FROM subspace WHERE kind = 'self' AND self_agent_id = ?`).get(agentID) as SubspaceRow | undefined)
  }
  findStoredVault(subspaceID: string, name: string): Omit<SecretRow, "ciphertext"> | undefined {
    return this.db.prepare(`SELECT id, subspace_id, name, for_member, put_by, put_at, taken_by, taken_at, retained, retired_at, retired_by FROM subspace_secret WHERE subspace_id = ? AND name = ? AND retained = 1 AND retired_at IS NULL ORDER BY put_at DESC LIMIT 1`).get(subspaceID, name) as Omit<SecretRow, "ciphertext"> | undefined
  }
  retireVault(id: string, by: string, at: number): boolean {
    return this.db.prepare(`UPDATE subspace_secret SET retired_at = ?, retired_by = ? WHERE id = ? AND retained = 1 AND retired_at IS NULL`).run(at, by, id).changes === 1
  }
  insertCompaction(agentID: string, source: string, at: number): number {
    return Number(this.db.prepare(`INSERT INTO agent_compaction (agent_id, source, observed_at) VALUES (?, ?, ?)`).run(agentID, source, at).lastInsertRowid)
  }
  pendingCompaction(agentID: string): CompactionRow | undefined {
    return this.db.prepare(`SELECT * FROM agent_compaction WHERE agent_id = ? AND recovery_delivered_at IS NULL ORDER BY id DESC LIMIT 1`).get(agentID) as CompactionRow | undefined
  }
  markRecoveryDelivered(id: number, at: number): boolean {
    return this.db.prepare(`UPDATE agent_compaction SET recovery_delivered_at = ? WHERE id = ? AND recovery_delivered_at IS NULL`).run(at, id).changes === 1
  }

  countPlaintext(): number {
    let n = 0
    for (const s of SEALED) {
      const rows = this.db.prepare(`SELECT ${s.column} AS v FROM ${s.table} WHERE ${s.column} IS NOT NULL`).all() as { v: string }[]
      n += rows.filter((r) => !this.cipher.isSealed(r.v)).length
    }
    return n
  }

  // One-time sealing of legacy plaintext (LLD 09 §15.6). Each UPDATE is conditional on the value being unchanged,
  // so a rerun skips what is already sealed. The caller owns the transaction and the ledger.
  sealPlaintext(limit: number): PlaintextBatch[] {
    const out: PlaintextBatch[] = []
    for (const s of SEALED) {
      const keys = s.key.split(", ")
      const rows = this.db.prepare(`SELECT ${s.key}, ${s.column} AS v FROM ${s.table} WHERE ${s.column} IS NOT NULL`).all() as (Record<string, string> & { v: string })[]
      let sealed = 0
      for (const r of rows) {
        if (sealed >= limit) break
        if (this.cipher.isSealed(r.v)) continue
        const where = keys.map((k) => `${k} = ?`).join(" AND ")
        const changed = this.db.prepare(`UPDATE ${s.table} SET ${s.column} = ? WHERE ${where} AND ${s.column} = ?`).run(this.cipher.seal(s.aad(r), r.v), ...keys.map((k) => r[k]), r.v).changes
        sealed += changed
      }
      if (sealed > 0) out.push({ table: `${s.table}.${s.column}`, sealed })
    }
    return out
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
  insertConsent(subspaceID: string, agentID: string, generation: number, approvalID: string, at: number, basis: ConsentBasis = "native"): void {
    this.db.prepare(`INSERT OR IGNORE INTO membership_consent (subspace_id, agent_id, generation, approval_id, created_at, basis) VALUES (?, ?, ?, ?, ?, ?)`).run(subspaceID, agentID, generation, approvalID, at, basis)
  }

  insertDispatch(row: DispatchRow): void {
    this.db
      .prepare(
        `INSERT INTO dispatch (id, agent_id, sender, text, mode, kind, subspace_id, ref, idempotency_key, created_seq, created_at, delivered_at, delivered_via, acknowledged_at, ack_note)
         VALUES (@id, @agent_id, @sender, @text, @mode, @kind, @subspace_id, @ref, @idempotency_key, @created_seq, @created_at, NULL, NULL, NULL, NULL)`,
      )
      .run({ ...row, text: this.seal(`dsp|${row.id}`, row.text) })
  }

  nextDispatchSeq(): number {
    const r = this.db.prepare(`SELECT COALESCE(MAX(created_seq), 0) + 1 AS n FROM dispatch`).get() as { n: number }
    return r.n
  }

  getDispatch(id: string): DispatchRow | undefined {
    return this.dsp(this.db.prepare(`SELECT * FROM dispatch WHERE id = ?`).get(id) as DispatchRow | undefined)
  }

  findDispatchByIdempotency(sender: string, key: string): DispatchRow | undefined {
    return this.dsp(this.db.prepare(`SELECT * FROM dispatch WHERE sender = ? AND idempotency_key = ?`).get(sender, key) as DispatchRow | undefined)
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
    const from = `FROM dispatch d JOIN agent a ON a.id = d.agent_id ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY d.created_seq ${order} LIMIT ?`
    params.push(opts.limit)
    const { accept } = opts
    if (!accept) return (this.db.prepare(`SELECT d.* ${from}`).all(...params) as DispatchRow[]).map((r) => this.dsp(r)!)
    // Decide from metadata first, then decrypt only the rows that are returned.
    const meta = this.db.prepare(`SELECT d.id, d.agent_id, d.subspace_id, d.kind, d.ref ${from}`).all(...params) as Parameters<typeof accept>[0][]
    const ids = meta.filter((r) => accept(r)).slice(0, opts.take ?? meta.length).map((r) => r.id)
    if (ids.length === 0) return []
    return (this.db.prepare(`SELECT * FROM dispatch WHERE id IN (${ids.map(() => "?").join(",")}) ORDER BY created_seq ${order}`).all(...ids) as DispatchRow[]).map((r) => this.dsp(r)!)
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
    const r = (this.db.prepare(`SELECT result FROM subspace_receipt WHERE actor = ? AND operation = ? AND key = ?`).get(actor, operation, key) as { result: string } | undefined)?.result
    return r === undefined ? undefined : this.unseal(`receipt|${actor}|${operation}|${key}`, r)
  }

  insertSubspaceReceipt(actor: string, operation: string, key: string, result: string): void {
    this.db.prepare(`INSERT INTO subspace_receipt (actor, operation, key, result) VALUES (?, ?, ?, ?)`).run(actor, operation, key, this.seal(`receipt|${actor}|${operation}|${key}`, result))
  }

  insertSubspace(row: SubspaceRow): void {
    this.db.prepare(`INSERT INTO subspace (id, purpose, created_by, space_key, created_at, closed_at, close_note, idempotency_key, kind, self_agent_id) VALUES (@id, @purpose, @created_by, @space_key, @created_at, NULL, NULL, @idempotency_key, @kind, @self_agent_id)`).run({ ...row, kind: row.kind ?? "room", self_agent_id: row.self_agent_id ?? null })
  }

  getSubspace(id: string): SubspaceRow | undefined {
    return this.room(this.db.prepare(`SELECT * FROM subspace WHERE id = ?`).get(id) as SubspaceRow | undefined)
  }

  findSubspaceByIdempotency(creator: string, key: string): SubspaceRow | undefined {
    return this.room(this.db.prepare(`SELECT * FROM subspace WHERE created_by = ? AND idempotency_key = ?`).get(creator, key) as SubspaceRow | undefined)
  }

  listSubspaces(opts: { state?: "open" | "closed" | undefined; member?: string | undefined; limit: number; cursor?: string | undefined }): SubspaceRow[] {
    const where: string[] = [`s.kind = 'room'`]
    const params: unknown[] = []
    if (opts.state === "open") where.push(`s.closed_at IS NULL`)
    else if (opts.state === "closed") where.push(`s.closed_at IS NOT NULL`)
    if (opts.member) { where.push(`EXISTS (SELECT 1 FROM subspace_member m WHERE m.subspace_id = s.id AND m.member = ? AND m.ended_at IS NULL)`); params.push(opts.member) }
    if (opts.cursor) { where.push(`s.id < ?`); params.push(opts.cursor) }
    params.push(opts.limit)
    return (this.db.prepare(`SELECT s.* FROM subspace s WHERE ${where.join(" AND ")} ORDER BY s.id DESC LIMIT ?`).all(...params) as SubspaceRow[]).map((r) => this.room(r)!)
  }

  closeSubspace(id: string, at: number, note: string | null): boolean {
    return this.db.prepare(`UPDATE subspace SET closed_at = ?, close_note = ? WHERE id = ? AND closed_at IS NULL`).run(at, this.seal(`close|${id}`, note), id).changes === 1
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
    this.db.prepare(`INSERT INTO subspace_message (id, subspace_id, seq, sender, kind, text, to_members, idempotency_key, created_at, via, status_item, wake) VALUES (@id, @subspace_id, @seq, @sender, @kind, @text, @to_members, @idempotency_key, @created_at, @via, @status_item, @wake)`).run({ ...row, via: row.via ?? null, status_item: row.status_item ?? null, wake: row.wake ?? null, text: this.seal(`msg|${row.id}`, row.text) })
  }

  nextMessageSeq(subspaceID: string): number {
    return (this.db.prepare(`SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM subspace_message WHERE subspace_id = ?`).get(subspaceID) as { n: number }).n
  }

  getMessage(id: string): MessageRow | undefined {
    return this.msg(this.db.prepare(`SELECT * FROM subspace_message WHERE id = ?`).get(id) as MessageRow | undefined)
  }

  listMessages(subspaceID: string, sinceSeq: number, limit: number, maxSeq?: number): MessageRow[] {
    return (this.db.prepare(`SELECT * FROM subspace_message WHERE subspace_id = ? AND seq > ? AND seq <= ? ORDER BY seq LIMIT ?`).all(subspaceID, sinceSeq, maxSeq ?? Number.MAX_SAFE_INTEGER, limit) as MessageRow[]).map((r) => this.msg(r)!)
  }

  countMessages(subspaceID: string, kind?: string): number {
    return (this.db.prepare(`SELECT COUNT(*) AS n FROM subspace_message WHERE subspace_id = ?${kind ? " AND kind = ?" : ""}`).get(...(kind ? [subspaceID, kind] : [subspaceID])) as { n: number }).n
  }

  latestMessages(subspaceID: string, kind: string, n: number, maxSeq?: number): MessageRow[] {
    return (this.db.prepare(`SELECT * FROM (SELECT * FROM subspace_message WHERE subspace_id = ? AND kind = ? AND seq <= ? ORDER BY seq DESC LIMIT ?) ORDER BY seq`).all(subspaceID, kind, maxSeq ?? Number.MAX_SAFE_INTEGER, n) as MessageRow[]).map((r) => this.msg(r)!)
  }

  findMessageByIdempotency(sender: string, key: string): MessageRow | undefined {
    return this.msg(this.db.prepare(`SELECT * FROM subspace_message WHERE sender = ? AND idempotency_key = ?`).get(sender, key) as MessageRow | undefined)
  }

  countRecentMessages(subspaceID: string, sender: string, since: number): number {
    return (this.db.prepare(`SELECT COUNT(*) AS n FROM subspace_message WHERE subspace_id = ? AND sender = ? AND kind = 'say' AND created_at >= ?`).get(subspaceID, sender, since) as { n: number }).n
  }

  countRoomSays(subspaceID: string, since: number, uptoSeq: number): number {
    return (this.db.prepare(`SELECT COUNT(*) AS n FROM subspace_message WHERE subspace_id = ? AND kind = 'say' AND created_at >= ? AND seq <= ?`).get(subspaceID, since, uptoSeq) as { n: number }).n
  }

  countJoinOffers(agentID: string, since: number, beforeSeq: number): number {
    return (this.db.prepare(`SELECT COUNT(*) AS n FROM dispatch WHERE agent_id = ? AND kind IN ('invitation', 'request') AND created_at >= ? AND created_seq < ?`).get(agentID, since, beforeSeq) as { n: number }).n
  }

  upsertField(row: FieldRow): void {
    this.db.prepare(`INSERT INTO subspace_field (subspace_id, name, type, value, set_by, set_at) VALUES (@subspace_id, @name, @type, @value, @set_by, @set_at)
      ON CONFLICT (subspace_id, name) DO UPDATE SET type = excluded.type, value = excluded.value, set_by = excluded.set_by, set_at = excluded.set_at`).run({ ...row, value: this.seal(`field|${row.subspace_id}|${row.name}`, row.value) })
  }

  listFields(subspaceID: string): FieldRow[] {
    return (this.db.prepare(`SELECT * FROM subspace_field WHERE subspace_id = ? ORDER BY name`).all(subspaceID) as FieldRow[]).map((f) => ({ ...f, value: this.unseal(`field|${f.subspace_id}|${f.name}`, f.value) }))
  }

  insertSecret(row: SecretRow): void {
    this.db.prepare(`INSERT INTO subspace_secret (id, subspace_id, name, for_member, put_by, ciphertext, put_at, taken_by, taken_at, retained) VALUES (@id, @subspace_id, @name, @for_member, @put_by, @ciphertext, @put_at, NULL, NULL, @retained)`).run({ ...row, retained: row.retained ?? 0 })
  }

  // The untaken secret under this name for this addressee, if any.
  findSecret(subspaceID: string, name: string, forMember: string): Omit<SecretRow, "ciphertext"> | undefined {
    return this.db.prepare(`SELECT id, subspace_id, name, for_member, put_by, put_at, taken_by, taken_at, retained, retired_at, retired_by FROM subspace_secret WHERE subspace_id = ? AND name = ? AND for_member = ? AND taken_at IS NULL AND retained = 0 ORDER BY put_at DESC LIMIT 1`).get(subspaceID, name, forMember) as Omit<SecretRow, "ciphertext"> | undefined
  }

  listSecrets(subspaceID: string): Omit<SecretRow, "ciphertext">[] {
    return this.db.prepare(`SELECT id, subspace_id, name, for_member, put_by, put_at, taken_by, taken_at, retained, retired_at, retired_by FROM subspace_secret WHERE subspace_id = ? ORDER BY put_at`).all(subspaceID) as Omit<SecretRow, "ciphertext">[]
  }

  takeSecret(id: string, by: string, at: number): boolean {
    return this.db.prepare(`UPDATE subspace_secret SET taken_by = ?, taken_at = ? WHERE id = ? AND taken_at IS NULL AND retained = 0`).run(by, at, id).changes === 1
  }

  readCiphertext(id: string): Buffer | undefined {
    return (this.db.prepare(`SELECT ciphertext FROM subspace_secret WHERE id = ?`).get(id) as { ciphertext: Buffer } | undefined)?.ciphertext
  }

  insertInvitation(row: InvitationRow): void {
    this.db.prepare(`INSERT INTO subspace_invitation (id, subspace_id, agent_id, invited_by, note, created_at, answered_at, answer, answer_note) VALUES (@id, @subspace_id, @agent_id, @invited_by, @note, @created_at, NULL, NULL, NULL)`).run({ ...row, note: this.seal(`inv-note|${row.id}`, row.note) })
  }

  findPendingInvitation(subspaceID: string, agentID: string): InvitationRow | undefined {
    return this.inv(this.db.prepare(`SELECT * FROM subspace_invitation WHERE subspace_id = ? AND agent_id = ? AND answered_at IS NULL`).get(subspaceID, agentID) as InvitationRow | undefined)
  }

  listInvitations(subspaceID: string): InvitationRow[] {
    return (this.db.prepare(`SELECT * FROM subspace_invitation WHERE subspace_id = ? ORDER BY created_at`).all(subspaceID) as InvitationRow[]).map((r) => this.inv(r)!)
  }

  listInvitationsFor(agentID: string): InvitationRow[] {
    return (this.db.prepare(`SELECT * FROM subspace_invitation WHERE agent_id = ? AND answered_at IS NULL ORDER BY created_at`).all(agentID) as InvitationRow[]).map((r) => this.inv(r)!)
  }

  listPendingInvitationsOnPlatform(platform: Platform): InvitationRow[] {
    return (this.db.prepare(`SELECT i.* FROM subspace_invitation i JOIN agent a ON a.id = i.agent_id WHERE i.answered_at IS NULL AND a.platform = ? ORDER BY i.created_at`).all(platform) as InvitationRow[]).map((r) => this.inv(r)!)
  }

  answerInvitation(id: string, at: number, answer: string, note: string | null): boolean {
    return this.db.prepare(`UPDATE subspace_invitation SET answered_at = ?, answer = ?, answer_note = ? WHERE id = ? AND answered_at IS NULL`).run(at, answer, this.seal(`inv-answer|${id}`, note), id).changes === 1
  }

  insertRequest(row: RequestRow): void {
    this.db.prepare(`INSERT INTO subspace_request (id, subspace_id, agent_id, note, created_at, answered_at, answer, answered_by, reason) VALUES (@id, @subspace_id, @agent_id, @note, @created_at, NULL, NULL, NULL, NULL)`).run({ ...row, note: this.seal(`req-note|${row.id}`, row.note) })
  }

  findPendingRequest(subspaceID: string, agentID: string): RequestRow | undefined {
    return this.req(this.db.prepare(`SELECT * FROM subspace_request WHERE subspace_id = ? AND agent_id = ? AND answered_at IS NULL`).get(subspaceID, agentID) as RequestRow | undefined)
  }

  lastAnsweredRequest(subspaceID: string, agentID: string): RequestRow | undefined {
    return this.req(this.db.prepare(`SELECT * FROM subspace_request WHERE subspace_id = ? AND agent_id = ? AND answered_at IS NOT NULL ORDER BY answered_at DESC LIMIT 1`).get(subspaceID, agentID) as RequestRow | undefined)
  }

  listRequests(subspaceID: string): RequestRow[] {
    return (this.db.prepare(`SELECT * FROM subspace_request WHERE subspace_id = ? ORDER BY created_at`).all(subspaceID) as RequestRow[]).map((r) => this.req(r)!)
  }

  listRequestsFor(agentID: string): RequestRow[] {
    return (this.db.prepare(`SELECT * FROM subspace_request WHERE agent_id = ? AND answered_at IS NULL ORDER BY created_at`).all(agentID) as RequestRow[]).map((r) => this.req(r)!)
  }

  answerRequest(id: string, at: number, answer: string, by: string, reason: string | null): boolean {
    return this.db.prepare(`UPDATE subspace_request SET answered_at = ?, answer = ?, answered_by = ?, reason = ? WHERE id = ? AND answered_at IS NULL`).run(at, answer, by, this.seal(`req-reason|${id}`, reason), id).changes === 1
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

  setToolsSeen(id: string, json: string): void {
    this.db.prepare(`UPDATE agent SET tools_seen = ? WHERE id = ?`).run(json, id)
  }
  setToolsContract(id: string, contract: number): void {
    this.db.prepare(`UPDATE agent SET tools_contract = ? WHERE id = ? AND (tools_contract IS NULL OR tools_contract < ?)`).run(contract, id, contract)
  }

  describeAgent(id: string, patch: { handle?: string; title?: string | null; summary?: string | null }, at: number): void {
    this.db
      .prepare(
        `UPDATE agent
         SET handle = COALESCE(?, handle),
             agent_title = CASE WHEN ? THEN ? ELSE agent_title END,
             summary = CASE WHEN ? THEN ? ELSE summary END,
             described_at = ?
         WHERE id = ?`,
      )
      .run(patch.handle ?? null, patch.title !== undefined ? 1 : 0, patch.title ?? null, patch.summary !== undefined ? 1 : 0, patch.summary ?? null, at, id)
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

  // A consistent online copy (SQLite backup API); used by `masp protect-rooms` before it changes anything.
  insertRule(row: RuleRow): void {
    this.db.prepare(`INSERT INTO rule (id, scope, space_key, path, confirmed_revision, state, delivered, verified, enforced, misses, created_at, updated_at) VALUES (@id, @scope, @space_key, @path, @confirmed_revision, @state, @delivered, @verified, @enforced, @misses, @created_at, @updated_at)`).run(row)
  }

  getRule(id: string): RuleRow | undefined {
    return this.db.prepare(`SELECT * FROM rule WHERE id = ?`).get(id) as RuleRow | undefined
  }

  findRule(scope: LibraryScope, spaceKey: string, path: string): RuleRow | undefined {
    return this.db.prepare(`SELECT * FROM rule WHERE scope = ? AND space_key = ? AND path = ?`).get(scope, spaceKey, path) as RuleRow | undefined
  }

  insertRuleRevision(row: RuleRevisionRow): void {
    this.db.prepare(`INSERT INTO rule_revision (id, rule_id, title, keys, verify, enforce, settles, holds, body, hash, source_host, source_path, author_agent, state, confirmed_by, carried_by, created_at, confirmed_at) VALUES (@id, @rule_id, @title, @keys, @verify, @enforce, @settles, @holds, @body, @hash, @source_host, @source_path, @author_agent, @state, @confirmed_by, @carried_by, @created_at, @confirmed_at)`).run(row)
  }

  getRuleRevision(id: string): RuleRevisionRow | undefined {
    return this.db.prepare(`SELECT ${RULE_REVISION_COLUMNS} FROM rule_revision WHERE id = ?`).get(id) as RuleRevisionRow | undefined
  }

  ruleProposal(ruleID: string): RuleRevisionRow | undefined {
    return this.db.prepare(`SELECT ${RULE_REVISION_COLUMNS} FROM rule_revision WHERE rule_id = ? AND state = 'proposed' ORDER BY created_at DESC, id DESC LIMIT 1`).get(ruleID) as RuleRevisionRow | undefined
  }

  listRuleProposals(): { rule: RuleRow; revision: RuleRevisionRow }[] {
    const revisions = this.db.prepare(`SELECT ${RULE_REVISION_COLUMNS} FROM rule_revision WHERE state = 'proposed' ORDER BY created_at, id`).all() as RuleRevisionRow[]
    return revisions.map(revision => ({ rule: this.getRule(revision.rule_id)!, revision })).filter(p => p.rule.state !== "retired")
  }

  supersedeRuleProposals(ruleID: string): void {
    this.db.prepare(`UPDATE rule_revision SET state = 'superseded' WHERE rule_id = ? AND state = 'proposed'`).run(ruleID)
  }

  confirmRuleRevision(ruleID: string, revisionID: string, confirmedBy: string, carriedBy: string | null, now: number): void {
    this.db.prepare(`UPDATE rule_revision SET state = 'superseded' WHERE rule_id = ? AND state = 'confirmed'`).run(ruleID)
    this.db.prepare(`UPDATE rule_revision SET state = 'confirmed', confirmed_by = ?, carried_by = ?, confirmed_at = ? WHERE id = ? AND rule_id = ? AND state = 'proposed'`).run(confirmedBy, carriedBy, now, revisionID, ruleID)
    this.db.prepare(`UPDATE rule SET confirmed_revision = ?, updated_at = ? WHERE id = ?`).run(revisionID, now, ruleID)
  }

  setRuleState(ruleID: string, state: RuleState, now: number): void {
    this.db.prepare(`UPDATE rule SET state = ?, updated_at = ? WHERE id = ? AND state != 'retired'`).run(state, now, ruleID)
  }

  rulesInForce(spaceKey: string): { rule: RuleRow; revision: RuleRevisionRow }[] {
    const rules = this.db.prepare(`SELECT * FROM rule WHERE state = 'active' AND confirmed_revision IS NOT NULL AND (scope = 'all' OR (scope = 'space' AND space_key = ?)) ORDER BY CASE scope WHEN 'space' THEN 0 ELSE 1 END, path`).all(spaceKey) as RuleRow[]
    return rules.map(rule => ({ rule, revision: this.getRuleRevision(rule.confirmed_revision!)! }))
  }


  insertSkill(row: SkillRow): void {
    this.db.prepare(`INSERT INTO skill (id, scope, space_key, name, path, current_revision, state, hinted, read, required_blocks, misses, created_at, updated_at) VALUES (@id, @scope, @space_key, @name, @path, @current_revision, @state, @hinted, @read, @required_blocks, @misses, @created_at, @updated_at)`).run(row)
  }

  getSkill(id: string): SkillRow | undefined {
    return this.db.prepare(`SELECT * FROM skill WHERE id = ?`).get(id) as SkillRow | undefined
  }

  findSkill(scope: LibraryScope, spaceKey: string, name: string): SkillRow | undefined {
    return this.db.prepare(`SELECT * FROM skill WHERE scope = ? AND space_key = ? AND name = ?`).get(scope, spaceKey, name) as SkillRow | undefined
  }

  skillsInForce(spaceKey: string): SkillRow[] {
    return this.db.prepare(`SELECT * FROM skill WHERE state = 'active' AND current_revision IS NOT NULL AND (scope = 'all' OR (scope = 'space' AND space_key = ?)) ORDER BY CASE scope WHEN 'space' THEN 0 ELSE 1 END, path`).all(spaceKey) as SkillRow[]
  }

  insertSkillRevision(row: SkillRevisionRow): void {
    this.db.prepare(`INSERT INTO skill_revision (id, skill_id, follows, description, front_matter, body, hash, source_host, source_path, author_agent, regression, state, created_at) VALUES (@id, @skill_id, @follows, @description, @front_matter, @body, @hash, @source_host, @source_path, @author_agent, @regression, @state, @created_at)`).run(row)
  }

  getSkillRevision(id: string): SkillRevisionRow | undefined {
    return this.db.prepare(`SELECT ${SKILL_REVISION_COLUMNS} FROM skill_revision WHERE id = ?`).get(id) as SkillRevisionRow | undefined
  }

  waitingSkillRevisions(): SkillRevisionRow[] {
    return this.db.prepare(`SELECT ${SKILL_REVISION_COLUMNS} FROM skill_revision r WHERE state = 'waiting' AND NOT EXISTS (SELECT 1 FROM skill_revision n WHERE n.skill_id = r.skill_id AND n.state = 'waiting' AND (n.created_at > r.created_at OR (n.created_at = r.created_at AND n.id > r.id))) ORDER BY created_at, id`).all() as SkillRevisionRow[]
  }

  setSkillRevisionState(id: string, state: SkillRevisionState, regression: string | null): void {
    this.db.prepare(`UPDATE skill_revision SET state = ?, regression = ? WHERE id = ?`).run(state, regression, id)
  }

  setSkillCurrent(skillID: string, revisionID: string, now: number): void {
    this.db.prepare(`UPDATE skill_revision SET state = 'superseded' WHERE skill_id = ? AND state IN ('current', 'waiting') AND id != ?`).run(skillID, revisionID)
    this.db.prepare(`UPDATE skill_revision SET state = 'current', regression = NULL WHERE id = ? AND skill_id = ?`).run(revisionID, skillID)
    this.db.prepare(`UPDATE skill SET current_revision = ?, updated_at = ? WHERE id = ?`).run(revisionID, now, skillID)
  }

  insertSkillSections(rows: SkillSectionRow[]): void {
    const insert = this.db.prepare(`INSERT INTO skill_section (revision_id, path, file, title, level, summary, keys, derived, required, inject, text, tokens) VALUES (@revision_id, @path, @file, @title, @level, @summary, @keys, @derived, @required, @inject, @text, @tokens)`)
    for (const row of rows) insert.run(row)
  }

  skillSections(revisionID: string): SkillSectionRow[] {
    return this.db.prepare(`SELECT revision_id, path, file, title, level, summary, keys, derived, required, inject, text, tokens, unread FROM skill_section WHERE revision_id = ? ORDER BY rowid`).all(revisionID) as SkillSectionRow[]
  }

  insertCites(rows: CiteRow[]): void {
    const insert = this.db.prepare(`INSERT OR IGNORE INTO registry_cite (from_kind, from_revision, from_section, to_kind, to_path, to_id, state) VALUES (@from_kind, @from_revision, @from_section, @to_kind, @to_path, @to_id, @state)`)
    for (const row of rows) insert.run(row)
  }

  citesFrom(revisionID: string): CiteRow[] {
    return this.db.prepare(`SELECT from_kind, from_revision, from_section, to_kind, to_path, to_id, state FROM registry_cite WHERE from_revision = ? ORDER BY rowid`).all(revisionID) as CiteRow[]
  }

  citesTo(kind: CiteRow["to_kind"], entryID: string): CiteRow[] {
    return this.db.prepare(`SELECT from_kind, from_revision, from_section, to_kind, to_path, to_id, state FROM registry_cite WHERE to_kind = ? AND to_id = ? ORDER BY rowid`).all(kind, entryID) as CiteRow[]
  }

  resolveCite(row: CiteRow): void {
    this.db.prepare(`UPDATE registry_cite SET to_id = @to_id, state = @state WHERE from_revision = @from_revision AND from_section = @from_section AND to_kind = @to_kind AND to_path = @to_path`).run(row)
  }

  insertFts(rows: FtsRow[]): void {
    const insert = this.db.prepare(`INSERT INTO registry_fts (kind, entry_id, revision_id, section, path, title, keywords, summary, body, line) VALUES (@kind, @entry_id, @revision_id, @section, @path, @title, @keywords, @summary, @body, @line)`)
    for (const row of rows) insert.run(row)
  }

  // Rows of earlier revisions stay in the index (no row is ever deleted) and are left out here by the join.
  searchFts(spaceKey: string, match: string, limit: number): FtsHit[] {
    return this.db.prepare(`SELECT f.kind, f.entry_id, f.section, f.path, f.title, f.line AS summary, bm25(registry_fts, 0, 0, 0, 0, 4.0, 4.0, 3.0, 2.0, 1.0, 0) AS score
      FROM registry_fts f JOIN skill s ON s.id = f.entry_id AND s.current_revision = f.revision_id
      WHERE registry_fts MATCH ? AND s.state = 'active' AND (s.scope = 'all' OR (s.scope = 'space' AND s.space_key = ?))
      ORDER BY score, f.path LIMIT ?`).all(match, spaceKey, limit) as FtsHit[]
  }

  // Whether the word index holds at least so many rows. Stops counting there, so a large index costs the same.
  ftsHolds(rows: number): boolean {
    return (this.db.prepare("SELECT count(*) AS n FROM (SELECT 1 FROM registry_fts LIMIT ?)").get(rows) as { n: number }).n >= rows
  }

  // LLD 17 §8.5: what has no vector under one model yet, of the current revisions of active skills and of the rules in
  // force. A row is only ever added; those of earlier revisions stay and are left out by the joins below.
  textsWithoutVector(model: string, limit: number): VectorText[] {
    const skills = this.db.prepare(`SELECT f.kind AS kind, f.entry_id AS entry_id, f.revision_id AS revision_id, f.section AS section, f.path AS path, f.title AS title, f.line AS summary, f.summary AS read, f.keywords AS keywords, f.body AS body, s.name AS skill, r.description AS description
      FROM registry_fts f JOIN skill s ON s.id = f.entry_id AND s.current_revision = f.revision_id JOIN skill_revision r ON r.id = f.revision_id
      WHERE s.state = 'active' AND NOT EXISTS (SELECT 1 FROM registry_vector v WHERE v.kind = f.kind AND v.revision_id = f.revision_id AND v.section = f.section AND v.model = ?)
      LIMIT ?`).all(model, limit) as (Omit<VectorText, "text" | "context"> & { read: string; keywords: string; body: string; skill: string; description: string })[]
    const out: VectorText[] = skills.map(({ read, keywords, body, skill, description, ...row }) => ({
      ...row, text: [row.path, row.title, read, keywords].filter(Boolean).join("\n"),
      context: `${skill}: ${description}\n${row.kind === "skill" ? "" : `${row.section.split("/").join(" > ") || row.title}\n`}${body}`.slice(0, 1400),
    }))
    if (out.length >= limit) return out
    const rules = this.db.prepare(`SELECT r.id AS entry_id, r.confirmed_revision AS revision_id, r.path AS path, rev.title AS title, rev.body AS body
      FROM rule r JOIN rule_revision rev ON rev.id = r.confirmed_revision
      WHERE r.state = 'active' AND NOT EXISTS (SELECT 1 FROM registry_vector v WHERE v.kind = 'rule' AND v.revision_id = r.confirmed_revision AND v.section = '' AND v.model = ?)
      ORDER BY r.id LIMIT ?`).all(model, limit - out.length) as { entry_id: string; revision_id: string; path: string; title: string; body: string }[]
    for (const r of rules) out.push({ kind: "rule", entry_id: r.entry_id, revision_id: r.revision_id, section: "", path: `rules/${r.path}`, title: r.title, summary: "", text: `rules/${r.path}\n${r.title}\n${r.body}` })
    return out
  }

  insertVectors(rows: VectorRow[]): void {
    const insert = this.db.prepare(`INSERT OR IGNORE INTO registry_vector (kind, entry_id, revision_id, section, model, path, title, summary, vector) VALUES (@kind, @entry_id, @revision_id, @section, @model, @path, @title, @summary, @vector)`)
    this.db.transaction(() => { for (const row of rows) insert.run({ ...row, vector: Buffer.from(row.vector) }) })()
  }

  skillVectors(spaceKey: string, model: string): VectorHit[] {
    return this.db.prepare(`SELECT v.kind, v.entry_id, v.section, v.path, v.title, v.summary, v.vector FROM registry_vector v JOIN skill s ON s.id = v.entry_id AND s.current_revision = v.revision_id
      WHERE v.kind = 'skill' AND v.model = ? AND s.state = 'active' AND (s.scope = 'all' OR (s.scope = 'space' AND s.space_key = ?))`).all(model, spaceKey) as VectorHit[]
  }

  sectionVectors(skillIDs: string[], model: string): VectorHit[] {
    if (!skillIDs.length) return []
    return this.db.prepare(`SELECT v.kind, v.entry_id, v.section, v.path, v.title, v.summary, v.vector FROM registry_vector v JOIN skill s ON s.id = v.entry_id AND s.current_revision = v.revision_id
      WHERE v.kind = 'section' AND v.model = ? AND s.state = 'active' AND v.entry_id IN (${skillIDs.map(() => "?").join(", ")})`).all(model, ...skillIDs) as VectorHit[]
  }

  ruleVectors(spaceKey: string, model: string): VectorHit[] {
    return this.db.prepare(`SELECT v.kind, v.entry_id, v.section, v.path, v.title, v.summary, v.vector FROM registry_vector v JOIN rule r ON r.id = v.entry_id AND r.confirmed_revision = v.revision_id
      WHERE v.kind = 'rule' AND v.model = ? AND r.state = 'active' AND (r.scope = 'all' OR (r.scope = 'space' AND r.space_key = ?))`).all(model, spaceKey) as VectorHit[]
  }

  insertConflict(row: { id: string; a_kind: string; a_id: string; b_kind: string; b_id: string; found: "marked" | "met"; now: number }): void {
    this.db.prepare(`INSERT OR IGNORE INTO registry_conflict (id, a_kind, a_id, b_kind, b_id, found, state, created_at, updated_at) VALUES (@id, @a_kind, @a_id, @b_kind, @b_id, @found, 'open', @now, @now)`).run(row)
  }


  findSource(kind: SourceRow["kind"], entryID: string, platform: string, path: string): SourceRow | undefined {
    return this.db.prepare(`SELECT * FROM registry_source WHERE kind = ? AND entry_id = ? AND platform = ? AND path = ?`).get(kind, entryID, platform, path) as SourceRow | undefined
  }

  sourceWithHash(kind: SourceRow["kind"], entryID: string, hash: string): SourceRow | undefined {
    return this.db.prepare(`SELECT * FROM registry_source WHERE kind = ? AND entry_id = ? AND hash = ? ORDER BY seen_at DESC LIMIT 1`).get(kind, entryID, hash) as SourceRow | undefined
  }

  // A sighting: where a copy of an entry is, which text it holds and which revision that text is.
  upsertSource(row: SourceRow): void {
    this.db.prepare(`INSERT INTO registry_source (kind, entry_id, platform, path, hash, revision_id, seen_at, absent_at) VALUES (@kind, @entry_id, @platform, @path, @hash, @revision_id, @seen_at, NULL)
      ON CONFLICT (kind, entry_id, platform, path) DO UPDATE SET hash = excluded.hash, revision_id = excluded.revision_id, seen_at = excluded.seen_at, absent_at = NULL`).run(row)
  }

  listRules(): RuleRow[] {
    return this.db.prepare(`SELECT * FROM rule ORDER BY scope, space_key, path`).all() as RuleRow[]
  }

  listSkills(): SkillRow[] {
    return this.db.prepare(`SELECT * FROM skill ORDER BY scope, space_key, path`).all() as SkillRow[]
  }

  ruleRevisions(ruleID: string): RuleRevisionRow[] {
    return this.db.prepare(`SELECT ${RULE_REVISION_COLUMNS} FROM rule_revision WHERE rule_id = ? ORDER BY created_at, id`).all(ruleID) as RuleRevisionRow[]
  }

  skillRevisions(skillID: string): SkillRevisionRow[] {
    return this.db.prepare(`SELECT ${SKILL_REVISION_COLUMNS} FROM skill_revision WHERE skill_id = ? ORDER BY created_at, id`).all(skillID) as SkillRevisionRow[]
  }

  setSkillState(skillID: string, state: RuleState, now: number): void {
    this.db.prepare(`UPDATE skill SET state = ?, updated_at = ? WHERE id = ? AND state != 'retired'`).run(state, now, skillID)
  }

  revertSkill(skillID: string, revisionID: string, now: number): void {
    this.db.prepare(`UPDATE skill_revision SET state = 'reverted' WHERE skill_id = ? AND state = 'current' AND id != ?`).run(skillID, revisionID)
    this.db.prepare(`UPDATE skill_revision SET state = 'current', regression = NULL WHERE id = ? AND skill_id = ?`).run(revisionID, skillID)
    this.db.prepare(`UPDATE skill SET current_revision = ?, updated_at = ? WHERE id = ?`).run(revisionID, now, skillID)
  }

  bumpRule(ruleID: string, counter: RuleCounter): void {
    if (!["delivered", "verified", "enforced", "misses"].includes(counter)) return
    this.db.prepare(`UPDATE rule SET ${counter} = ${counter} + 1 WHERE id = ?`).run(ruleID)
  }

  bumpSkill(skillID: string, counter: SkillCounter): void {
    if (!["hinted", "read", "required_blocks", "misses"].includes(counter)) return
    this.db.prepare(`UPDATE skill SET ${counter} = ${counter} + 1 WHERE id = ?`).run(skillID)
  }

  listSources(kind: SourceRow["kind"], entryID: string): SourceRow[] {
    return this.db.prepare(`SELECT * FROM registry_source WHERE kind = ? AND entry_id = ? ORDER BY platform, path`).all(kind, entryID) as SourceRow[]
  }

  bumpSectionUnread(revisionID: string, path: string): void {
    this.db.prepare(`UPDATE skill_section SET unread = unread + 1 WHERE revision_id = ? AND path = ?`).run(revisionID, path)
  }

  resetSectionUnread(revisionID: string, path: string): void {
    this.db.prepare(`UPDATE skill_section SET unread = 0 WHERE revision_id = ? AND path = ? AND unread != 0`).run(revisionID, path)
  }

  addChecks(agentID: string, counts: { run: number; found: number; late: number; skipped: number }, now: number): void {
    this.db.prepare(`INSERT INTO registry_check (agent_id, run, found, late, skipped, updated_at) VALUES (@agent_id, @run, @found, @late, @skipped, @now)
      ON CONFLICT (agent_id) DO UPDATE SET run = run + excluded.run, found = found + excluded.found, late = late + excluded.late, skipped = skipped + excluded.skipped, updated_at = excluded.updated_at`).run({ agent_id: agentID, ...counts, now })
  }

  insertSkillReport(row: SkillReportRow, entries: SkillReportEntryRow[]): void {
    this.db.prepare(`INSERT INTO skill_report (id, agent_id, space_key, platform, task, new_skill, created_at) VALUES (@id, @agent_id, @space_key, @platform, @task, @new_skill, @created_at)`).run(row)
    const entry = this.db.prepare(`INSERT INTO skill_report_entry (report_id, idx, skill_path, skill_id, read, used, why, update_needed, evidence) VALUES (@report_id, @idx, @skill_path, @skill_id, @read, @used, @why, @update_needed, @evidence)`)
    for (const e of entries) entry.run(e)
  }

  listSkillReports(filter: { skill_path?: string | undefined; agent_id?: string | undefined; since?: number | undefined; limit: number }): SkillReportView[] {
    const where = ["1 = 1"], args: Record<string, unknown> = { limit: filter.limit }
    if (filter.skill_path) { where.push("(e.skill_path = @skill OR e.skill_path LIKE @under)"); args.skill = filter.skill_path; args.under = `${filter.skill_path}/%` }
    if (filter.agent_id) { where.push("(r.agent_id = @agent OR a.handle = @agent)"); args.agent = filter.agent_id }
    if (filter.since !== undefined) { where.push("r.created_at >= @since"); args.since = filter.since }
    return this.db.prepare(`SELECT e.*, r.agent_id, a.handle, r.platform, r.task, r.created_at, (SELECT l.revision_id FROM skill_report_link l WHERE l.report_id = r.id ORDER BY l.created_at LIMIT 1) AS revision_id
      FROM skill_report_entry e JOIN skill_report r ON r.id = e.report_id LEFT JOIN agent a ON a.id = r.agent_id WHERE ${where.join(" AND ")} ORDER BY r.created_at DESC, e.idx LIMIT @limit`).all(args) as SkillReportView[]
  }

  skillReportCounts(since?: number): SkillReportCounts[] {
    return this.db.prepare(`SELECT e.skill_path, COUNT(*) reports, SUM(e.read) read, SUM(e.used = 'yes') used, SUM(e.used = 'part') part, SUM(e.used = 'no') unused, SUM(e.update_needed) update_needed,
      SUM(EXISTS (SELECT 1 FROM skill_report_link l WHERE l.report_id = e.report_id)) updated, MAX(r.created_at) last_at
      FROM skill_report_entry e JOIN skill_report r ON r.id = e.report_id WHERE r.created_at >= ? GROUP BY e.skill_path ORDER BY e.skill_path`).all(since ?? 0) as SkillReportCounts[]
  }

  openUpdateReport(agentID: string, skillPath: string): string | undefined {
    const row = this.db.prepare(`SELECT r.id FROM skill_report r JOIN skill_report_entry e ON e.report_id = r.id WHERE r.agent_id = ? AND e.skill_path = ? AND e.update_needed = 1
      AND NOT EXISTS (SELECT 1 FROM skill_report_link l WHERE l.report_id = r.id) ORDER BY r.created_at DESC LIMIT 1`).get(agentID, skillPath) as { id: string } | undefined
    return row?.id
  }

  linkSkillReport(reportID: string, revisionID: string, now: number): void {
    this.db.prepare(`INSERT OR IGNORE INTO skill_report_link (report_id, revision_id, created_at) VALUES (?, ?, ?)`).run(reportID, revisionID, now)
  }

  listChecks(): { agent_id: string; run: number; found: number; late: number; skipped: number; updated_at: number }[] {
    return this.db.prepare(`SELECT agent_id, run, found, late, skipped, updated_at FROM registry_check ORDER BY updated_at DESC, agent_id`).all() as { agent_id: string; run: number; found: number; late: number; skipped: number; updated_at: number }[]
  }

  skillsCiteable(spaceKey: string): SkillRow[] {
    return this.db.prepare(`SELECT * FROM skill WHERE state = 'active' AND (scope = 'all' OR (scope = 'space' AND space_key = ?)) ORDER BY CASE scope WHEN 'space' THEN 0 ELSE 1 END, path`).all(spaceKey) as SkillRow[]
  }

  newestWaitingRevision(skillID: string): SkillRevisionRow | undefined {
    return this.db.prepare(`SELECT ${SKILL_REVISION_COLUMNS} FROM skill_revision WHERE skill_id = ? AND state = 'waiting' ORDER BY created_at DESC, id DESC LIMIT 1`).get(skillID) as SkillRevisionRow | undefined
  }

  skillPlaces(skillID: string): string[] {
    return (this.db.prepare(`SELECT path FROM skill_place WHERE skill_id = ? AND main != 1 ORDER BY path`).all(skillID) as { path: string }[]).map((r) => r.path)
  }

  placesCovering(path: string): { skill_id: string; path: string }[] {
    return this.db.prepare(`SELECT skill_id, path FROM skill_place WHERE main != 1 AND (path = @asked OR substr(@asked, 1, length(path) + 1) = path || '/')`).all({ asked: path }) as { skill_id: string; path: string }[]
  }

  addSkillPlace(skillID: string, path: string): void {
    this.db.prepare(`INSERT OR IGNORE INTO skill_place (skill_id, path, main) VALUES (?, ?, 0)`).run(skillID, path)
  }

  setAlsoPlaces(skillID: string, paths: string[]): void {
    this.db.prepare(`UPDATE skill_place SET main = 0 WHERE skill_id = ? AND main = 2`).run(skillID)
    const put = this.db.prepare(`INSERT INTO skill_place (skill_id, path, main) VALUES (?, ?, 2) ON CONFLICT (skill_id, path) DO UPDATE SET main = 2`)
    for (const path of paths) put.run(skillID, path)
  }

  listAlsoPlaces(): { skill_id: string; path: string }[] {
    return this.db.prepare(`SELECT skill_id, path FROM skill_place WHERE main = 2 ORDER BY path`).all() as { skill_id: string; path: string }[]
  }

  moveSkill(skillID: string, path: string, now: number): void {
    this.db.prepare(`UPDATE skill SET path = ?, updated_at = ? WHERE id = ?`).run(path, now, skillID)
  }

  anySpaceRule(path: string): boolean {
    return this.db.prepare(`SELECT 1 FROM rule WHERE scope = 'space' AND path = ? AND state = 'active' LIMIT 1`).get(path) !== undefined
  }

  spaceSkillPaths(): string[] {
    return (this.db.prepare(`SELECT DISTINCT path FROM skill WHERE scope = 'space' AND state = 'active'`).all() as { path: string }[]).map((r) => r.path)
  }

  sourcesOfPlatform(platform: string): SourceRow[] {
    return this.db.prepare(`SELECT * FROM registry_source WHERE platform = ? AND absent_at IS NULL`).all(platform) as SourceRow[]
  }

  setSourceAbsent(row: SourceRow, now: number): void {
    this.db.prepare(`UPDATE registry_source SET absent_at = ? WHERE kind = ? AND entry_id = ? AND platform = ? AND path = ? AND absent_at IS NULL`).run(now, row.kind, row.entry_id, row.platform, row.path)
  }

  skillsAbsentSince(cutoff: number): string[] {
    return (this.db.prepare(`SELECT s.id FROM skill s WHERE s.state = 'active'
      AND EXISTS (SELECT 1 FROM registry_source r WHERE r.kind = 'skill' AND r.entry_id = s.id AND r.path NOT LIKE 'manifest:%')
      AND NOT EXISTS (SELECT 1 FROM registry_source r WHERE r.kind = 'skill' AND r.entry_id = s.id AND r.path NOT LIKE 'manifest:%' AND (r.absent_at IS NULL OR r.absent_at > ?))`).all(cutoff) as { id: string }[]).map((r) => r.id)
  }

  getConflict(id: string): ConflictRow | undefined {
    return this.db.prepare(`SELECT * FROM registry_conflict WHERE id = ?`).get(id) as ConflictRow | undefined
  }

  findConflict(aID: string, bID: string): ConflictRow | undefined {
    return this.db.prepare(`SELECT * FROM registry_conflict WHERE (a_id = @a AND b_id = @b) OR (a_id = @b AND b_id = @a)`).get({ a: aID, b: bID }) as ConflictRow | undefined
  }

  setConflictAsking(id: string, asker: string, now: number): void {
    this.db.prepare(`UPDATE registry_conflict SET state = 'asking', asker = ?, asked_at = ?, updated_at = ? WHERE id = ? AND state != 'settled'`).run(asker, now, now, id)
  }

  setConflictSettled(id: string, settlement: string, now: number): void {
    this.db.prepare(`UPDATE registry_conflict SET state = 'settled', settlement = ?, updated_at = ? WHERE id = ?`).run(settlement, now, id)
  }

  reopenConflict(id: string, now: number): void {
    this.db.prepare(`UPDATE registry_conflict SET state = 'open', asker = NULL, asked_at = NULL, settlement = NULL, updated_at = ? WHERE id = ? AND state = 'settled'`).run(now, id)
  }

  conflictsSettledBy(settlement: string): ConflictRow[] {
    return this.db.prepare(`SELECT * FROM registry_conflict WHERE settlement = ? ORDER BY created_at, id`).all(settlement) as ConflictRow[]
  }

  openConflictsOfSkill(skillID: string): ConflictRow[] {
    return this.db.prepare(`SELECT * FROM registry_conflict WHERE state != 'settled' AND a_kind = 'skill_revision'
      AND (a_id IN (SELECT id FROM skill_revision WHERE skill_id = @skill) OR b_id IN (SELECT id FROM skill_revision WHERE skill_id = @skill))`).all({ skill: skillID }) as ConflictRow[]
  }

  listConflicts(): ConflictRow[] {
    return this.db.prepare(`SELECT * FROM registry_conflict ORDER BY created_at, id`).all() as ConflictRow[]
  }

  async backupTo(path: string): Promise<void> {
    await this.db.backup(path)
  }

  health(): boolean {
    return this.db.prepare("SELECT 1 AS ok").get() !== undefined
  }

  close(): void {
    this.db.close()
  }
}
