# MASP Box 1: Low-Level Design, OpenCode Registration

**Document 4 of 4** | Status: Draft v0.7 | Date: 2026-10-29
Companion documents: [01-viability-and-upgrade.md](01-viability-and-upgrade.md) (F-01, F-21, F-22, REG-7, OPS-8), [02-design-architecture.md](02-design-architecture.md), [03-high-level-design.md](03-high-level-design.md) (§17.1 testing rules). Where this document is more specific than the HLD, this document wins for Box 1.
Changes: v0.2 subagent sessions are registered as Agents with `parent_agent_id`; v0.3 all pre-existing sessions are backfilled on first start, and the ledger separates `agent.registered` (recorded) from `agent.online` (alive); v0.4 test plan rewritten to the project testing rules (seven unit tests on named core functions, three integration tests pending approval, `TESTING.md` registry, `AGENTS.md` per code path) and a coverage matrix requiring one approved integration test per unique API path and operation; v0.5 integration tests split into ten single-purpose tests (I1–I8 server-only, I9–I10 with OpenCode), I11–I14 deferred to the next round; measured code/test ratios recorded; v0.6 (as built and released, 0.2.1) spike results recorded in §7.4, including the HTTP-API backfill fallback for OpenCode runtimes without `session.list`, plugin hot-reload on file change, and location activation; `masp setup` / `doctor` / `service` and the bundled plugin (I15–I17) added; all 17 integration tests approved and passing; v0.7 (0.3.x) presence derived from activity (§5.3a, I18), listing ranked by `last_seen`, titles mirrored after registration; all 18 integration tests approved and passing. Box 2 on hold.

---

## 1. Scope

Box 1 is the smallest thing that proves the identity model end to end. It does exactly one workflow and nothing else:

1. **One installation.** The user adds one line to OpenCode's global config and starts one local process.
2. **Every thread opened in OpenCode registers an Agent.** A thread is an OpenCode session. Registration is automatic, happens the moment the session is created, and needs no action from the user or the model.
3. **The Agent is visible in MainSpace immediately.** A list endpoint and a plain HTML page show it.

Everything else in the HLD is out of scope for this box: no MCP server, no tools, no workspaces, no messages, no inbox, no heartbeat, no capability keys beyond the agent key itself, no OAuth, no Postgres, no Redis, no MinIO. Those are later boxes. The code structure below leaves room for them without implementing them.

### 1.1 Definitions used in this box

| Term | Meaning in Box 1 |
|---|---|
| **Thread** | Any OpenCode session: a top-level session the user opens **or** a child session OpenCode spawns for a subagent (`Session.Info.parentID` present). Both are registered. |
| **Agent** | Per F-01 and REG-7: one session is one Agent, subagents included. Identified by `agent_id`; holds an **agent key** minted once at registration. A subagent's Agent carries `parent_agent_id` pointing at the Agent of the session that spawned it. |
| **Principal** | A single local Principal `prn_local`, created automatically. Box 1 is single-user. |
| **MainSpace** | The `masp` server process: SQLite, one HTTP listener on `127.0.0.1:8787`. |
| **Plugin** | `opencode-masp`, an OpenCode V2 server plugin that watches session creation and registers. |

### 1.2 Acceptance criteria

| # | Criterion | How it is checked |
|---|---|---|
| A1 | After installation, opening a new OpenCode thread creates a row in `agent` within 2 seconds | Integration test: create session through the OpenCode API, poll `GET /v1/agents` |
| A2 | The row appears in `GET /` (HTML) and `GET /v1/agents` (JSON) | Same test, both endpoints |
| A3 | The same session seen twice (plugin restart, backfill pass, duplicate event) creates exactly one Agent | Unique index on `(platform, host_session_id)`; test calls register twice |
| A4 | If MainSpace is down when a thread opens, the Agent is registered when MainSpace comes back, without user action | Test: stop server, create session, start server, assert row within 30 s |
| A5 | A subagent session creates its own Agent, with `parent_agent_id` equal to the parent session's Agent and `kind = "subagent"` | Test: create a session, then a child session; assert two rows, child's `parent_agent_id` = parent's `agent_id` |
| A5b | If the child registers before its parent (event ordering), `parent_agent_id` is backfilled when the parent registers | Test: register child first, then parent; assert the child row is updated |
| A9 | On the plugin's first start, **every session that already exists in OpenCode** (all history, all projects, subagents included) is registered and visible, marked `origin = "backfill"` and `presence = "offline"`; live sessions from then on are `origin = "live"` | Test: seed an OpenCode data dir with N historical sessions, install the plugin, assert N rows within 30 s with `origin = "backfill"`; open a new thread, assert `origin = "live"` |
| A6 | The agent key is returned exactly once and stored only hashed on the server | Test: second register returns no key; DB column holds a SHA-256 hash |
| A7 | Every registration is a ledger event, and the ledger distinguishes *being recorded* from *being alive*: every registration writes `agent.registered`; a live registration additionally writes `agent.online` (actor = the Agent itself); a backfilled registration writes no `agent.online` but records when the session was last alive | `GET /v1/events`: a live thread shows both events with consecutive `seq`; a backfilled thread shows only `agent.registered` with `last_seen` in the payload |
| A8 | Nothing needs network access beyond `127.0.0.1` | CI runs with egress blocked |

---

## 2. Installation (the one step)

```text
1. Install and start MainSpace (single-user mode, SQLite, localhost):
     npx masp serve                 # or: npm i -g masp && masp serve
   First start prints:  MainSpace listening on http://127.0.0.1:8787  (data: ~/.masp/masp.db)

2. Tell OpenCode to load the plugin (global, applies to every project):
     ~/.config/opencode/opencode.jsonc
     {
       "$schema": "https://opencode.ai/config.json",
       "plugins": [
         { "package": "opencode-masp", "options": { "server": "http://127.0.0.1:8787" } }
       ]
     }

3. Restart OpenCode's service so the plugin loads:
     opencode service restart
```

Step 2 is the only configuration. `server` defaults to `http://127.0.0.1:8787`, so the options object can be omitted entirely: `"plugins": ["opencode-masp"]`. No MCP entry, no token, no account.

### 2.1 Installation topology

```mermaid
flowchart LR
    subgraph user["Developer machine"]
        subgraph oc["OpenCode service (background)"]
            core["OpenCode core<br/>sessions, event bus"]
            plug["opencode-masp plugin<br/>(loaded from global opencode.jsonc)"]
            core -->|"session.created events"| plug
        end
        tui["OpenCode TUI / Desktop<br/>(user opens threads)"] --> core
        subgraph ms["masp serve (MainSpace, single-user)"]
            http["HTTP 127.0.0.1:8787<br/>POST /v1/agents, GET /v1/agents, GET /"]
            db[("~/.masp/masp.db<br/>SQLite")]
            http --> db
        end
        plug -->|"POST /v1/agents (localhost)"| http
        browser["Browser<br/>http://127.0.0.1:8787/"] --> http
    end
```

---

## 3. Component design

```mermaid
flowchart TB
    subgraph plugin["opencode-masp (runs inside the OpenCode server)"]
        setup["setup(ctx)<br/>reads options, drains pending, runs backfill, starts watcher"]
        watcher["SessionWatcher<br/>subscribes session.created"]
        filter["SessionFilter<br/>live: this location only; backfill: everything"]
        builder["RegistrationBuilder<br/>Session.Info -> RegisterRequest"]
        queue["RegistrationQueue<br/>durable, retry with backoff"]
        client["MainSpaceClient<br/>POST /v1/agents"]
        store["PluginStore<br/>ctx.storage: agents/<sessionID>, pending/<sessionID>, backfillDone"]
        setup --> watcher --> filter --> builder --> queue --> client
        queue <--> store
        backfill["Backfill<br/>all existing sessions, all projects, oldest first"]
        setup --> backfill --> builder
    end
    subgraph mainspace["masp serve (MainSpace)"]
        router["HTTP router (Hono)"]
        reg["RegistryService<br/>register, list, get"]
        ledger["Ledger<br/>append event in same transaction"]
        repo["SqliteRepository"]
        ui["HTML page<br/>GET /"]
        router --> reg --> repo
        reg --> ledger --> repo
        router --> ui --> reg
    end
    client -->|"HTTP/1.1 JSON"| router
```

### 3.1 Responsibilities

| Component | Responsibility | Not responsible for |
|---|---|---|
| `SessionWatcher` | Consume `ctx.event.subscribe({ types: ["session.created"] })`; hand each session id to the filter; abort on plugin unload | Anything about the session's content |
| `SessionFilter` | For **live** events: keep only sessions whose `location.directory` equals `ctx.location.directory` (so one global plugin loaded in several locations sends each event once). For **backfill**: keep everything. **Child sessions always pass**; they are Agents (REG-7). There is no "created after install" rule: all history is registered | De-duplication across restarts and across plugin instances (that is the server's unique index) |
| `Backfill` | On every `setup`, page through **all** sessions OpenCode knows (no directory filter), oldest first so parents precede children, and enqueue any not yet in `agents/` or `pending/` with `origin: "backfill"`. Runs before the live subscription | Deciding presence (server marks backfilled Agents `offline`) |
| `RegistrationBuilder` | Turn `Session.Info` plus `ctx.app.version` and an `origin` into a `RegisterRequest`, including `host_parent_session_id` when `parentID` is present and `host_updated_at` from `time.updated` | Network |
| `RegistrationQueue` | Persist the request under `pending/<sessionID>` before sending; retry with exponential backoff until `201` or `200`; on success move to `agents/<sessionID>`; drain pending on setup | Deciding what to register |
| `MainSpaceClient` | One method: `register(req) -> RegisterResponse`; maps HTTP status to typed results | Retry policy |
| `PluginStore` | Typed wrapper over `ctx.storage` | Anything else |
| `RegistryService` | Validate, mint agent key, upsert-by-unique-key, resolve `parent_agent_id` from `host_parent_session_id` (and backfill waiting children when a parent registers), write ledger event, return result | Presence, workspaces, minting access keys for the child (Box 2) |
| `SqliteRepository` | Schema, migrations, prepared statements, transactions | Business rules |
| `Ledger` | Append-only `event` rows | Signing (later box) |

---

## 4. Data design

### 4.1 Entity model (Box 1 subset of HLD §9)

```mermaid
erDiagram
    PRINCIPAL ||--o{ AGENT : owns
    AGENT ||--o{ AGENT : "spawns (parent_agent_id)"
    AGENT ||--o{ EVENT : "actor / subject"

    PRINCIPAL {
        text id PK "prn_local in Box 1"
        text display_name
        integer created_at "unix ms"
    }
    AGENT {
        text id PK "agt_ + UUIDv7"
        text principal_id FK
        text parent_agent_id FK "null for top-level sessions; backfilled if parent registers later"
        text kind "thread or subagent"
        text platform "always 'opencode' in Box 1"
        text host_session_id "OpenCode Session.ID; UNIQUE with platform"
        text host_parent_session_id "OpenCode Session.Info.parentID, nullable"
        text handle "display only, e.g. @opencode-7f3a"
        text title "session title at registration, nullable"
        text directory "session location directory"
        text project_id "OpenCode Project.ID, nullable"
        text model_provider "nullable"
        text model_id "nullable"
        text host_version "OpenCode version"
        text agent_key_hash "sha256 hex of the minted key"
        text origin "live or backfill"
        text presence "live: online; backfill: offline (Box 2 derives it properly)"
        integer created_at "unix ms, when MainSpace registered it"
        integer host_created_at "Session.Info.time.created: when the session began"
        integer host_updated_at "Session.Info.time.updated at registration"
        integer last_seen "when MASP last knew it alive: now for live, host_updated_at for backfill"
        integer first_online_at "first agent.online; null for backfill until Box 2 sees it"
    }
    EVENT {
        integer seq PK "autoincrement"
        text id "evt_ + UUIDv7"
        text type "agent.registered, agent.online, agent.parent_linked"
        text actor "who did it: prn_local for registered/linked, the agent id for online"
        text subject_kind "agent"
        text subject_id
        text payload "JSON"
        text payload_hash "sha256 hex"
        integer created_at
    }
```

### 4.2 SQLite schema (`packages/mainspace/src/db/schema.sql`)

```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS principal (
  id            TEXT PRIMARY KEY,
  display_name  TEXT NOT NULL,
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS agent (
  id                      TEXT PRIMARY KEY,
  principal_id            TEXT NOT NULL REFERENCES principal(id),
  parent_agent_id         TEXT REFERENCES agent(id),
  kind                    TEXT NOT NULL CHECK (kind IN ('thread', 'subagent')),
  platform                TEXT NOT NULL,
  host_session_id         TEXT NOT NULL,
  host_parent_session_id  TEXT,
  handle                  TEXT NOT NULL,
  title            TEXT,
  directory        TEXT NOT NULL,
  project_id       TEXT,
  model_provider   TEXT,
  model_id         TEXT,
  host_version     TEXT NOT NULL,
  agent_key_hash   TEXT NOT NULL,
  origin           TEXT NOT NULL CHECK (origin IN ('live', 'backfill')),
  presence         TEXT NOT NULL CHECK (presence IN ('online', 'offline')),
  created_at       INTEGER NOT NULL,
  host_created_at  INTEGER NOT NULL,
  host_updated_at  INTEGER NOT NULL,
  last_seen        INTEGER NOT NULL,
  first_online_at  INTEGER,
  UNIQUE (platform, host_session_id)
);
CREATE INDEX IF NOT EXISTS agent_created_idx ON agent(created_at DESC);
CREATE INDEX IF NOT EXISTS agent_parent_idx ON agent(parent_agent_id);
CREATE INDEX IF NOT EXISTS agent_host_parent_idx ON agent(platform, host_parent_session_id)
  WHERE parent_agent_id IS NULL AND host_parent_session_id IS NOT NULL;   -- children waiting for a parent

CREATE TABLE IF NOT EXISTS event (
  seq           INTEGER PRIMARY KEY AUTOINCREMENT,
  id            TEXT NOT NULL UNIQUE,
  type          TEXT NOT NULL,
  actor         TEXT NOT NULL,
  subject_kind  TEXT NOT NULL,
  subject_id    TEXT NOT NULL,
  payload       TEXT NOT NULL,
  payload_hash  TEXT NOT NULL,
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL);
INSERT INTO schema_version (version) SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM schema_version);
```

Rules carried from the HLD: `agent` rows are never deleted (there is no `DELETE` statement anywhere in Box 1); `event` rows are never updated or deleted; the registration and its event commit in one transaction. The only `UPDATE` in Box 1 is the parent backfill (`SET parent_agent_id = ? WHERE platform = ? AND host_parent_session_id = ? AND parent_agent_id IS NULL`), and it writes an `agent.parent_linked` event for each row it touches.

### 4.3 Plugin-side storage (`ctx.storage`, JSON)

| Key | Value | Purpose |
|---|---|---|
| `backfillDone` | `{ at: number, count: number }` | Written when a full backfill pass completes without a listing error. Informational only: backfill still runs on every `setup` (it is cheap, because already-registered sessions are skipped from `agents/`), so a project that was never opened while the plugin was installed is still picked up |
| `pending/<sessionID>` | `RegisterRequest` | Written before the first send attempt; removed on success |
| `agents/<sessionID>` | `{ agentID, registeredAt }` | Written on success; makes backfill passes and duplicate events cheap to skip. The agent key is **not** stored here in Box 1 (nothing uses it yet; Box 2 adds `~/.masp/agents.json` with mode 0600 per HLD §6.14) |

---

## 5. Interface specification

### 5.1 `POST /v1/agents` (register)

Request (`application/json`), validated with the shared Zod schema `RegisterRequest`:

```json
{
  "platform": "opencode",
  "host_session_id": "ses_01J9X…",
  "host_parent_session_id": "ses_01J9W…",
  "handle": "@opencode-7f3a",
  "title": "Fix login redirect",
  "directory": "C:/Users/ana/src/app",
  "project_id": "prj_…",
  "model": { "providerID": "anthropic", "id": "claude-sonnet-5-5" },
  "host_version": "2.3.1",
  "host_created_at": 1761573802118,
  "host_updated_at": 1761573802118,
  "origin": "live",
  "idempotency_key": "ses_01J9X…"
}
```

| Field | Type | Required | Rule |
|---|---|---|---|
| `platform` | `"opencode"` | yes | Enum of one value in Box 1 |
| `host_session_id` | string, 1..128 | yes | OpenCode `Session.ID` |
| `host_parent_session_id` | string, 1..128 | no | `Session.Info.parentID` when present; marks the Agent as a subagent and links it to its parent |
| `handle` | string, `^@[a-z0-9][a-z0-9-]{2,31}$` | yes | Display only |
| `title` | string, 0..256 | no | Session title at creation, may be empty |
| `directory` | string, 1..1024 | yes | `Session.Info.location.directory` |
| `project_id` | string | no | `Session.Info.projectID` |
| `model` | `{ providerID, id }` | no | `Session.Info.model` if present |
| `host_version` | string | yes | `ctx.app.version` |
| `host_created_at` | integer | yes | `Session.Info.time.created` |
| `host_updated_at` | integer | yes | `Session.Info.time.updated` at registration time |
| `origin` | `"live"` \| `"backfill"` | yes | `live` for a `session.created` event; `backfill` for a session found by the startup pass. The server sets `presence` to `online` for `live` and `offline` for `backfill` |
| `idempotency_key` | string | yes | Equal to `host_session_id` in Box 1 |

Responses:

| Status | Body | When |
|---|---|---|
| `201 Created` | `{ "agent_id": "agt_…", "agent_key": "mk_…", "kind": "thread" \| "subagent", "parent_agent_id": "agt_…" \| null, "created": true }` | First registration of this `(platform, host_session_id)`. `agent_key` appears **only** here. `parent_agent_id` is `null` for threads and for subagents whose parent has not registered yet |
| `200 OK` | `{ "agent_id": "agt_…", "kind": …, "parent_agent_id": …, "created": false }` | Already registered; idempotent replay |
| `400 Bad Request` | `{ "error": "VALIDATION", "issues": [...] }` | Schema failure |
| `503 Service Unavailable` | `{ "error": "DB_UNAVAILABLE" }` | SQLite busy or locked beyond the 5 s busy timeout |

The plugin treats `201` and `200` as success, `400` as permanent failure (logged, pending entry removed), and anything else or a network error as retryable.

### 5.2 `GET /v1/agents`

Query: `limit` (1..500, default 100), `cursor` (opaque, from the previous page), `directory` (exact match filter, optional), `parent_agent_id` (list one Agent's subagents, optional), `kind` (`thread` or `subagent`, optional), `origin` (`live` or `backfill`, optional), `presence` (`online` or `offline`, optional).
Response `200`:

```json
{
  "agents": [
    {
      "agent_id": "agt_…", "principal_id": "prn_local", "platform": "opencode",
      "kind": "subagent", "parent_agent_id": "agt_…",
      "host_session_id": "ses_…", "host_parent_session_id": "ses_…",
      "handle": "@opencode-7f3a", "title": "Fix login redirect",
      "directory": "C:/Users/ana/src/app", "project_id": "prj_…",
      "model": { "providerID": "anthropic", "id": "claude-sonnet-5-5" },
      "host_version": "2.3.1", "origin": "live", "presence": "online",
      "created_at": 1761573802400, "host_created_at": 1761573802118, "host_updated_at": 1761573802118,
      "last_seen": 1761573802400, "first_online_at": 1761573802400
    }
  ],
  "next_cursor": null
}
```

Ordered by `last_seen DESC, id DESC` (since 0.3.0; previously `host_created_at`): the most recently used Agent is first, so an old thread that is picked up again moves to the top, and backfilled history and live sessions interleave by when they were last active. The cursor is a keyset over the same pair; a page boundary can shift when an Agent on a later page becomes active, which is acceptable for a live listing. `agent_key_hash` is never returned.

### 5.3 `GET /v1/agents/{agent_id}`

`200` with one agent object as above, or `404 { "error": "NOT_FOUND" }`.

### 5.3a `POST /v1/agents/{agent_id}/activity` (since 0.3.0)

Body `ActivityRequest` (`@masp/shared`): `{ "at"?: <unix ms>, "title"?: <string ≤ 256> }`. `at` defaults to the server's now. Calls `RegistryService.touch`: `last_seen` and `host_updated_at` move forward (never back), `first_online_at` is set if null, `title` is mirrored when present. Writes `agent.online { at, via: "activity" }` only when the Agent was offline. Returns `200` with the agent object, `400 VALIDATION`, or `404 NOT_FOUND`. Sent by the plugin at most once per session per 30 s for activity events, and immediately for `session.renamed`.

### 5.4 `GET /v1/events?since=<seq>&limit=<n>`

`200 { "events": [ { seq, id, type, actor, subject_kind, subject_id, payload, payload_hash, created_at } ], "next_seq": n }`. Optional filters `type` and `subject_id`, so "show me the life of agt_X" is one call. Read-only; exists so A7 is testable and so later boxes have the ledger from day one. Event types in Box 1: `agent.registered`, `agent.online`, `agent.parent_linked` (semantics in §6.6).

### 5.5 `GET /`

`text/html`. A static page with an inline script that fetches `GET /v1/agents?limit=200` every 2 seconds and renders a table: handle, kind, title, directory, model, opened (`host_created_at`), last seen (`last_seen`), presence, agent id. Live/online rows are shown normally; backfilled/offline rows are dimmed with a "history" badge. Subagents are rendered indented under their parent (grouped by `parent_agent_id`); a subagent whose parent is not yet registered shows at top level with a "parent pending" marker. No framework, no build step.

### 5.6 `GET /healthz`

`200 { "ok": true, "version": "<masp version>", "db": "ok" }`.

### 5.7 Headers and transport

- Listener: `127.0.0.1` only, port from `MASP_PORT` (default `8787`). No TLS in Box 1 because it never leaves the loopback interface (HLD §12.2 allows plaintext behind localhost).
- No authentication in Box 1. The server refuses to bind to any non-loopback address unless `MASP_ALLOW_REMOTE=1` is set, in which case it logs a warning that Box 1 has no auth.
- Every response carries `X-MASP-Version`.

---

## 6. Behaviour

### 6.1 Happy path: a thread is opened

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant OC as OpenCode core
    participant P as opencode-masp plugin
    participant S as ctx.storage
    participant MS as MainSpace (masp serve)
    participant DB as SQLite

    U->>OC: open a new thread
    OC->>OC: create Session.Info {id, parentID?, location, time.created}
    OC-->>P: event session.created {sessionID}
    P->>OC: ctx.session.get({sessionID})
    OC-->>P: Session.Info
    P->>P: SessionFilter (live): location.directory == ctx.location.directory?
    P->>P: RegistrationBuilder: RegisterRequest {origin: "live", host_parent_session_id = parentID if present}
    P->>S: set pending/<sessionID> = request
    P->>MS: POST /v1/agents
    MS->>MS: validate; mint agent key (32 random bytes); sha256
    MS->>DB: resolve parent_agent_id from (platform, host_parent_session_id) if given
    MS->>DB: BEGIN; INSERT agent; INSERT event agent.registered (actor prn_local); INSERT event agent.online (actor = the new agent); link waiting children; COMMIT
    MS-->>P: 201 {agent_id, agent_key, kind, parent_agent_id, created: true}
    P->>S: set agents/<sessionID> = {agentID, registeredAt}; remove pending/<sessionID>
    Note over MS: GET / and GET /v1/agents now show the Agent
```

Target: step 1 to step 14 under 500 ms on a laptop; A1 allows 2 s.

### 6.1a A subagent is spawned

```mermaid
sequenceDiagram
    autonumber
    participant OC as OpenCode core
    participant P as opencode-masp plugin
    participant MS as MainSpace
    participant DB as SQLite

    Note over OC: parent session ses_P already registered as agt_P
    OC->>OC: parent spawns subagent: Session.Info {id: ses_C, parentID: ses_P}
    OC-->>P: event session.created {sessionID: ses_C}
    P->>OC: ctx.session.get({sessionID: ses_C})
    P->>MS: POST /v1/agents {host_session_id: ses_C, host_parent_session_id: ses_P, ...}
    MS->>DB: SELECT id FROM agent WHERE platform='opencode' AND host_session_id='ses_P'
    DB-->>MS: agt_P
    MS->>DB: INSERT agent {id: agt_C, kind: 'subagent', parent_agent_id: agt_P, agent_key_hash: ...}
    MS->>DB: INSERT event agent.registered {actor: prn_local, subject: agt_C, payload.parent_agent_id: agt_P}
    MS->>DB: INSERT event agent.online {actor: agt_C, subject: agt_C}
    MS-->>P: 201 {agent_id: agt_C, agent_key: mk_..., kind: 'subagent', parent_agent_id: agt_P}
    Note over MS: agt_C is its own Agent with its own key; GET / shows it under agt_P

    Note over OC,DB: ordering variant: child event arrives before the parent's registration completed
    MS->>DB: SELECT parent ... -> none
    MS->>DB: INSERT agent {id: agt_C, kind: 'subagent', parent_agent_id: NULL, host_parent_session_id: ses_P}
    Note over MS: later, parent registers
    MS->>DB: INSERT agent {id: agt_P, ...}
    MS->>DB: UPDATE agent SET parent_agent_id = agt_P WHERE host_parent_session_id = ses_P AND parent_agent_id IS NULL
    MS->>DB: INSERT event agent.parent_linked {subject: agt_C, payload.parent_agent_id: agt_P}
```

### 6.2 MainSpace is down when the thread opens

```mermaid
sequenceDiagram
    autonumber
    participant P as opencode-masp plugin
    participant Q as RegistrationQueue
    participant S as ctx.storage
    participant MS as MainSpace

    P->>S: set pending/<sessionID>
    P->>Q: enqueue(request)
    Q->>MS: POST /v1/agents
    MS--xQ: ECONNREFUSED
    Q->>Q: backoff 1 s
    Q->>MS: POST /v1/agents
    MS--xQ: ECONNREFUSED
    Q->>Q: backoff 2 s, 4 s, 8 s, 16 s, then 30 s forever
    Note over MS: user runs masp serve
    Q->>MS: POST /v1/agents
    MS-->>Q: 201
    Q->>S: set agents/<sessionID>; remove pending/<sessionID>
```

Backoff: `min(30_000, 1_000 * 2^attempt)` with ±20 % jitter. No maximum attempt count: registration is never abandoned except on `400`. Attempts are logged at `debug`, the first failure and the eventual success at `info`.

### 6.3 Plugin starts or restarts: backfill all existing sessions

The first time the plugin runs, every session OpenCode already has (every project, every thread, every subagent, however old) is registered so the whole history is visible in MainSpace at once. The same pass runs on every later start; it is cheap because sessions already in `agents/` are skipped, and it is what catches sessions created while the plugin was not running.

```mermaid
sequenceDiagram
    autonumber
    participant OC as OpenCode core
    participant P as plugin setup
    participant S as ctx.storage
    participant Q as RegistrationQueue
    participant MS as MainSpace

    P->>S: scan pending/*
    S-->>P: pending requests
    P->>Q: enqueue each pending request (retry leftovers first)
    P->>OC: ctx.session.list({limit: 100}) with no directory filter (follow cursor until exhausted)
    OC-->>P: all sessions, all projects
    P->>P: sort by time.created ascending (parents before children)
    loop each session
        P->>S: get agents/<id>; skip if present
        P->>S: get pending/<id>; skip if present
        P->>Q: enqueue(build(session, origin: "backfill"))
    end
    Q->>MS: POST /v1/agents ... sequentially, oldest first
    MS-->>Q: 201 {presence: offline} or 200
    P->>S: set backfillDone {at, count}
    P->>OC: subscribe session.created (live from now on)
```

Rules:

- **Oldest first, one at a time.** Sorting by `time.created` and sending sequentially means a parent almost always registers before its subagent, so the parent backfill of §6.1a is rarely needed. 500 historical sessions take a few seconds on localhost.
- **Backfill runs before the subscription** so nothing is missed between them; a session created during backfill is caught by either path and the server's unique index makes the duplicate harmless (`200`, `created: false`).
- **No directory filter on backfill.** A global plugin is loaded once per open location; each instance's backfill lists everything, and the second instance's attempts return `200` from the server. The live path keeps the directory filter so a single `session.created` is sent once, not once per instance.
- **Backfilled Agents are `presence: offline`** with `origin: backfill`, so the page can show history without pretending old threads are active. Opening one of them later in OpenCode fires nothing in Box 1 (there is no `session.created` for a resumed session); Box 2's presence tracking takes over from there.
- If `ctx.session.list` fails part-way, the pass stops, `backfillDone` is not written, and the next start retries from the beginning; already-registered sessions are skipped, so retrying is safe.
- On runtimes without `ctx.session.list` (OpenCode < 2.2.0) the listing comes from the background service's own `GET /api/session` instead, using the registration file it writes (`~/.local/state/opencode/service.json`); the rest of the pass is identical. If neither is available, backfill logs one warning and live registration continues.

### 6.4 Registration job state machine (plugin side)

```mermaid
stateDiagram-v2
    [*] --> detected: session.created (live) or backfill pass
    detected --> ignored: live event for another location, or already in agents/ or pending/
    detected --> pending: request built and persisted
    pending --> sending: queue picks it up
    sending --> registered: 201 or 200
    sending --> backoff: network error or 5xx
    backoff --> sending: timer elapses
    sending --> failed: 400 (logged; pending removed)
    registered --> [*]
    failed --> [*]
    ignored --> [*]
```

### 6.5 Server-side register algorithm (`RegistryService.register`)

```text
register(req):
  validate(req)                                   -> 400 on failure
  existing = repo.findAgentByHostSession(req.platform, req.host_session_id)
  if existing: return 200 {agent_id: existing.id, created: false}
  key      = "mk_" + base64url(randomBytes(32))
  keyHash  = sha256hex(key)
  agentID  = "agt_" + uuidv7()
  now      = Date.now()
  kind     = req.host_parent_session_id ? "subagent" : "thread"
  presence = req.origin == "live" ? "online" : "offline"
  lastSeen = req.origin == "live" ? now : req.host_updated_at        // when MASP last knows it was alive
  repo.transaction(() => {
    parentID = kind == "subagent"
             ? repo.findAgentByHostSession(req.platform, req.host_parent_session_id)?.id ?? null
             : null
    try repo.insertAgent({..., kind, parent_agent_id: parentID, host_parent_session_id: req.host_parent_session_id,
                          agent_key_hash: keyHash, origin: req.origin, presence, created_at: now,
                          host_created_at: req.host_created_at, host_updated_at: req.host_updated_at,
                          last_seen: lastSeen, first_online_at: req.origin == "live" ? now : null})
    catch UNIQUE violation:                       -> race with a concurrent register
      existing = repo.findAgentByHostSession(...); return 200 {agent_id: existing.id, kind: existing.kind,
                                                               parent_agent_id: existing.parent_agent_id, created: false}
    // fact 1: MainSpace now has a record (always; actor is the Principal, on whose behalf the plugin acts)
    ledger.append({type: "agent.registered", actor: "prn_local", subject_kind: "agent", subject_id: agentID,
                   payload: {platform, host_session_id, host_parent_session_id, kind, parent_agent_id: parentID,
                             origin: req.origin, handle, directory, host_version,
                             alive_from: req.host_created_at, last_seen: lastSeen}})
    // fact 2: the session is alive right now (live only; the Agent itself is the actor)
    if req.origin == "live":
      ledger.append({type: "agent.online", actor: agentID, subject_kind: "agent", subject_id: agentID,
                     payload: {at: now, via: "session.created"}})
    // this Agent may be the parent that earlier-registered children are waiting for
    children = repo.linkWaitingChildren(req.platform, req.host_session_id, agentID)   // the one UPDATE in Box 1
    for child in children:
      ledger.append({type: "agent.parent_linked", actor: "prn_local", subject_kind: "agent",
                     subject_id: child.id, payload: {parent_agent_id: agentID}})
  })
  return 201 {agent_id: agentID, agent_key: key, kind, parent_agent_id: parentID, created: true}
```

The payload of `agent.registered` never contains the key or its hash. A subagent's key is its own; the parent's key is never returned to, or shared with, the child.

### 6.6 Event semantics: recorded versus alive

The ledger separates two facts that a single "registered" event would blur:

| Event | Fact it records | Written when | `actor` | `subject` | Payload |
|---|---|---|---|---|---|
| `agent.registered` | **MainSpace now has a record for this session.** Says nothing about whether it is alive now | Every registration, both origins | `prn_local` (the Principal, on whose behalf the plugin acts) | the new Agent | `origin`, `kind`, `parent_agent_id`, host ids, `handle`, `directory`, `host_version`, **`alive_from`** (= `host_created_at`, when the session began in OpenCode), **`last_seen`** (now for live; `host_updated_at` for backfill) |
| `agent.online` | **This session is alive right now.** | Live registrations, in the same transaction, immediately after `agent.registered`; and (since 0.3.0) every time an activity report takes the Agent from offline to online | the Agent itself (`agt_…`) — it is the Agent that came alive, not the Principal | the same Agent | `at`, `via` (`session.created`, `activity`; `heartbeat`, `resume` in Box 2) |
| `agent.parent_linked` | A subagent registered before its parent was later linked to it | Parent registration, for each waiting child | `prn_local` | the child Agent | `parent_agent_id` |

Reading the ledger for one thread therefore tells the whole story:

| Thread | Events | Meaning |
|---|---|---|
| Opened just now | `agent.registered {origin: live, alive_from: T, last_seen: T}` then `agent.online {at: T}` | Recorded and alive, both at T |
| Found in history on first install | `agent.registered {origin: backfill, alive_from: T₀, last_seen: T₁}` only | Recorded now; it was alive from T₀ to roughly T₁; it is **not** alive now. The absence of `agent.online` is the statement |
| Historic thread the user later resumes (Box 2) | the above, then `agent.online {at: T₂, via: resume}` | Came back to life at T₂ |

The `AGENT` row mirrors this: `created_at` is when MainSpace recorded it, `host_created_at` is when the session began, `last_seen` is the last moment MASP knows it was alive, `first_online_at` is the first `agent.online` (null for backfilled Agents until they are seen active). The row is the summary; the events are the evidence.

**Presence (0.3.0).** Presence is derived at read time: `online` when `last_seen >= now − active window` (`MASP_ACTIVE_WINDOW_MIN`, default 10 minutes), else `offline`; the stored `presence` column is a write-time snapshot and is never read as truth. `last_seen` is kept fresh by the plugin, which subscribes to OpenCode's session activity events (`session.execution.*`, `session.step.ended`, `session.inbox.enqueued`, `session.usage.updated`, `session.idle`, `session.status`) and sends at most one `POST /v1/agents/{id}/activity` per session per 30 seconds. `RegistryService.touch` moves `last_seen` forward (never back) and writes `agent.online {via: "activity"}` only on the offline → online transition. The same report carries `title` when OpenCode emits `session.renamed` (it names a session after its first exchange, so a live thread registers untitled); the plugin sends that report unthrottled and `touch` mirrors the title. A title is host metadata, like `host_updated_at`, not an Agent state change, so it writes no ledger event. Backfilled sessions carry OpenCode's own `time.updated` as `last_seen`, so a session that was working minutes before install shows online immediately. This pulls a small slice of Box 2's presence forward; heartbeat-based `idle`/`away`/`archived` states remain Box 2.

### 6.7 Handle generation (plugin side)

`@opencode-` plus the last four lowercase hex characters of a SHA-256 of `host_session_id`. Handles are display-only and may repeat; `agent_id` is the identity.

---

## 7. Code structure

### 7.1 Repository layout

```text
masp/
├── AGENTS.md                        # repo-wide rules: one repo / two programs, testing rules (HLD §17.1), how to run
├── TESTING.md                       # test registry: real-code lines, unit tests per core function, approved integration tests
├── package.json                     # npm workspaces, scripts: build, test, lint, test:ratio, test:registry
├── tsconfig.base.json
├── docs/
│   ├── 01-viability-and-upgrade.md
│   ├── 02-design-architecture.md
│   ├── 03-high-level-design.md
│   └── 04-lld-box1-registration.md  # this document
├── test-integration/                # the ONLY place integration tests live; one file per approved registry entry
│   ├── AGENTS.md                    # how to run; the approval rule; never add a file without a TESTING.md entry
│   ├── I1-register-live.test.ts
│   ├── I2-retry-when-down.test.ts
│   └── I3-backfill-history.test.ts
└── packages/
    ├── shared/                      # @masp/shared: contracts only, zero runtime deps except zod
    │   ├── AGENTS.md                # purpose: contracts; core functions: none (schemas only); no tests needed
    │   ├── package.json
    │   └── src/
    │       ├── index.ts
    │       ├── ids.ts               # prefixes, uuidv7(), isAgentID()
    │       ├── register.ts          # RegisterRequest / RegisterResponse zod schemas + types
    │       └── agent.ts             # AgentPublic schema (what list/get return)
    ├── mainspace/                   # masp: the server, published as "masp" (bin: masp)
    │   ├── AGENTS.md                # purpose, core functions (register, listAgents, appendEvent), boundaries
    │   ├── package.json
    │   ├── src/
    │   │   ├── cli.ts               # `masp serve` entry; parses env, starts server
    │   │   ├── server.ts            # Hono app factory: createApp(deps)
    │   │   ├── config.ts            # MASP_PORT, MASP_DATA_DIR, MASP_ALLOW_REMOTE
    │   │   ├── routes/
    │   │   │   ├── AGENTS.md        # routes are thin; core function here: none (they delegate); tested by I1
    │   │   │   ├── agents.ts        # POST /v1/agents, GET /v1/agents, GET /v1/agents/:id
    │   │   │   ├── events.ts        # GET /v1/events
    │   │   │   ├── health.ts        # GET /healthz
    │   │   │   └── ui.ts            # GET / (inline HTML)
    │   │   ├── services/
    │   │   │   ├── AGENTS.md        # core functions: RegistryService.register, RegistryService.list, Ledger.append
    │   │   │   ├── registry.ts      # RegistryService
    │   │   │   └── ledger.ts        # Ledger
    │   │   ├── db/
    │   │   │   ├── AGENTS.md        # core function: SqliteRepository.linkWaitingChildren; schema rules (no DELETE)
    │   │   │   ├── schema.sql
    │   │   │   ├── sqlite.ts        # open(), migrate(), SqliteRepository
    │   │   │   └── repository.ts    # Repository interface (so Box N can add Postgres per HLD §15.4)
    │   │   └── crypto.ts            # mintKey(), sha256hex()
    │   └── test/                    # unit tests only; one file per core function
    │       ├── register.test.ts     # RegistryService.register
    │       ├── list.test.ts         # RegistryService.list
    │       └── linkWaitingChildren.test.ts
    └── opencode-masp/               # the OpenCode plugin, published as "opencode-masp"
        ├── AGENTS.md                # purpose, core functions (acceptsLive, build, attempt, Backfill.run), boundaries
        ├── package.json             # exports: ".": "./src/index.ts"; dependency @opencode/plugin
        ├── src/
        │   ├── index.ts             # Plugin.define({ id: "masp", setup })
        │   ├── options.ts           # parse ctx.options -> PluginOptions
        │   ├── watcher.ts           # SessionWatcher
        │   ├── filter.ts            # SessionFilter (live events)
        │   ├── backfill.ts          # Backfill: register every existing session on start
        │   ├── builder.ts           # RegistrationBuilder (+ handle generation)
        │   ├── queue.ts             # RegistrationQueue (backoff, durability)
        │   ├── client.ts            # MainSpaceClient
        │   ├── store.ts             # PluginStore over ctx.storage
        │   └── log.ts               # thin logger with "[masp]" prefix
        └── test/                    # unit tests only; one file per core function
            ├── acceptsLive.test.ts  # SessionFilter.acceptsLive
            ├── build.test.ts        # RegistrationBuilder.build
            ├── attempt.test.ts      # RegistrationQueue.attempt (fake clock, fake client)
            └── backfillRun.test.ts  # Backfill.run (fake session.list)
```

Rules that shape this layout (HLD §17.1): no test code under any `src/`; unit tests live in the package's `test/` and are named after the single core function they cover; integration tests live only in `test-integration/`, one file per approved `TESTING.md` entry; every package and every `src/` subdirectory carries an `AGENTS.md` naming its core functions.

### 7.1a `AGENTS.md` contents

Every `AGENTS.md` has the same five headings so an agent landing in any directory knows the rules in ten lines. Example for `packages/mainspace/src/services/AGENTS.md`:

```markdown
# services

## Purpose
Business rules for MainSpace. No HTTP, no SQL here: routes call us, we call the Repository.

## Core functions (the only unit-test targets)
- RegistryService.register  -> test/register.test.ts
- RegistryService.list      -> test/list.test.ts
Ledger.append is not core (one INSERT; exercised by every register test).

## Boundaries
- Import only from ../db (Repository interface), ../crypto, @masp/shared.
- Never import hono, better-sqlite3, or anything from ../routes.
- Every state change writes its ledger event in the same transaction (HLD §5 principle 7).
- No DELETE, ever. The only UPDATE is linkWaitingChildren (LLD §4.2).

## Testing
- Unit tests live in ../../test/, one file per core function above, no approval needed.
- Anything that needs a real process, file, or network is an integration test: propose it in TESTING.md and wait for approval.
- Update TESTING.md in the same change as any code change here.

## Do not
- Add test helpers or fixtures in this directory.
- Add a new core function without adding it to this list and to TESTING.md.
```

The repo-level `AGENTS.md` carries the HLD §17.1 table verbatim, the one-repo/two-programs rule (§7.1), and the commands `npm test`, `npm run test:integration` (approved tests only), `npm run test:ratio`, `npm run test:registry`.

Technology for Box 1: TypeScript throughout, per the project-wide decision in HLD §18. Node.js 22 LTS, Hono for routing, `better-sqlite3` for SQLite, Zod for contracts (shared between plugin and server through `@masp/shared`), Vitest for tests. One repository, one npm workspace, two published packages; the plugin and the server share only the contract package and talk only over HTTP.

### 7.2 Shared contracts (`packages/shared/src/register.ts`)

```ts
import { z } from "zod"

export const Platform = z.literal("opencode")

export const RegisterRequest = z.object({
  platform: Platform,
  host_session_id: z.string().min(1).max(128),
  host_parent_session_id: z.string().min(1).max(128).optional(),   // present => subagent
  handle: z.string().regex(/^@[a-z0-9][a-z0-9-]{2,31}$/),
  title: z.string().max(256).optional(),
  directory: z.string().min(1).max(1024),
  project_id: z.string().optional(),
  model: z.object({ providerID: z.string(), id: z.string() }).optional(),
  host_version: z.string().min(1),
  host_created_at: z.number().int().nonnegative(),
  host_updated_at: z.number().int().nonnegative(),
  origin: z.enum(["live", "backfill"]),
  idempotency_key: z.string().min(1).max(128),
})
export type RegisterRequest = z.infer<typeof RegisterRequest>
export type Origin = RegisterRequest["origin"]

export const AgentKind = z.enum(["thread", "subagent"])

export const RegisterCreated = z.object({
  agent_id: z.string().startsWith("agt_"),
  agent_key: z.string().startsWith("mk_"),
  kind: AgentKind,
  parent_agent_id: z.string().startsWith("agt_").nullable(),
  created: z.literal(true),
})
export const RegisterExisting = z.object({
  agent_id: z.string().startsWith("agt_"),
  kind: AgentKind,
  parent_agent_id: z.string().startsWith("agt_").nullable(),
  created: z.literal(false),
})
export const RegisterResponse = z.union([RegisterCreated, RegisterExisting])
export type RegisterResponse = z.infer<typeof RegisterResponse>
```

### 7.3 Plugin class structure

```mermaid
classDiagram
    class PluginOptions {
      +server: string = "http://127.0.0.1:8787"
      +requestTimeoutMs: number = 5000
      +parse(raw: unknown) PluginOptions$
    }
    class PluginStore {
      -ctx: PluginContext
      +setBackfillDone(at, count) Promise~void~
      +getAgent(sessionID) Promise~AgentRecord|undefined~
      +setAgent(sessionID, rec) Promise~void~
      +getPending(sessionID) Promise~RegisterRequest|undefined~
      +setPending(sessionID, req) Promise~void~
      +removePending(sessionID) Promise~void~
      +scanPending() Promise~RegisterRequest[]~
    }
    class SessionWatcher {
      -ctx: PluginContext
      -controller: AbortController
      +start(onSession: (sessionID) => void) void
      +stop() void
    }
    class SessionFilter {
      -directory: string
      +acceptsLive(s: SessionInfo) boolean
    }
    class Backfill {
      -ctx: PluginContext
      -store: PluginStore
      -builder: RegistrationBuilder
      -queue: RegistrationQueue
      +run() Promise~number~
    }
    class RegistrationBuilder {
      -hostVersion: string
      +build(s: SessionInfo, origin: Origin) RegisterRequest
      +handleFor(sessionID) string
    }
    class RegistrationQueue {
      -client: MainSpaceClient
      -store: PluginStore
      -timers: Map~string, Timer~
      +enqueue(req: RegisterRequest) Promise~void~
      +drain() Promise~void~
      +stop() void
      -attempt(req, n) Promise~void~
      -delay(n) number
    }
    class MainSpaceClient {
      -base: string
      -timeoutMs: number
      +register(req: RegisterRequest) Promise~RegisterOutcome~
    }
    class RegisterOutcome {
      <<union>>
      ok: RegisterResponse
      permanent: {status: 400, issues}
      retryable: {reason: string}
    }
    PluginStore <-- RegistrationQueue
    MainSpaceClient <-- RegistrationQueue
    SessionWatcher --> SessionFilter : sessionID -> session.get -> acceptsLive?
    SessionFilter --> RegistrationBuilder
    Backfill --> RegistrationBuilder : every session, origin backfill
    RegistrationBuilder --> RegistrationQueue
```

### 7.4 Plugin entry (`packages/opencode-masp/src/index.ts`)

```ts
import { Plugin } from "@opencode/plugin"
import { PluginOptions } from "./options"
import { PluginStore } from "./store"
import { MainSpaceClient } from "./client"
import { RegistrationQueue } from "./queue"
import { RegistrationBuilder } from "./builder"
import { SessionFilter } from "./filter"
import { Backfill } from "./backfill"
import { SessionWatcher } from "./watcher"
import { log } from "./log"

export default Plugin.define({
  id: "masp",
  async setup(ctx) {
    const options = PluginOptions.parse(ctx.options)
    const store = new PluginStore(ctx)
    const client = new MainSpaceClient(options.server, options.requestTimeoutMs)
    const queue = new RegistrationQueue(client, store)
    const builder = new RegistrationBuilder(ctx.app.version)
    const filter = new SessionFilter(ctx.location.directory)

    const considerLive = async (sessionID: string) => {
      if (await store.getAgent(sessionID)) return
      if (await store.getPending(sessionID)) return
      const session = await ctx.session.get({ sessionID })
      if (!filter.acceptsLive(session)) return
      await queue.enqueue(builder.build(session, "live"))
    }

    // 1. retry anything left over from a previous run
    await queue.drain()

    // 2. backfill: every session OpenCode already has, all projects, subagents included (A9)
    const count = await new Backfill(ctx, store, builder, queue).run()
    log.info(`backfill enqueued ${count} session(s)`)

    // 3. live: every new session from now on, subagents included (REG-7)
    const watcher = new SessionWatcher(ctx)
    watcher.start((sessionID) => void considerLive(sessionID).catch((e) => log.warn("consider failed", e)))

    log.info(`masp plugin ready; server=${options.server} location=${ctx.location.directory}`)
    return () => {
      watcher.stop()
      queue.stop()
    }
  },
})
```

Three details to confirm in the first implementation spike, because the public docs state the event type names but not every payload shape: (1) the property on the `session.created` event that carries the session id, (2) the exact shape of `ctx.session.list` paging (`items` and `cursor.next` are used below as in the docs' example), and (3) that `ctx.session.list` without a `directory` returns sessions from every project, which backfill relies on. `SessionWatcher.sessionIDFrom(event)` and `Backfill.pages()` are the only places that touch these shapes.

**Spike results (recorded 2026-10-28/29, against `@opencode/plugin` 2.2.0, `@opencode/cli` 2.2.0 and the desktop-bundled CLI 2.0.28):**

| Question | Answer | Consequence in code |
|---|---|---|
| (1) event payload | `event.data.sessionID`, `event.data.parentID?`, `event.data.location.directory` | `SessionWatcher` reads `event.data` |
| (2) paging shape | `{ data: SessionInfo[], cursor: { next?: string \| null } }`, not `items` | `Backfill.listAll` follows `cursor.next` |
| (3) all projects | Yes: omitting `directory` lists every project; the `archived` flag is accepted | Two passes (default and `archived: true`), deduplicated by id |
| (4) found later: `ctx.session.list` is **absent** on OpenCode < 2.2.0 (the desktop app bundles 2.0.28) | The plugin runs inside OpenCode's background service, whose HTTP API `GET /api/session?limit&cursor&archived` returns the same shape for every project, with Basic auth `opencode:<password>`; the service's `url` and `password` are in `$XDG_STATE_HOME/opencode/service.json` (default `~/.local/state/opencode/service.json`) | `lister.ts` provides `httpSessionLister`; `Backfill` uses `ctx.session.list` when present, else this fallback, else reports `BackfillUnsupported`. Verified on 2.0.28: 42 historical sessions across 3 projects, all 22 subagents linked |
| (5) found later: OpenCode watches a loaded plugin's entry file and **reloads the plugin when it changes** | A `masp setup` that copies a newer bundle into `~/.masp/plugin` takes effect without restarting OpenCode; the reloaded plugin runs drain → backfill → watch again, which is idempotent | No code change; documented so an upgrade is not followed by an unnecessary restart |
| (6) found later: a location's plugin runtime loads when the location is **activated** (project opened in the TUI/desktop, or `GET /api/plugin?location[directory]=…`), not when a session is created over the API | Sessions created before the plugin loaded fire no `session.created`; only backfill covers them, which is why (4) matters on older runtimes | Integration tests activate explicitly (`helpers/opencode.ts`) |

### 7.5 Watcher (`watcher.ts`)

```ts
export class SessionWatcher {
  private controller = new AbortController()
  constructor(private ctx: PluginContext) {}

  start(onSession: (sessionID: string) => void) {
    const { signal } = this.controller
    void (async () => {
      try {
        for await (const event of this.ctx.event.subscribe({ types: ["session.created"], signal })) {
          const id = SessionWatcher.sessionIDFrom(event)
          if (id) onSession(id)
        }
      } catch (e) {
        if (!signal.aborted) log.warn("event stream ended", e)
      }
    })()
  }

  stop() { this.controller.abort() }

  // the only place that depends on the event payload shape
  static sessionIDFrom(event: { type: "session.created" } & Record<string, unknown>): string | undefined {
    const anyEvent = event as any
    return anyEvent.sessionID ?? anyEvent.data?.sessionID ?? anyEvent.properties?.sessionID ?? anyEvent.data?.id
  }
}
```

### 7.6 Filter and builder

```ts
export class SessionFilter {
  constructor(private directory: string) {}
  // Live events only. Subagent child sessions (s.parentID present) are accepted: every session is an Agent (REG-7).
  // There is deliberately no age check: history is registered by Backfill, not rejected.
  acceptsLive(s: SessionInfo): boolean {
    return s.location.directory === this.directory       // one plugin instance sends each live event
  }
}

export class RegistrationBuilder {
  constructor(private hostVersion: string) {}
  build(s: SessionInfo, origin: Origin): RegisterRequest {
    return {
      platform: "opencode",
      host_session_id: s.id,
      host_parent_session_id: s.parentID,                 // present => the server links it to the parent Agent
      handle: this.handleFor(s.id),
      title: s.title,
      directory: s.location.directory,
      project_id: s.projectID,
      model: s.model ? { providerID: s.model.providerID, id: s.model.id } : undefined,
      host_version: this.hostVersion,
      host_created_at: s.time.created,
      host_updated_at: s.time.updated,
      origin,
      idempotency_key: s.id,
    }
  }
  handleFor(sessionID: string): string {
    return "@opencode-" + sha256hex(sessionID).slice(-4)
  }
}
```

### 7.6a Backfill (`backfill.ts`)

```ts
export class Backfill {
  constructor(
    private ctx: PluginContext,
    private store: PluginStore,
    private builder: RegistrationBuilder,
    private queue: RegistrationQueue,
  ) {}

  // Registers every session OpenCode knows about, all projects, oldest first. Safe to run on every start.
  async run(): Promise<number> {
    const sessions: SessionInfo[] = []
    for await (const page of this.pages()) sessions.push(...page)
    sessions.sort((a, b) => a.time.created - b.time.created)     // parents before children

    let enqueued = 0
    for (const s of sessions) {
      if (await this.store.getAgent(s.id)) continue
      if (await this.store.getPending(s.id)) continue
      await this.queue.enqueue(this.builder.build(s, "backfill"))
      enqueued++
    }
    await this.store.setBackfillDone(Date.now(), enqueued)
    return enqueued
  }

  // the only place that depends on ctx.session.list paging; no directory filter => all projects
  private async *pages(): AsyncGenerator<SessionInfo[]> {
    let cursor: string | undefined
    do {
      const page = await this.ctx.session.list({ limit: 100, cursor })
      yield page.items
      cursor = page.cursor?.next
    } while (cursor)
  }
}
```

The queue sends sequentially in enqueue order, so the oldest session is registered first and `GET /` fills from the bottom up as the user watches. Failures follow §6.2: a historical session is never dropped, only retried.

### 7.7 Queue (`queue.ts`)

```ts
export class RegistrationQueue {
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  private stopped = false
  constructor(private client: MainSpaceClient, private store: PluginStore) {}

  async enqueue(req: RegisterRequest) {
    await this.store.setPending(req.host_session_id, req)
    void this.attempt(req, 0)
  }

  async drain() {
    for (const req of await this.store.scanPending()) void this.attempt(req, 0)
  }

  stop() {
    this.stopped = true
    for (const t of this.timers.values()) clearTimeout(t)
    this.timers.clear()
  }

  private async attempt(req: RegisterRequest, n: number) {
    if (this.stopped) return
    const out = await this.client.register(req)
    if (out.kind === "ok") {
      await this.store.setAgent(req.host_session_id, { agentID: out.value.agent_id, registeredAt: Date.now() })
      await this.store.removePending(req.host_session_id)
      if (n > 0) log.info(`registered ${req.host_session_id} after ${n} retries`)
      return
    }
    if (out.kind === "permanent") {
      log.error(`registration rejected for ${req.host_session_id}`, out.issues)
      await this.store.removePending(req.host_session_id)
      return
    }
    if (n === 0) log.info(`MainSpace unreachable (${out.reason}); will retry`)
    const t = setTimeout(() => void this.attempt(req, n + 1), this.delay(n))
    this.timers.set(req.host_session_id, t)
  }

  private delay(n: number) {
    const base = Math.min(30_000, 1_000 * 2 ** n)
    return Math.round(base * (0.8 + Math.random() * 0.4))
  }
}
```

### 7.8 Client (`client.ts`)

```ts
export type RegisterOutcome =
  | { kind: "ok"; value: RegisterResponse }
  | { kind: "permanent"; status: 400; issues: unknown }
  | { kind: "retryable"; reason: string }

export class MainSpaceClient {
  constructor(private base: string, private timeoutMs: number) {}

  async register(req: RegisterRequest): Promise<RegisterOutcome> {
    try {
      const res = await fetch(`${this.base}/v1/agents`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(req),
        signal: AbortSignal.timeout(this.timeoutMs),
      })
      if (res.status === 201 || res.status === 200) {
        return { kind: "ok", value: RegisterResponse.parse(await res.json()) }
      }
      if (res.status === 400) return { kind: "permanent", status: 400, issues: await res.json().catch(() => null) }
      return { kind: "retryable", reason: `HTTP ${res.status}` }
    } catch (e) {
      return { kind: "retryable", reason: (e as Error).message }
    }
  }
}
```

### 7.9 Server class structure

```mermaid
classDiagram
    class Config {
      +port: number = 8787
      +host: string = "127.0.0.1"
      +dataDir: string = "~/.masp"
      +allowRemote: boolean = false
      +fromEnv() Config$
    }
    class Repository {
      <<interface>>
      +transaction(fn) T
      +findAgentByHostSession(platform, hostSessionID) AgentRow|undefined
      +insertAgent(row: AgentRow) void
      +linkWaitingChildren(platform, hostSessionID, parentAgentID) AgentRow[]
      +listAgents(opts: ListOpts) AgentRow[]
      +getAgent(id) AgentRow|undefined
      +appendEvent(row: EventRow) number
      +listEvents(since, limit) EventRow[]
      +ensurePrincipal(id, name) void
    }
    class SqliteRepository {
      -db: Database
      +open(path) SqliteRepository$
      +migrate() void
    }
    class Ledger {
      -repo: Repository
      +append(e: NewEvent) EventRow
    }
    class RegistryService {
      -repo: Repository
      -ledger: Ledger
      +register(req: RegisterRequest) RegisterResult
      +list(opts) AgentPublic[]
      +get(id) AgentPublic|undefined
    }
    class App {
      +createApp(deps: {registry, repo, version}) Hono
    }
    Repository <|.. SqliteRepository
    Ledger --> Repository
    RegistryService --> Repository
    RegistryService --> Ledger
    App --> RegistryService
```

`Repository` is an interface from day one so the Postgres adapter of a later box (HLD §15.4) slots in without touching `RegistryService`. Box 1 ships only `SqliteRepository`.

### 7.10 Server entry (`cli.ts` and `server.ts`)

```ts
// cli.ts
const config = Config.fromEnv()
if (config.host !== "127.0.0.1" && !config.allowRemote) {
  console.error("Box 1 has no authentication; refusing to bind to a non-loopback address without MASP_ALLOW_REMOTE=1")
  process.exit(2)
}
const repo = SqliteRepository.open(join(config.dataDir, "masp.db"))
repo.migrate()
repo.ensurePrincipal("prn_local", os.userInfo().username)
const registry = new RegistryService(repo, new Ledger(repo))
const app = createApp({ registry, repo, version: VERSION })
serve({ fetch: app.fetch, hostname: config.host, port: config.port })
console.log(`MainSpace listening on http://${config.host}:${config.port}  (data: ${config.dataDir})`)
```

```ts
// server.ts
export function createApp(deps: Deps) {
  const app = new Hono()
  app.use("*", async (c, next) => { await next(); c.header("X-MASP-Version", deps.version) })
  app.route("/v1/agents", agentsRoutes(deps))
  app.route("/v1/events", eventsRoutes(deps))
  app.route("/healthz", healthRoutes(deps))
  app.route("/", uiRoutes(deps))
  return app
}
```

### 7.11 Routes (`routes/agents.ts`)

```ts
export function agentsRoutes({ registry }: Deps) {
  const r = new Hono()
  r.post("/", async (c) => {
    const parsed = RegisterRequest.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: "VALIDATION", issues: parsed.error.issues }, 400)
    const result = registry.register(parsed.data)
    return c.json(result.body, result.created ? 201 : 200)
  })
  r.get("/", (c) => {
    const limit = clamp(Number(c.req.query("limit") ?? 100), 1, 500)
    const { agents, next_cursor } = registry.list({ limit, cursor: c.req.query("cursor"), directory: c.req.query("directory") })
    return c.json({ agents, next_cursor })
  })
  r.get("/:id", (c) => {
    const a = registry.get(c.req.param("id"))
    return a ? c.json(a) : c.json({ error: "NOT_FOUND" }, 404)
  })
  return r
}
```

---

## 8. Configuration

### 8.1 Plugin options (`opencode.jsonc`)

| Option | Type | Default | Meaning |
|---|---|---|---|
| `server` | string (URL) | `http://127.0.0.1:8787` | MainSpace base URL |
| `requestTimeoutMs` | integer | `5000` | Per-attempt HTTP timeout |

Unknown options are rejected at `setup` with a clear log line; the plugin then runs with defaults rather than refusing to load.

### 8.2 Server environment

| Variable | Default | Meaning |
|---|---|---|
| `MASP_PORT` | `8787` | Listen port |
| `MASP_HOST` | `127.0.0.1` | Listen address; non-loopback requires `MASP_ALLOW_REMOTE=1` |
| `MASP_DATA_DIR` | `~/.masp` | Directory for `masp.db` (created with mode `0700`) |
| `MASP_LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` |

No other configuration exists in Box 1.

---

## 9. Error handling and logging

| Where | Condition | Behaviour |
|---|---|---|
| Plugin `setup` | Options invalid | Log `warn`, use defaults |
| Plugin `setup` | `ctx.session.list` fails part-way through backfill | Log `warn`, keep what was enqueued, do not write `backfillDone`, still subscribe; the next start retries the pass |
| Plugin watcher | Event stream ends unexpectedly | Log `warn`; resubscribe after 5 s (bounded by the abort signal) |
| Plugin `consider` | `ctx.session.get` throws (session removed before we read it) | Log `debug`, drop |
| Plugin queue | Network error or 5xx | Retry per §6.2, never abandon |
| Plugin queue | 400 | Log `error` with issues, remove pending |
| Server | Invalid JSON or schema | 400 with issues |
| Server | SQLite `SQLITE_BUSY` after 5 s busy timeout | 503 `DB_UNAVAILABLE` |
| Server | Unhandled exception | 500 `{ "error": "INTERNAL" }`, stack to log, request id in both |

Logs never contain the agent key. Plugin logs use the `[masp]` prefix so they are easy to filter in `~/.local/share/opencode/log/opencode.log` with `role=server`.

---

## 10. Security notes for Box 1

- Loopback only, no auth: acceptable because the only client is a plugin on the same machine and the data is the user's own session list. The bind guard in §5.7 prevents accidental exposure.
- The agent key is minted (F-01) so the identity model is real from the first box, returned once, stored hashed. Nothing in Box 1 consumes it; Box 2 (heartbeat and MCP) will.
- A subagent gets its **own** key. The parent's key is never returned to the child, never stored on the child's row, and never used on the child's behalf. In Box 1 the parent-child link is informational (`parent_agent_id`); Box 2 makes it the delegation path by letting the parent mint attenuated keys for the child (KEY-8).
- No deletion paths exist. `session.deleted` and `session.archived` are deliberately not subscribed in Box 1; presence is a Box 2 concern.
- The HTML page escapes every field before rendering (titles and directories are user-controlled strings).
- Dependencies are pinned; `npm audit` runs in CI; the published packages carry a provenance attestation.

---

## 11. Test plan

Governed by HLD §17.1. Summary of the rules as they apply here: tests never live under `src/`; one unit test file per core function, no approval needed, target about one per 200 lines of real code; integration tests only in `test-integration/`, only for core functions and the public API, and **each one needs the owner's approval with a written reason before it is created**; `TESTING.md` is updated in the same change as any code or test change; every code path has an `AGENTS.md`.

### 11.1 Core functions (the only unit-test targets)

Named here and repeated in each directory's `AGENTS.md`. Nothing else in Box 1 gets a unit test.

| Package | Core function | Why it is core |
|---|---|---|
| `mainspace` | `RegistryService.register` | The one state-changing operation in Box 1: idempotency, key minting, parent resolution, presence, the two ledger events |
| `mainspace` | `RegistryService.list` | The one read the UI and plugin depend on: ordering, filters, cursor |
| `mainspace` | `SqliteRepository.linkWaitingChildren` | The only `UPDATE` in Box 1; must touch exactly the waiting rows and no others |
| `opencode-masp` | `SessionFilter.acceptsLive` | Decides which live events become registrations (directory match, children accepted) |
| `opencode-masp` | `RegistrationBuilder.build` | The mapping from `Session.Info` to the wire contract; every field, `origin`, `host_parent_session_id` |
| `opencode-masp` | `RegistrationQueue.attempt` | Durability and retry: backoff, never abandon, 400 handling, pending/agents bookkeeping |
| `opencode-masp` | `Backfill.run` | All history, oldest first, skip known, `backfillDone` only on a complete pass |

Not core, therefore not unit-tested: routes (thin delegation, covered by I1), `cli.ts`, `config.ts`, `crypto.ts` (standard library calls), `SessionWatcher` (one `for await`, covered by I1), `MainSpaceClient` (one `fetch`, covered by I1 and I2), `PluginStore` (thin wrapper), `Ledger.append` (one `INSERT`, exercised by every `register` test), `ui.ts`.

### 11.2 Unit tests (7 files, no approval needed)

| File | Target | Cases kept (minimal) |
|---|---|---|
| `mainspace/test/register.test.ts` | `RegistryService.register` | live → 201, `online`, `agent.registered` then `agent.online` with actor = agent; backfill → `offline`, `agent.registered` only, `last_seen = host_updated_at`; second call → 200, no key; subagent with parent present → linked; subagent with parent absent → null; key stored hashed, absent from all payloads |
| `mainspace/test/list.test.ts` | `RegistryService.list` | order by `last_seen DESC` (activity moves an Agent up); `kind`, `origin`, `parent_agent_id` filters; cursor round-trip; no `agent_key_hash` in output |
| `mainspace/test/linkWaitingChildren.test.ts` | `SqliteRepository.linkWaitingChildren` | links only rows with matching `host_parent_session_id` and null parent; returns them; leaves others untouched |
| `opencode-masp/test/acceptsLive.test.ts` | `SessionFilter.acceptsLive` | same directory → true (parent or child, any age); other directory → false |
| `opencode-masp/test/build.test.ts` | `RegistrationBuilder.build` | full field mapping for a thread and for a child; `origin` passthrough; handle format |
| `opencode-masp/test/attempt.test.ts` | `RegistrationQueue.attempt` | ok → `agents/` set, `pending/` removed; retryable → backoff sequence 1,2,4,8,16,30,30 s with jitter bounds; 400 → `pending/` removed, no retry; `stop()` clears timers |
| `opencode-masp/test/backfillRun.test.ts` | `Backfill.run` | three pages across two projects all enqueued oldest first; known sessions skipped; listing failure → `backfillDone` not written |

Measured (`npm run test:ratio`, v0.5): `mainspace` 688 lines / 3 tests = 229; `opencode-masp` 419 lines / 4 tests = 105; `shared` 121 lines, no core functions. Both within the T3 bounds. Do not add tests to change the number.

### 11.3 Integration tests (this round: 10 small ones, each requires owner approval before it is written)

Each test is **one path or one operation**, so it is short to read, short to approve, and fails for one reason. **S-tests** (I1–I8) start a real `masp serve` on a temp data dir and speak HTTP; they need no OpenCode and run in seconds. **P-tests** (I9–I10) also load the plugin into a real OpenCode service. Status is recorded in `TESTING.md`; a file may be created in `test-integration/` only after its row is marked `approved`.

| Id | Exercises | Why it must exist | Proves |
|---|---|---|---|
| **I1** `serve-health` | `masp serve` on a temp dir; `GET /healthz` → 200 `{ok, db:"ok"}`; `X-MASP-Version` header | Proves the built CLI boots, finds `schema.sql` in `dist/`, migrates a fresh file, and binds loopback. Nothing else runs the real binary | A8 |
| **I2** `register-live` | `POST /v1/agents` (live) → 201 with `agent_key`; `GET /v1/agents/{id}` → 200 `presence: online` | The one write path through the real HTTP stack and file-backed SQLite (unit tests use `:memory:`) | A1, A6 |
| **I3** `register-replay` | Same body twice → 200, `created: false`, no `agent_key` | The UNIQUE index and the 200 mapping on disk, not only in memory | A3, A6 |
| **I4** `register-invalid` | Body missing `handle` → 400 `{error: "VALIDATION", issues}` | The only test of the route's 400 mapping; the service test never sees an invalid body | — |
| **I5** `register-backfill` | `origin: "backfill"` → `presence: offline`, `last_seen = host_updated_at`; `GET /v1/events?subject_id=` shows `agent.registered` only | "Recorded but not alive" end to end, including that no `agent.online` leaks through the real stack | A7, A9 |
| **I6** `subagent-link` | Parent then child → child linked; child then parent → child updated and `agent.parent_linked` in events | The only `UPDATE` in the system, on a real file with real transaction boundaries | A5, A5b |
| **I7** `agents-list` | Three agents; default order; each filter; cursor page 2; `GET /v1/agents/agt_missing` → 404 | Every read path of the agents resource through real query-string parsing | A2 |
| **I8** `events-and-page` | `GET /v1/events` default, `since`, `type`, `subject_id`; `GET /` HTML contains both handles | The ledger read path and the page: the two things a human looks at | A2, A7 |
| **I9** `plugin-live-session` | Plugin in a real OpenCode service pointed at a running `masp serve`; create one session via the OpenCode API; row `origin: live` within 2 s | The only test that proves the OpenCode event name, the `Session.Info` shape, and the plugin's HTTP call line up; unit tests fake all three | A1, A2 |
| **I10** `plugin-backfill` | Seed 5 sessions in one project before installing the plugin; install; 5 rows `backfill`/`offline`, oldest first | "All previous sessions visible" rests on `ctx.session.list` behaviour the docs do not state | A9 |

Next round (deferred, each to be proposed with its own reason): **I11** `plugin-retry` (server down → up → row within 30 s; A4), **I12** `plugin-subagent` (spawned subagent → linked row; A5), **I13** `plugin-backfill-projects` (two projects, child-before-parent pair; A5b, A9), **I14** `plugin-multi-location` (one `POST` across two open locations; unload stops timers).

### 11.3a Coverage matrix: every unique API path and operation (T5)

One approved integration test per unique path or operation. CI fails if a path exists in code and is missing here (as mirrored in `TESTING.md`).

| Path or operation | Covered by | Status |
|---|---|---|
| `GET /healthz` | I1 | pending |
| `POST /v1/agents` live → 201 | I2 | pending |
| `GET /v1/agents/{agent_id}` 200 | I2 | pending |
| `POST /v1/agents` replay → 200 | I3 | pending |
| `POST /v1/agents` invalid → 400 | I4 | pending |
| `POST /v1/agents` backfill → offline | I5 | pending |
| server: subagent with parent present → linked | I6 | pending |
| server: subagent before parent → `agent.parent_linked` | I6 | pending |
| `GET /v1/agents` default order, filters, cursor | I7 | pending |
| `GET /v1/agents/{agent_id}` 404 | I7 | pending |
| `GET /v1/events` default, `since`, `type`, `subject_id` | I8 | pending |
| `GET /` | I8 | pending |
| plugin: live registration on `session.created` | I9 | pending |
| plugin: backfill existing sessions, oldest first | I10 | pending |
| plugin: retry after outage, `pending/` survives reload | I11 | deferred |
| plugin: subagent registered with parent present | I12 | deferred |
| plugin: backfill across projects, child-before-parent linked | I13 | deferred |
| plugin: live event for another location ignored | I14 | deferred |
| plugin: unload stops timers and stream | I14 | deferred |

After this round every server path is covered; the four deferred rows are all plugin behaviours that need a second OpenCode scenario each.

### 11.4 CI gates

| Gate | Enforces |
|---|---|
| No `*.test.*` or test-framework imports under any `src/` | T1 |
| Every file under `packages/*/test/` is listed in `TESTING.md` with its target function | T4 |
| Every file under `test-integration/` has an `approved` entry in `TESTING.md` | T6 |
| Every route in `src/routes/**` and every operation listed in the plugin's `AGENTS.md` appears in the `TESTING.md` coverage matrix (covered or `deferred`) | T5 |
| A change to `src/**` or `test*/**` without a change to `TESTING.md` fails | T7 |
| Every package and every `src/` subdirectory has an `AGENTS.md` | T8 |
| Lines-of-real-code and unit-test count printed per package; ratio above 1 per 100 lines fails, below 1 per 400 lines warns | T3 |
| Whole suite runs with network egress blocked | A8, F-22 |

### 11.5 `TESTING.md` shape (initial content for Box 1)

```markdown
# MASP test registry
Updated with every code change (HLD §17.1, T7).

## Real code (measured by `npm run test:ratio`)
| package | lines | unit tests | ratio |
| mainspace | — | 3 | — |
| opencode-masp | — | 4 | — |
| shared | — | 0 (schemas only) | — |

## Unit tests (T2, T4)
| file | core function |
| packages/mainspace/test/register.test.ts | RegistryService.register |
| ... (one row per file above) |

## Integration tests (T5, T6)
| id | file | exercises | why it exists | proves | status | approved by / date |
| I1 | test-integration/I1-register-live.test.ts | ... | ... | A1 A2 A5 A7 | pending | — |
| I2 | ... | ... | ... | A4 | pending | — |
| I3 | ... | ... | ... | A9 A5b | pending | — |
| I4 | (not yet proposed) | POST /v1/agents 400 | ... | — | deferred | — |
| I5 | (not yet proposed) | GET /v1/agents filters, GET /v1/agents/{id} | ... | — | deferred | — |
| I6 | (not yet proposed) | GET /v1/events, GET /healthz | ... | — | deferred | — |
| I7 | (not yet proposed) | multi-location plugin, unload | ... | — | deferred | — |

## Coverage matrix (T5): every unique API path and operation
| path or operation | covered by | status |
| POST /v1/agents (201) | I1 | pending |
| ... (one row per entry in LLD §11.3a) |
```

---

## 12. Delivery plan

| Step | Output | Done when |
|---|---|---|
| 0a. Approvals | Owner approves or rejects I1–I10 (§11.3) in `TESTING.md` | Each row marked `approved` or removed |
| 0b. Scaffold | Repo-level `AGENTS.md`, `TESTING.md`, `test-integration/AGENTS.md`, package `AGENTS.md` files, CI gates (§11.4) | CI runs green on an empty workspace |
| 0c. Spike (half a day) | Confirm the `session.created` payload field, the `ctx.session.list` paging shape, and that `session.list` without `directory` spans all projects, against the installed `@opencode/plugin` types; record all three in §7.4 | Types compile, one manual registration logged, a cross-project listing observed |
| 1. `@masp/shared` | Zod contracts, ids | Builds; no unit tests (schemas only, per its `AGENTS.md`) |
| 2. `masp` server | Schema, repository, registry, ledger, routes, UI, CLI; `AGENTS.md` per `src/` subdirectory | The 3 server unit tests green; `masp serve` runs; page renders; `TESTING.md` updated with measured line counts |
| 3. `opencode-masp` plugin | Store, watcher, filter, builder, queue, client, entry | The 4 plugin unit tests green; `TESTING.md` updated |
| 4. Integration | Only the approved I-tests, in `test-integration/` | Approved I-tests green; A1 to A9 green; ratio gate within bounds |
| 4b. Coverage close-out | Propose I11–I14 (§11.3) for approval; implement the approved ones | Every row of the coverage matrix is covered by an approved test or marked accepted-uncovered by the owner |
| 5. Publish | `masp` and `opencode-masp` on npm; README with the three-line install | A machine with existing OpenCode history completes §2 and sees **all its previous threads** plus the first new one on `GET /` |

Estimated effort: one engineer, one week.

---

## 13. What Box 2 adds (for orientation only)

Heartbeat and presence (`session.idle`, `session.deleted`, `session.archived` events plus a 30 s timer), the `~/.masp/agents.json` key store, the MCP server with `masp_register` and `masp_heartbeat`, and the first capability keys: `ws:<id>:member`, and the parent-to-subagent delegation (KEY-8) in which the plugin, on `session.created` for a child, has the parent mint the child an attenuated key so the subagent can act on the parent's workspace under its own identity. None of it changes the Box 1 schema except adding columns and events; the `parent_agent_id` link Box 1 records is what Box 2 builds the delegation on.
