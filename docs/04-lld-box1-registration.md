# MASP Box 1: Low-Level Design, Registration (OpenCode, Claude Code)

**Document 4 of 4** | Status: Draft v1.0 | Date: 2026-10-29
Companion documents: [01-viability-and-upgrade.md](01-viability-and-upgrade.md) (F-01, F-21, F-22, REG-6, REG-7, INS-1), [02-design-architecture.md](02-design-architecture.md) (§16 platform matrix), [03-high-level-design.md](03-high-level-design.md) (§7.3 shim, §16 installer, §17.1 testing rules, §18 TypeScript). Where this document is more specific than the HLD, this document wins for Box 1.

Changes: v0.2–v0.7 built and shipped OpenCode registration (0.1.0 → 0.3.1): subagents as Agents, backfill of all history, `agent.registered` versus `agent.online`, derived presence, activity reports, titles after registration, listing by last use, `masp setup` / `doctor` / `service`, 18 approved integration tests. **v1.0 (this overhaul) generalises Box 1 from "OpenCode registration" to "registration on every supported platform"**: the server, contract, UI and tests are platform-agnostic; each platform is an *adapter* with the same five duties; Part B records the OpenCode adapter as built; Part C designs the Claude Code adapter (hooks plus transcript backfill, facts verified against Claude Code 2.1.308 and the official hooks reference); Part D restructures packages (`adapter-core`, `adapters/*`), tests (`test-integration/{server,opencode,claude-code}`) and the dashboard for N platforms. Box 2 remains on hold.

---

# Part A: the registration core (platform-agnostic)

## 1. Scope

Box 1 is the smallest thing that proves the identity model end to end, now for more than one host:

1. **One installation.** `masp setup` finds every supported agent platform on the machine and wires each one; one local process (`masp serve`) is the registry.
2. **Every session on every supported platform registers an Agent** the moment it starts, subagents included, with no action from the user or the model.
3. **Every Agent is visible in MainSpace immediately**, with its platform, in one list, one dashboard, one ledger.
4. **Every session the platform already has is backfilled** on first setup, so history from every platform is in one place, and it stays there after the platform's own retention sweep has deleted it.

Supported in this box: **OpenCode** (shipped, 0.1.0+) and **Claude Code** (this overhaul, 0.4.0). Everything else in the HLD is out of scope: no MCP server, no tools, no workspaces, no messages, no inbox, no heartbeat, no capability keys beyond the agent key, no OAuth, no Postgres. The structure leaves room for Cursor, Codex CLI and Gemini CLI as further adapters without touching the core.

### 1.1 Definitions

| Term | Meaning in Box 1 |
|---|---|
| **Platform** | A product that runs coding-agent sessions. Enum value on every Agent: `opencode`, `claude-code`. |
| **Host session** | The platform's own unit of exclusive context: an OpenCode session (`ses_…`), a Claude Code session (`session_id`, a UUID) or Claude Code subagent (`agent_id`). Its native id is `host_session_id`; the parent's native id, when the platform exposes one, is `host_parent_session_id`. |
| **Agent** | Per F-01 and REG-7: one host session is one Agent, subagents included, on every platform. Identified by `agent_id`; holds an agent key minted once at registration. |
| **Adapter** | The platform-side program that turns the platform's events and history into registrations and activity reports. One per platform. OpenCode: an in-process plugin. Claude Code: a hook script spawned per event. |
| **Adapter core** | The code every adapter shares: request building, the durable retry queue, the activity reporter, the MainSpace client. Package `@masp/adapter-core`. |
| **Principal** | A single local Principal `prn_local`, created automatically. Box 1 is single-user. |
| **MainSpace** | The `masp serve` process: SQLite, one HTTP listener on `127.0.0.1:8787`. Knows platforms only as an enum value and a handle prefix. |

### 1.2 The adapter contract

"Supporting a platform" means delivering these five duties through whatever mechanism the platform offers. The server never changes for a new platform beyond adding its enum value.

| Duty | What the adapter must do | OpenCode mechanism | Claude Code mechanism |
|---|---|---|---|
| **D1 Live registration** | Register a host session as soon as it exists, with `origin: live`, `host_parent_session_id` for a subagent | `session.created` event (plugin runtime) | `SessionStart` and `SubagentStart` hooks |
| **D2 Backfill** | On first setup and on every later start, register every session the platform already knows, all projects, subagents included, oldest first, `origin: backfill` | `ctx.session.list`, or the service's `GET /api/session` on runtimes without it | Scan of `~/.claude/projects/**/*.jsonl` transcripts |
| **D3 Activity** | Report that a session did something, at most once per session per 30 s, so presence stays true; report a title the moment the platform sets one | `session.execution.*`, `session.step.ended`, `session.idle`, `session.status`, `session.usage.updated`, `session.inbox.enqueued`; `session.renamed` for titles | `UserPromptSubmit`, `Stop`, `SubagentStop`, `SessionEnd` hooks; title read from the transcript's `custom-title` / `ai-title` record on `Stop` |
| **D4 Durability** | Never lose a registration because MainSpace was down: persist before sending, retry until `201`/`200`, drop only on `400` | `ctx.storage` `pending/*`, in-process backoff timers | `~/.masp/claude-code/pending/*.json`, drained at the start of every hook invocation |
| **D5 Setup and health** | Be installed, configured and verified by `masp setup` and `masp doctor` without hand-editing | `opencode.jsonc` `plugins` entry; `masp setup` restarts the service | `~/.claude/settings.json` `hooks` entries; no restart (hooks load per session) |

### 1.3 Acceptance criteria

Criteria A1–A9 are the original OpenCode set and hold for every platform where the mechanism exists; A10–A14 are added by this overhaul.

| # | Criterion | How it is checked |
|---|---|---|
| A1 | After installation, starting a new session on a supported platform creates a row in `agent` within 2 seconds | I9 (OpenCode), I19 (Claude Code) |
| A2 | The row appears in `GET /` and `GET /v1/agents`, with its `platform` | I8, I7 |
| A3 | The same host session seen twice creates exactly one Agent | Unique `(platform, host_session_id)`; I3 |
| A4 | If MainSpace is down when a session starts, it is registered when MainSpace returns, without user action | I11 (OpenCode), I20 (Claude Code) |
| A5 | A subagent creates its own Agent with `parent_agent_id` and `kind = "subagent"` | I6, I12, I19 |
| A5b | A child that registers before its parent is linked when the parent registers | I6, I13 |
| A6 | The agent key is returned exactly once and stored only hashed | I2, I3 |
| A7 | Every registration is a ledger event; `agent.registered` is recorded, `agent.online` is alive (actor the Agent) | I5, I8, I18 |
| A8 | Nothing needs network access beyond `127.0.0.1` | CI runs with egress blocked |
| A9 | On first setup, every session the platform already has (all projects, subagents included) is registered with `origin: backfill` | I10, I13 (OpenCode), I21 (Claude Code) |
| **A10** | A Claude Code session, interactive or `claude -p`, registers on `SessionStart` with `platform: claude-code`, handle `@claude-…`, `directory = cwd`, model from the hook input | I19; manual M1 on the owner's machine |
| **A11** | A Claude Code subagent registers on `SubagentStart` as `kind: subagent`, `host_session_id = agent_id`, parent the session that spawned it, title the agent type | I19 |
| **A12** | Claude Code history is backfilled from transcripts: id from the filename, `cwd`/timestamps/version/model/title from the records, subagents from `<session>/subagents/`; orphaned and superseded transcript copies are skipped; a session Claude Code later deletes by its 30-day sweep remains in MASP | I21 |
| **A13** | Adding the Claude Code adapter changes nothing in `packages/mainspace/src/services` except per-platform counts, and nothing in `db/` | Code review; the register unit test runs unchanged with `platform: "claude-code"` |
| **A14** | The dashboard shows each Agent's platform, filters by platform, and counts per platform; `masp doctor` reports every detected platform | I8, I22 |

---

## 2. Installation (the one step)

```text
npm i -g ./kfhfardin-masp-0.4.0.tgz      # from the GitHub Release (private); see DEPLOY.md
masp setup                                # detects OpenCode and Claude Code, wires both, starts MainSpace

✓ MainSpace running       http://127.0.0.1:8787
✓ OpenCode 2.0.28         plugin installed, opencode.jsonc updated, service restarted
✓ Claude Code 2.1.308     hooks installed in ~/.claude/settings.json; 129 existing sessions backfilling
```

`masp setup --platform opencode|claude-code` limits it to one; `--server URL` points both adapters at a remote MainSpace and starts nothing locally; `--no-restart` leaves OpenCode's service alone. `masp setup` is idempotent: running it again rewrites nothing that is already right.

### 2.1 Installation topology

```mermaid
flowchart LR
    subgraph user["Developer machine"]
        subgraph oc["OpenCode service"]
            occore["OpenCode core<br/>sessions, event bus"]
            plug["opencode adapter (plugin)<br/>~/.masp/opencode/plugin.js"]
            occore -->|"session.* events"| plug
        end
        subgraph cc["Claude Code (each session, each subagent)"]
            cccore["Claude Code core"]
            hook["claude-code adapter (hook)<br/>node ~/.masp/claude-code/hook.js<br/>spawned per event, exits"]
            cccore -->|"SessionStart, SubagentStart, Stop… on stdin"| hook
            transcripts[("~/.claude/projects/**<br/>transcripts")]
            hook -. "backfill, titles" .-> transcripts
        end
        subgraph ms["masp serve (MainSpace)"]
            http["HTTP 127.0.0.1:8787<br/>POST /v1/agents, POST /v1/agents/{id}/activity, GET …"]
            db[("~/.masp/masp.db")]
            http --> db
        end
        plug -->|"HTTP (localhost)"| http
        hook -->|"HTTP (localhost)"| http
        browser["Browser<br/>http://127.0.0.1:8787/"] --> http
        setup["masp setup / doctor"] -. "writes opencode.jsonc,<br/>~/.claude/settings.json" .-> oc
        setup -.-> cc
    end
```

---

## 3. Component design

```mermaid
flowchart TB
    subgraph core["@masp/adapter-core (shared by every adapter)"]
        build["buildRequest helpers<br/>handleFor(platform, id)"]
        queue["RegistrationQueue<br/>durable; retry: timers or next-drain"]
        act["ActivityReporter<br/>30 s throttle per session; titles unthrottled"]
        client["MainSpaceClient<br/>register, activity"]
        store["AdapterStore (interface)<br/>agents/, pending/, throttle state"]
        fstore["FileStore<br/>AdapterStore over a directory of JSON files<br/>for any adapter that runs per event"]
        fstore -.implements.-> store
        queue --> client
        act --> client
        queue <--> store
        act <--> store
    end
    subgraph oc["adapters/opencode"]
        ocwatch["SessionWatcher"] --> ocfilter["SessionFilter"] --> ocbuild["RegistrationBuilder"] --> queue
        ocback["Backfill (session.list | HTTP)"] --> ocbuild
        ocstore["PluginStore over ctx.storage"] -.implements.-> store
    end
    subgraph cc["adapters/claude-code"]
        ccdispatch["HookDispatcher<br/>stdin JSON -> actions"] --> ccbuild["ClaudeRequestBuilder"] --> queue
        ccscan["TranscriptScanner<br/>projects/**/*.jsonl"] --> ccbuild
        ccdispatch --> act
        ccdispatch -. "new FileStore(~/.masp/claude-code)" .-> fstore
    end
    subgraph ms["masp serve"]
        router["Hono router"] --> reg["RegistryService<br/>register, list, get, touch, principal"] --> repo["SqliteRepository"]
        reg --> ledger["Ledger"] --> repo
        router --> ui["Dashboard<br/>platform facet"]
    end
    client -->|"HTTP/1.1 JSON"| router
```

### 3.1 Responsibilities

| Component | Responsibility | Not responsible for |
|---|---|---|
| **adapter-core** `RegistrationQueue` | Persist under `pending/<host_session_id>` before the first send; on success move to `agents/<host_session_id>`; on `400` drop with an error log; on anything else retry. Retry mode `timers` (long-lived process: exponential backoff 1, 2, 4, 8, 16, then 30 s, ±20 % jitter, never abandoned) or `next-drain` (short-lived process: leave pending; `drain()` at the next invocation) | Deciding what to register |
| **adapter-core** `ActivityReporter` | At most one `POST /v1/agents/{id}/activity` per session per 30 s, only for sessions already in `agents/`; a report with a title is never throttled; a failed delivery clears the throttle so the next event retries. Throttle state is in memory or in the store, per adapter | Presence (the server derives it) |
| **adapter-core** `MainSpaceClient` | `register(req)` → `ok | permanent | retryable`; `activity(agentID, at, title?)` → boolean | Retry policy |
| **adapter-core** `handleFor` | `@<prefix>-` + last four hex chars of `sha256(host_session_id)`; prefix per platform: `opencode`, `claude` | Uniqueness (display only) |
| **adapter-core** `FileStore` | The `AdapterStore` for any adapter that runs as a short-lived process: `agents.json`, `pending/<id>.json`, `activity.json` under one directory, atomic writes (temp file + rename), tolerant of a concurrent sibling process. Knows nothing about any platform; the adapter passes the directory | Which directory (the adapter decides) |
| **adapters/opencode** | D1–D4 through the plugin runtime; Part B | Anything about Claude Code |
| **adapters/claude-code** | D1–D4 through hooks and transcripts; Part C | Anything about OpenCode |
| `masp setup` / `doctor` | D5 for every detected platform; §9.5 | Running either platform |
| `RegistryService` | Validate, mint key, insert-or-return, resolve and backfill parents, derive presence, touch, count by platform, write every ledger event in the same transaction | Knowing how any platform works |
| `SqliteRepository`, `Ledger` | Persistence, append-only events | Business rules |

---

## 4. Data design

### 4.1 Entity model

Unchanged from v0.7 except that `platform` is now a real enum and the handle prefix follows it. Nothing platform-specific is stored beyond the native ids and the free-text `host_version`.

```mermaid
erDiagram
    PRINCIPAL ||--o{ AGENT : owns
    AGENT ||--o{ AGENT : "spawns (parent_agent_id)"
    AGENT ||--o{ EVENT : "actor / subject"

    AGENT {
        text id PK "agt_ + UUIDv7"
        text principal_id FK
        text parent_agent_id FK "null for top-level sessions; backfilled if the parent registers later"
        text kind "thread or subagent"
        text platform "opencode | claude-code"
        text host_session_id "OpenCode ses_…; Claude Code session_id (UUID) or subagent agent_id; UNIQUE with platform"
        text host_parent_session_id "OpenCode parentID; Claude Code session_id of the spawning session"
        text handle "@opencode-7f3a, @claude-9c21"
        text title "mirrored from the host whenever it changes"
        text directory "OpenCode location.directory; Claude Code cwd"
        text project_id "OpenCode projectID; null for Claude Code"
        text model_provider "anthropic for Claude Code"
        text model_id "claude-opus-5, …"
        text host_version "OpenCode app version; Claude Code CLI version"
        text agent_key_hash
        text origin "live or backfill"
        text presence "write-time snapshot; truth is derived from last_seen"
        integer created_at
        integer host_created_at
        integer host_updated_at
        integer last_seen
        integer first_online_at
    }
```

### 4.2 Schema

`packages/mainspace/src/db/schema.sql` as shipped in 0.3.1, plus one index for the platform facet:

```sql
CREATE INDEX IF NOT EXISTS agent_platform_idx ON agent(platform, last_seen DESC, id DESC);
```

Migrations are forward-only and idempotent (`CREATE … IF NOT EXISTS`); an existing 0.3.x database needs no data change: every row already carries `platform = 'opencode'`. Rules carried from the HLD: no `DELETE` anywhere; `event` rows are never updated; the only `UPDATE`s are `linkWaitingChildren` and `touchAgent`.

### 4.3 Platform enum and handle prefixes (`@masp/shared`)

```ts
export const Platform = z.enum(["opencode", "claude-code"])
export const HANDLE_PREFIX: Record<Platform, string> = { opencode: "opencode", "claude-code": "claude" }
```

Adding a platform is one enum value and one prefix here, plus an adapter. `RegistryService` does not branch on platform.

### 4.4 Adapter-side state

| Adapter | Where | Keys |
|---|---|---|
| OpenCode | `PluginStore` over `ctx.storage` (OpenCode's own per-plugin JSON store) | `agents/<sessionID>` `{agentID, registeredAt}`; `pending/<sessionID>` `RegisterRequest`; `backfillDone` |
| Claude Code | `FileStore` from `adapter-core` over `~/.masp/claude-code/` (the hook process is short-lived) | the generic `FileStore` keys: `agents.json` `{ "<id>": {agentID, registeredAt, …} }`, `pending/<id>.json`, `activity.json` `{ "<id>": lastReportedAt }`; plus the adapter's own files beside them: `meta.json` `{ server, hostVersion, hookPath }` written by setup, `backfill.json` `{ at, scanned, enqueued }`, `hook.log` (errors only, capped at 256 KB) |

`FileStore` is platform-agnostic: a future hook-based adapter (Cursor's stop hook, for instance) uses the same class with its own directory. Per-adapter extras such as a `titled` flag go into the record's free `meta` field, not into the store's schema. Neither store ever holds the agent key (Box 2 adds `~/.masp/agents.json`, mode 0600).

---

## 5. Interface specification

The wire contract is `@masp/shared`; both adapters and the server validate with the same Zod objects.

### 5.1 `POST /v1/agents` (register)

As in v0.7, with `platform` now `"opencode" | "claude-code"`. Field sources per platform are in Parts B and C. `handle` must match `^@[a-z0-9][a-z0-9-]{2,31}$` and, by convention, starts with the platform's prefix. Responses: `201` with `agent_key` once; `200` idempotent replay; `400 VALIDATION`; `503 DB_UNAVAILABLE`.

### 5.2 `GET /v1/agents`

Query: `limit`, `cursor`, `directory`, `parent_agent_id`, `kind`, `origin`, `presence`, **`platform`** (new). Ordered by `last_seen DESC, id DESC` (last used first); keyset cursor over the same pair. `agent_key_hash` never returned.

### 5.3 `GET /v1/agents/{agent_id}` · 5.4 `POST /v1/agents/{agent_id}/activity`

Unchanged (`ActivityRequest = { at?, title? }`; `touch` moves `last_seen` forward, mirrors the title, writes `agent.online {via: "activity"}` only on offline → online).

### 5.5 `GET /v1/events` · 5.6 `GET /healthz`

Unchanged. Event types: `agent.registered`, `agent.online`, `agent.parent_linked`. The `agent.registered` payload already carries `platform`.

### 5.7 `GET /v1/principal`

Adds `by_platform`:

```json
{ "principal_id": "prn_local", "display_name": "ana", "kind": "human", "created_at": 1761573802400,
  "agents": { "total": 172, "online": 5, "threads": 60, "subagents": 112, "history": 165,
              "by_platform": { "opencode": { "total": 43, "online": 4 }, "claude-code": { "total": 129, "online": 1 } } } }
```

### 5.8 `GET /` (dashboard)

The four views stay; the platform becomes a facet everywhere:

| View | Change |
|---|---|
| Overview | A card per platform (`OpenCode 43 · 4 online`, `Claude Code 129 · 1 online`) next to the existing cards; clicking one opens Agents filtered to it. "Recently active" shows the platform badge |
| Agents | `platform` select beside kind/origin/presence; a small platform badge after the handle (the prefix already says it; the badge makes it scannable); the detail panel lists `platform` and `host_session_id` |
| Owner | Per-platform counts in the cards |
| Ledger | Unchanged (payloads carry `platform`) |

Rendering rules unchanged: online rows bold, idle rows dimmed, every field escaped, no framework, no build step.

### 5.9 Transport

Loopback only, no auth, `X-MASP-Version` on every response, bind guard `MASP_ALLOW_REMOTE=1`. Unchanged.

---

## 6. Behaviour (core, every platform)

### 6.1 Register (`RegistryService.register`)

Unchanged from v0.7 and platform-blind: validate → find by `(platform, host_session_id)` → `200` if present → mint key, `agt_` id → kind from `host_parent_session_id` → resolve parent by `(platform, host_parent_session_id)` → in one transaction insert the row, write `agent.registered` (actor `prn_local`), write `agent.online` for `origin: live` (actor the Agent), link waiting children and write `agent.parent_linked` for each → `201`. `last_seen` is now for live, `host_updated_at` for backfill.

### 6.2 Presence, activity, titles

Presence is derived: `online` when `last_seen ≥ now − MASP_ACTIVE_WINDOW_MIN` (default 10 min). Adapters keep `last_seen` fresh through activity reports (D3). `touch` writes `agent.online {via: "activity"}` only on the offline → online transition; a title is host metadata and writes no event. Backfilled rows carry the host's own last-update time, so recently active history reads online at once.

### 6.3 Ledger semantics

| Event | Fact | actor |
|---|---|---|
| `agent.registered` | MainSpace has a record (both origins) | `prn_local` |
| `agent.online` | Alive now: live registration, or activity after being offline | the Agent |
| `agent.parent_linked` | A child registered before its parent was linked | `prn_local` |

### 6.4 Retry contract (D4)

An adapter persists the request before the first attempt and treats `201`/`200` as success, `400` as permanent (log, drop), anything else as retryable. A long-lived adapter retries on timers; a short-lived adapter retries by draining pending at its next invocation. Either way MainSpace coming back is enough; no user action.

### 6.5 Backfill contract (D2)

Every session the platform knows, every project, oldest first (parents before children), skipping ids already in `agents/` or `pending/`; `origin: backfill`; `host_created_at` and `host_updated_at` from the platform's own timestamps; safe to run on every start; a listing failure part-way leaves the "done" marker unwritten so the next start retries. Sessions registered live and found again by a later backfill return `200` and cost nothing.

### 6.6 Subagents

A subagent is registered with `host_parent_session_id` set to the parent's native id; the server resolves `parent_agent_id` or backfills it when the parent arrives (A5, A5b). The child gets its own key; the parent's key is never shared with it.

---

# Part B: the OpenCode adapter (as built, 0.1.0 → 0.3.1)

## 7. OpenCode adapter

### 7.1 Mechanism

An OpenCode V2 server plugin (`Plugin.define({ id: "masp", setup })`), loaded from the global `opencode.jsonc` by path (`~/.masp/opencode/plugin.js`, copied there by `masp setup` from the `@kfhfardin/masp` bundle, so no private registry is needed at load time). One instance per activated location; the live filter makes each event register once.

### 7.2 Field mapping

| `RegisterRequest` | Source |
|---|---|
| `platform` | `"opencode"` |
| `host_session_id` | `Session.Info.id` |
| `host_parent_session_id` | `Session.Info.parentID` when present |
| `handle` | `handleFor("opencode", id)` → `@opencode-7f3a` |
| `title` | `Session.Info.title` (empty at creation; follows on `session.renamed`) |
| `directory` | `Session.Info.location.directory` |
| `project_id` | `Session.Info.projectID` |
| `model` | `Session.Info.model` `{providerID, id}` when present |
| `host_version` | `ctx.app.version` |
| `host_created_at` / `host_updated_at` | `time.created` / `time.updated` |
| `origin` | `live` on `session.created`; `backfill` from the listing |

### 7.3 Events used

| Event | Duty | Handling |
|---|---|---|
| `session.created` | D1 | `data.sessionID`, `data.parentID?`, `data.location.directory`; live filter: this location only; `ctx.session.get` then register |
| `session.renamed` | D3 (title) | `data.title` reported immediately, unthrottled |
| `session.execution.started/succeeded/failed/interrupted`, `session.step.ended`, `session.inbox.enqueued`, `session.usage.updated`, `session.idle`, `session.status` | D3 | `data.sessionID` → throttled activity report |

### 7.4 Backfill

`ctx.session.list({ limit: 100, cursor, archived })` with no directory filter, two passes (default and `archived: true`), deduplicated, sorted by `time.created`. On runtimes without `session.list` (OpenCode < 2.2.0, including the desktop-bundled 2.0.28) the same listing comes from the background service's HTTP API, `GET /api/session?limit&cursor&archived` with Basic `opencode:<password>`, both read from `$XDG_STATE_HOME/opencode/service.json` (default `~/.local/state/opencode/service.json`). If neither is available, one warning and live-only.

### 7.5 Facts verified (spike results, 2026-10-28/29, `@opencode/plugin` 2.2.0, CLI 2.2.0 and 2.0.28)

| Fact | Consequence |
|---|---|
| `session.created` payload is `event.data.{sessionID, parentID?, location.directory}` | `SessionWatcher` reads `event.data` |
| `session.list` returns `{ data, cursor: { next } }` and spans every project when `directory` is omitted | `Backfill.listAll` follows `cursor.next` |
| `ctx.session.list` is absent before 2.2.0 | HTTP fallback (`lister.ts`); verified on 2.0.28: 42 sessions, 3 projects, 22 subagents linked |
| OpenCode reloads a plugin when its entry file changes | `masp setup` upgrades take effect without a restart |
| A location's plugin runtime loads on activation, not on API session creation | Sessions created before load are covered by backfill only; tests activate explicitly |
| OpenCode names a session after its first exchange (`session.renamed`) | Live threads register untitled; the title follows within seconds |

### 7.6 Options (`opencode.jsonc`)

| Option | Default | Meaning |
|---|---|---|
| `server` | `http://127.0.0.1:8787` | MainSpace base URL |
| `requestTimeoutMs` | `5000` | Per-attempt HTTP timeout |

### 7.7 Known limits

Loopback only; no key use; no heartbeat beyond activity events; `session.deleted` / `session.archived` deliberately not subscribed (nothing is ever deleted in MASP; Box 2 adds `archived` presence).

---

# Part C: the Claude Code adapter (new, 0.4.0)

## 8. Claude Code adapter

### 8.1 Mechanism

Claude Code has no in-process plugin API for this; it has **hooks**: shell commands it runs at lifecycle events with a JSON description of the event on stdin. The adapter is one single-file Node script, `~/.masp/claude-code/hook.js` (bundled in `@kfhfardin/masp` at `dist/adapters/claude-code/hook.js`, copied by `masp setup`), registered for six events in the user-scope `~/.claude/settings.json`. Each event spawns the script once; it reads stdin, drains pending, acts, exits 0, prints nothing (a hook's stdout is interpreted by Claude Code). Every hook is `async: true` so it never delays Claude.

Hooks are the right extension point for this platform: they fire for interactive sessions, `claude -p`, the IDE extensions and the desktop app alike, and they run inside subagents with `agent_id`/`agent_type` on the input. HTTP hooks (Claude Code can POST the same JSON to a URL directly) were considered and rejected for Box 1: they would move Claude Code's payload shapes into the server, and a down MainSpace would lose the event with no local retry.

### 8.2 Settings written by `masp setup`

Merged into `~/.claude/settings.json` (or `$CLAUDE_CONFIG_DIR/settings.json`), preserving every other key and every hook that is not ours. Ours are identified by `args[0]` ending in `.masp/claude-code/hook.js` (either separator), so re-running setup replaces the entries in place. Exec form (`command` + `args`) is used so the path needs no shell quoting on any OS and `node` resolves on `PATH` (the `.cmd` shim rule on Windows makes shell form fragile).

```json
{
  "hooks": {
    "SessionStart":     [{ "hooks": [{ "type": "command", "command": "node", "args": ["C:\\Users\\ana\\.masp\\claude-code\\hook.js"], "async": true, "timeout": 20 }] }],
    "SubagentStart":    [{ "hooks": [{ "type": "command", "command": "node", "args": ["…/hook.js"], "async": true, "timeout": 20 }] }],
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "node", "args": ["…/hook.js"], "async": true, "timeout": 20 }] }],
    "Stop":             [{ "hooks": [{ "type": "command", "command": "node", "args": ["…/hook.js"], "async": true, "timeout": 20 }] }],
    "SubagentStop":     [{ "hooks": [{ "type": "command", "command": "node", "args": ["…/hook.js"], "async": true, "timeout": 20 }] }],
    "SessionEnd":       [{ "hooks": [{ "type": "command", "command": "node", "args": ["…/hook.js"], "async": true, "timeout": 20 }] }]
  }
}
```

No matcher on any of them (all sources, all agent types). `UserPromptSubmit` is included because a session that is only typing and reading (no tool calls) still fires it, and it is the earliest signal of a resumed session doing work. Hooks are read when a session starts, so a Claude Code session that was already open when `masp setup` ran registers at its next `Stop`/`UserPromptSubmit` (the hook registers an unknown `session_id` as live on any event, §8.4) and no restart is needed.

### 8.3 Hook process lifecycle

```mermaid
sequenceDiagram
    autonumber
    participant CC as Claude Code
    participant H as hook.js (one process per event)
    participant F as ~/.masp/claude-code/ (files)
    participant MS as MainSpace

    CC->>H: spawn node hook.js; JSON on stdin {hook_event_name, session_id, cwd, …}
    H->>F: read meta.json (server, hostVersion), agents.json, activity.json
    H->>F: list pending/*.json
    loop each pending (budget 2 s total)
        H->>MS: POST /v1/agents
        MS-->>H: 201 / 200 -> move to agents.json, delete the pending file; else leave it
    end
    H->>H: dispatch on hook_event_name (§8.4)
    H->>MS: POST /v1/agents or POST /v1/agents/{id}/activity
    H->>F: write agents.json / activity.json / pending/<id>.json
    H-->>CC: exit 0, no stdout
```

Budget: node startup plus file reads plus at most two HTTP calls, typically under 150 ms; a 20 s hook timeout is a ceiling, not a target. `SessionEnd` has a 1.5 s default budget in Claude Code; because the hook persists `pending/` before any network call, being killed mid-flight loses nothing.

### 8.4 Dispatch: hook input → action

Common input fields on every event: `session_id`, `transcript_path`, `cwd`, `hook_event_name` (plus `permission_mode`, `prompt_id`, `effort` on some). Verified against the official hooks reference and Claude Code 2.1.308.

| Event (`source`) | Action | `RegisterRequest` / activity fields |
|---|---|---|
| `SessionStart` (`startup`, `fork`, `clear`) | **D1** register live | `host_session_id: session_id`; `directory: cwd`; `title: session_title` if present; `model: { providerID: "anthropic", id: model }` if present; `host_version: meta.hostVersion`; `host_created_at = host_updated_at = now`; `origin: live` |
| `SessionStart` (`resume`, `compact`) | ensure registered, then **D3** activity | If `session_id` is unknown locally: register with `origin: live` and `host_created_at` from the transcript head's first timestamp when the file exists (else now). Then activity with `session_title` if present |
| `SubagentStart` | **D1** register live subagent | `host_session_id: agent_id`; `host_parent_session_id: session_id`; `title: agent_type`; `directory: cwd`; model as the parent's if known, else omitted |
| `UserPromptSubmit`, `Stop` | **D3** activity (throttled 30 s) | On `Stop`, if `agents.json[session_id].titled` is unset: read the transcript head (first 256 KB) for `{"type":"custom-title"}` then `{"type":"ai-title"}`; if found, report it unthrottled and set `titled` |
| `SubagentStop` | **D3** activity for `agent_id` (unthrottled; a subagent stops once) | — |
| `SessionEnd` | **D3** activity for `session_id`, unthrottled | `last_seen = now`; presence then decays after the active window. No event is written for "ended": nothing is deleted, and `offline` is derived |
| any event for an unknown `session_id` or `agent_id` | register first (live), then the action above | Covers sessions that were open when setup ran, and any missed `SessionStart` |
| `--backfill` (argv, from `masp setup`, no stdin) | **D2** scan (§8.5) | — |

Field facts: `SessionStart` carries `source`, optionally `model`, `agent_type`, `session_title`; `SubagentStart`/`SubagentStop` carry `agent_id` and `agent_type` (`SubagentStop` also `agent_transcript_path`); `Stop` carries `last_assistant_message`, not used. Claude Code does not put its own version in hook input; `masp setup` records `claude --version` in `meta.json`, and backfill reads the per-record `version` field from transcripts.

### 8.5 Backfill from transcripts (D2)

Claude Code keeps every session as a JSONL transcript. Layout and record shapes, verified on the owner's machine (129 transcripts, 11 projects, 92 subagent transcripts):

```text
$CLAUDE_CONFIG_DIR/projects/                        default ~/.claude/projects/
  <project>/                                        cwd with every non-alphanumeric char -> "-", e.g. C--Users-ana-src-app
    <session_id>.jsonl                              one session; <session_id> is the UUID
    <session_id>.orphaned-<ts>-<suffix>.jsonl       set-aside copies: skipped
    <session_id>.jsonl.superseded-<ts>              skipped
    <session_id>/subagents/agent-<agent_id>.jsonl   one subagent; records carry isSidechain: true, agentId, sessionId (the parent)
    <session_id>/tool-results/, mcp-tasks/          ignored
```

Records are one JSON object per line. The scanner reads the first 256 KB and the last 32 KB of each file, never the whole transcript:

| Field | From | Record shape (verified) |
|---|---|---|
| `host_session_id` | filename | `<uuid>.jsonl`; subagent: `agent-<id>.jsonl` → `<id>` |
| `directory` | first record with `cwd` | `{"type":"user", "cwd":"C:\\Users\\ana\\src\\app", "sessionId":"…", "timestamp":"2026-09-23T20:03:29.609Z", "version":"2.1.281", "gitBranch":"main", "entrypoint":"cli"}` |
| `host_created_at` | that record's `timestamp` | ISO 8601 → unix ms |
| `host_version` | that record's `version` | |
| `model` | first `{"type":"assistant"}` record's `message.model` | `{ providerID: "anthropic", id }` |
| `title` | `{"type":"custom-title","customTitle":"…"}` if present, else `{"type":"ai-title","aiTitle":"…"}` | `custom-title` wins (a user rename); both are small records near the head |
| `host_updated_at` | last record with a `timestamp` in the tail; else file mtime | |
| `host_parent_session_id` | subagent files only: the enclosing `<session_id>/` directory | equals the records' `sessionId` |
| skipped | files with no record carrying `cwd` (empty sessions) | nothing to show |

Order: sessions by `host_created_at` ascending, then subagents by `host_created_at` ascending, so every parent precedes its children. Ids in `agents.json` or `pending/` are skipped. The scan is incremental on later runs: `backfill.json` records the newest `host_updated_at` seen and files with an older mtime are not opened. 129 files scan in well under a second.

Retention: Claude Code deletes transcripts older than `cleanupPeriodDays` (default 30). Backfill therefore sees at most the last 30 days on first setup; from then on MASP has every session live, forever, which is one of the reasons to install it (A12).

### 8.6 Differences from the OpenCode adapter

| | OpenCode | Claude Code |
|---|---|---|
| Process | One long-lived plugin per location | One short-lived process per event |
| Retry | Timers in process | Drain pending at the next event (or `masp doctor`) |
| Throttle state | In memory | `activity.json` |
| Creation signal | `session.created` (even before any prompt) | `SessionStart` (same moment) |
| Title | `session.renamed` event | Read from the transcript on `Stop` (Claude Code writes `ai-title` asynchronously, no hook) |
| Session end | Not subscribed | `SessionEnd` reports last activity |
| History source | `session.list` or the service API, all time | Transcript files, last 30 days |
| Host version | `ctx.app.version` | `claude --version` at setup; per-record `version` in transcripts |
| Upgrade | Plugin hot-reloads on file change | New script used by the next spawned hook; no reload needed |

### 8.7 Failure modes

| Condition | Behaviour |
|---|---|
| MainSpace down | Register → `pending/<id>.json`; activity → dropped (the next event retries, cost ≤ one active window); drained on the next hook or `masp doctor` |
| `meta.json` missing (hook installed by hand) | Server defaults to `http://127.0.0.1:8787`, `hostVersion` to `"unknown"`; one line in `hook.log` |
| stdin empty or not JSON | exit 0 silently (Claude Code may run hooks with no payload in edge cases) |
| Transcript unreadable during title discovery | skip; try again at the next `Stop` |
| Two hooks for the same event race (Claude Code runs matching hooks in parallel; ours is one entry per event) | File writes are atomic (write temp, rename); the server's unique index makes a double register a `200` |
| `node` not on `PATH` for the spawned hook | `masp doctor` runs `node --version` through the same resolution and reports it; setup writes the absolute `process.execPath` into `command` when `node` is not resolvable by name |

---

# Part D: code, configuration, tests, delivery

## 9. Code structure

### 9.1 Repository layout (target for 0.4.0)

```text
masp/
├── AGENTS.md  TESTING.md  DEPLOY.md  README.md
├── docs/01…04
├── scripts/test-registry.mjs  test-ratio.mjs          # gates; registry gate walks test-integration/** recursively
├── test-integration/
│   ├── AGENTS.md
│   ├── helpers/server.ts                               # masp serve on a temp dir, HTTP helpers, waitFor
│   ├── harness/
│   │   ├── harness.ts                                  # AdapterHarness interface (§13.2) and the list of harnesses
│   │   ├── opencode.ts                                 # drives a real OpenCode (pinned @opencode/cli)
│   │   └── claude-code.ts                              # drives hook.js with the documented payloads and synthetic transcripts
│   ├── server/        I1–I8, I15, I17                  # platform-agnostic HTTP, CLI, service: written once, run once
│   ├── adapters/      I9–I13, I16, I18                 # one file per adapter duty: written once, run once per harness
│   ├── opencode/      I14                              # what only OpenCode has
│   └── claude-code/   I19                              # what only Claude Code has
└── packages/
    ├── shared/              @masp/shared          contract: Platform enum, HANDLE_PREFIX, RegisterRequest, ActivityRequest, AgentPublic
    ├── adapter-core/        @masp/adapter-core    (private, bundled) client.ts, queue.ts, activity.ts, handle.ts, store.ts (AdapterStore interface), file-store.ts (FileStore), log.ts
    ├── adapters/
    │   ├── opencode/        @kfhfardin/opencode-masp   index.ts, options.ts, watcher.ts, filter.ts, builder.ts, backfill.ts, lister.ts, store.ts (PluginStore over ctx.storage), types.ts
    │   └── claude-code/     @kfhfardin/claude-code-masp hook.ts (entry), dispatch.ts, builder.ts, scanner.ts, transcript.ts (pure parsers), types.ts   # no store of its own
    └── mainspace/           @kfhfardin/masp       server + CLI; dist/adapters/opencode/plugin.js and dist/adapters/claude-code/hook.js bundled in
        └── src/setup/       paths.ts  config.ts (upsertOpenCodeConfig)  claude.ts (upsertClaudeSettings, findClaude)  opencode.ts  plugin.ts  service.ts  setup.ts  doctor.ts
```

Rules unchanged (HLD §17.1): no tests under `src/`; one unit test file per core function; integration tests only under `test-integration/`, one file per approved `TESTING.md` row; every package and every `src/` subdirectory has an `AGENTS.md`. The I-numbering is global and permanent (I1–I18 keep their ids and approvals; the move into subdirectories is a path change recorded in `TESTING.md`). The one new rule: **an adapter duty is tested once, not once per platform.** A duty test is written against the `AdapterHarness` interface and runs for every harness; a platform directory holds only tests of behaviour that no other platform has (§13.2).

### 9.2 Shared contracts (`packages/shared/src/register.ts`, delta)

```ts
export const Platform = z.enum(["opencode", "claude-code"])
export type Platform = z.infer<typeof Platform>
export const HANDLE_PREFIX: Record<Platform, string> = { opencode: "opencode", "claude-code": "claude" }
// RegisterRequest, RegisterResponse, ActivityRequest unchanged
```

### 9.3 Adapter core (`packages/adapter-core`)

```mermaid
classDiagram
    class AdapterStore {
      <<interface>>
      +getAgent(id) Promise~AgentRecord|undefined~
      +setAgent(id, rec) Promise~void~
      +getPending(id) Promise~RegisterRequest|undefined~
      +setPending(id, req) Promise~void~
      +removePending(id) Promise~void~
      +scanPending() Promise~RegisterRequest[]~
      +getLastReported(id) Promise~number|undefined~
      +setLastReported(id, at) Promise~void~
    }
    class RegistrationQueue {
      -client: MainSpaceClient
      -store: AdapterStore
      -retry: "timers" | "next-drain"
      +enqueue(req) Promise~void~
      +drain(budgetMs?) Promise~void~
      +stop() void
      -attempt(req, n) Promise~void~
    }
    class ActivityReporter {
      -client: MainSpaceClient
      -store: AdapterStore
      +report(id, title?) Promise~boolean~
    }
    class MainSpaceClient {
      +register(req) Promise~RegisterOutcome~
      +activity(agentID, at, title?) Promise~boolean~
    }
    class FileStore {
      -dir: string
      +AdapterStore methods
      -writeAtomic(file, json) void
    }
    RegistrationQueue --> MainSpaceClient
    RegistrationQueue --> AdapterStore
    ActivityReporter --> MainSpaceClient
    ActivityReporter --> AdapterStore
    AdapterStore <|.. FileStore
```

`handleFor(platform, hostSessionID)` lives here. This package is what today's `queue.ts`, `client.ts`, `activity.ts` and the handle part of `builder.ts` become; their unit tests move with them (`attempt.test.ts`, `report.test.ts`). `FileStore` is new and generic: the `AdapterStore` for every adapter that runs as a process per event, parameterised by a directory only. It is exercised through the Claude Code harness in every adapter duty test (real files, real processes), so it is not a unit-test target.

### 9.4 Claude Code adapter (`packages/adapters/claude-code`)

```mermaid
classDiagram
    class HookDispatcher {
      -queue: RegistrationQueue
      -reporter: ActivityReporter
      -store: AdapterStore
      -builder: ClaudeRequestBuilder
      -titles: TranscriptTitles
      +handle(input: HookInput) Promise~void~
    }
    class ClaudeRequestBuilder {
      -hostVersion: string
      +fromSessionStart(input, createdAt?) RegisterRequest
      +fromSubagentStart(input) RegisterRequest
      +fromTranscript(summary: TranscriptSummary) RegisterRequest
    }
    class TranscriptScanner {
      -configDir: string
      +scan(known: Set~string~) Promise~TranscriptSummary[]~
    }
    class transcript_ts {
      <<pure functions>>
      +summarize(head: string[], tail: string[], stat) TranscriptSummary|undefined
      +titleFrom(head: string[]) string|undefined
    }
    HookDispatcher --> ClaudeRequestBuilder
    HookDispatcher ..> AdapterStore : from adapter-core (a FileStore)
    TranscriptScanner --> transcript_ts
    TranscriptScanner --> ClaudeRequestBuilder
```

The dispatcher depends on the `AdapterStore` interface, never on `FileStore`: its unit test runs with an in-memory store, and the entry wires the real one. Entry `hook.ts`: read `meta.json`, `const store = new FileStore(join(dataDir, "claude-code"))`, construct the above with `retry: "next-drain"`, `await queue.drain(2_000)`, then `argv.includes("--backfill") ? scanner → enqueue : dispatcher.handle(JSON.parse(stdin))`, exit 0. Nothing is ever written to stdout.

### 9.5 Setup and doctor per platform (`packages/mainspace/src/setup`)

| Step | OpenCode | Claude Code |
|---|---|---|
| Detect | `opencode` on `PATH`, desktop CLI paths, `~/.config/opencode` | `claude` on `PATH` (`.ps1`/`.cmd` shims on Windows), or `$CLAUDE_CONFIG_DIR` / `~/.claude` exists |
| Version | `opencode --version` | `claude --version` (recorded in `meta.json`) |
| Install | copy `dist/adapters/opencode/plugin.js` → `~/.masp/opencode/plugin.js` | copy `dist/adapters/claude-code/hook.js` → `~/.masp/claude-code/hook.js`; write `meta.json` |
| Configure | `upsertOpenCodeConfig` (core) on `opencode.jsonc` | `upsertClaudeSettings` (core) on `settings.json`: six hook entries, idempotent, everything else preserved |
| Activate | restart the OpenCode service unless `--no-restart` | nothing; run `node hook.js --backfill` once, detached, and say so |
| Doctor | version, plugin file, config entry, backfill support, plugin active in the service | version, hook file, the six entries present and pointing at the file, `node` resolvable, pending count, last `hook.log` error, `backfill.json` summary |

`~/.masp/plugin` (0.1–0.3 location) is left in place; setup rewrites `opencode.jsonc` to the new path. Nothing is deleted.

## 10. Configuration

| Where | Variable / option | Default | Meaning |
|---|---|---|---|
| server | `MASP_PORT`, `MASP_HOST`, `MASP_DATA_DIR`, `MASP_LOG_LEVEL`, `MASP_ACTIVE_WINDOW_MIN`, `MASP_ALLOW_REMOTE` | as 0.3.1 | unchanged |
| OpenCode adapter | `server`, `requestTimeoutMs` in `opencode.jsonc` | §7.6 | unchanged |
| Claude Code adapter | `meta.json` `{ server, hostVersion, hookPath }` written by setup; env `MASP_SERVER` overrides `server`; `MASP_DATA_DIR` relocates `~/.masp` | `http://127.0.0.1:8787` | the hook has no options of its own |
| Claude Code | `CLAUDE_CONFIG_DIR` | `~/.claude` | honoured for `settings.json` and `projects/` |

## 11. Error handling and logging

| Where | Condition | Behaviour |
|---|---|---|
| any adapter | MainSpace unreachable | pending persists; retry per §6.4; first failure `info`, success after retries `info` |
| any adapter | `400` | `error` with issues; pending removed |
| OpenCode | as v0.7 §9 | unchanged; `[masp]` prefix in OpenCode's log |
| Claude Code | anything unexpected | one line appended to `~/.masp/claude-code/hook.log` (timestamp, event, message; capped at 256 KB, rotated once); never stdout, never stderr noise into the session; exit code always 0 so a MASP problem can never block Claude |
| server | as v0.7 §9 | unchanged |

Logs never contain a key.

## 12. Security notes

Unchanged from v0.7, plus: the Claude Code hook reads only the head and tail of transcripts and only for `cwd`, timestamps, version, model and title records; it never sends message content, tool output or `last_assistant_message` anywhere. `settings.json` edits are limited to the `hooks` key and to entries pointing at the MASP hook file. The hook script has no dependencies and no network beyond the configured MainSpace.

## 13. Test plan

Governed by HLD §17.1 (T1–T8), plus one rule for a multi-platform Box 1: **shared behaviour is tested once; only unique behaviour is tested per platform.** This holds at both levels:

- **Unit tests** target core functions, and the shared ones now live in `adapter-core` (queue, activity reporter): one `attempt.test.ts`, one `report.test.ts`, for every adapter. A platform package unit-tests only its own mapping and parsing (`build`, `acceptsLive`, `Backfill.run` for OpenCode; `handle`, `summarize` for Claude Code).
- **Integration tests** of the five adapter duties (§1.2) are written once against an `AdapterHarness` interface and executed once per harness. There is no "live registration for OpenCode" and a second "live registration for Claude Code"; there is one I9 that runs twice. A platform directory holds only what that platform alone does.

Claude Code cannot run in CI (it needs an Anthropic account; F-22 forbids depending on it), so its harness drives the real built `hook.js` with the documented stdin payloads and synthetic transcripts in the verified shapes. One manual check on the owner's machine with the real `claude` closes the loop and is recorded, not automated.

### 13.1 Core functions (the only unit-test targets)

| Package | Core function | Why |
|---|---|---|
| `mainspace` | `RegistryService.register`, `.list`, `.touch`; `SqliteRepository.linkWaitingChildren`; `upsertOpenCodeConfig` | as today |
| `mainspace` | **`upsertClaudeSettings`** | Edits the user's `settings.json`: must add six entries, replace only ours, preserve everything else, create from scratch |
| `adapter-core` | `RegistrationQueue.attempt` (both retry modes), `ActivityReporter.report` | moved from `opencode-masp`, extended |
| `adapters/opencode` | `SessionFilter.acceptsLive`, `RegistrationBuilder.build`, `Backfill.run` | as today |
| `adapters/claude-code` | **`HookDispatcher.handle`** | Every event → the right register/activity with the right fields, unknown-session rule, title discovery, idempotence; fake client, in-memory store |
| `adapters/claude-code` | **`transcript.summarize`** | Pure parse of head/tail lines → `TranscriptSummary`; title precedence; empty session → undefined; orphaned name rule |

### 13.2 The adapter harness

Every adapter duty test is written against this interface and nothing else. Each harness turns the abstract step into the platform's real mechanism, so the test body is identical for every platform and the harness is the only place platform knowledge lives in `test-integration/`.

```ts
// test-integration/harness/harness.ts
export interface HostSession { id: string }                  // the platform's native id (ses_…, a UUID, an agent_id)

export interface AdapterHarness {
  readonly platform: Platform
  available(): boolean                                        // false => the harness's tests are skipped on this machine
  // lifecycle
  start(server: { baseUrl: string }): Promise<void>           // isolated HOME; platform running, adapter NOT yet installed
  install(): Promise<void>                                    // D5: masp setup for this platform (plugin + opencode.jsonc + restart; hooks + settings.json + backfill)
  stop(): Promise<void>
  // what the user or the platform does
  seedHistory(sessions: Seed[]): Promise<HostSession[]>       // sessions that exist before install (API-created; transcript files)
  openSession(title?: string): Promise<HostSession>           // D1 signal (session.created; SessionStart)
  spawnSubagent(parent: HostSession): Promise<HostSession>    // D1 signal with a parent (child session; SubagentStart)
  act(s: HostSession): Promise<void>                          // D3 signal (an execution event; Stop)
  rename(s: HostSession, title: string): Promise<void>        // title path (session.renamed; a custom-title record then Stop)
  // for the setup duty
  foreignConfig(): string                                     // a config entry that is not ours and must survive setup
  configText(): string                                        // the platform config file after setup
}
export const harnesses: AdapterHarness[] = [opencode, claudeCode]
```

| Step | `harness/opencode.ts` (real OpenCode, pinned `@opencode/cli`) | `harness/claude-code.ts` (real built `hook.js`, no account) |
|---|---|---|
| `start` | start an isolated OpenCode service | create `$CLAUDE_CONFIG_DIR` and a `claude` shim on `PATH` that prints a version |
| `install` | `masp setup --platform opencode`, activate the location | `masp setup --platform claude-code` (writes hooks, runs `--backfill`) |
| `seedHistory` | `POST /api/session` for each seed, then restart without the plugin | write `projects/<proj>/<id>.jsonl` (and `<id>/subagents/agent-<aid>.jsonl`) in the verified record shapes |
| `openSession` | `POST /api/session` | spawn `node hook.js` with a `SessionStart` payload (`startup`) |
| `spawnSubagent` | `POST /api/session` with `parentID` | spawn with a `SubagentStart` payload (`session_id` = parent) |
| `act` | send a synthetic message / rename | spawn with a `Stop` payload |
| `rename` | `PATCH /api/session/{id}` | append a `custom-title` record to the transcript, then a `Stop` payload |
| `foreignConfig` | an unrelated `mcp` entry in `opencode.jsonc` | an unrelated `PreToolUse` hook in `settings.json` |

Duty tests iterate `for (const h of harnesses) describe(h.platform, …)` and `skipIf(!h.available())`, so one file produces `I9 [opencode]` and `I9 [claude-code]`.

### 13.3 Integration tests

**Server tests** (`server/`, unchanged, run once): I1–I8, I15, I17.

**Adapter duty tests** (`adapters/`, written once, run per harness). The existing OpenCode-only files become the harness-driven files; their ids, approvals and assertions are kept and the `harnesses` column is added in `TESTING.md`. Re-approval is for the new harness column only.

| Id | Duty | Exercises (same body for every harness) | Proves |
|---|---|---|---|
| **I9** `live-session` | D1 | `install`; `openSession` → row `platform`, prefix handle, `origin: live`, `directory`, model within 2 s | A1, A2, A10 |
| **I12** `subagent` | D1 | `openSession` then `spawnSubagent` → child `kind: subagent`, linked, own key | A5, A11 |
| **I10** `backfill` | D2 | `seedHistory(5)` before `install`; after `install` 5 rows `origin: backfill`, oldest first, `agent.registered` only | A9, A12 |
| **I13** `backfill-projects` | D2 | seeds across two projects with a child-before-parent pair → all rows, child linked, `agent.parent_linked` | A5b, A9 |
| **I18** `activity-title` | D3 | short active window; `openSession`; quiet → `offline`; `act` → `online`, `agent.online {via: activity}`; `rename` → title; first in the listing | A7 |
| **I11** `retry` | D4 | server stopped; `openSession`; adapter persists pending; server started; row appears without user action (OpenCode: within 30 s by timer; Claude Code: at the next `act`) | A4 |
| **I16** `setup-doctor` | D5 | `foreignConfig` present; `install` → adapter file in place, config entry correct, foreign entry intact; second `install` → `configText` identical; `doctor` green for this platform | A14 |

**Platform-unique tests** (one directory per platform; only behaviour the other platform does not have):

| Id | Dir | Exercises | Why it is unique |
|---|---|---|---|
| **I14** `multi-location-unload` (existing) | opencode | one `session.created` across two open locations registers once; unload stops timers and the stream | Only OpenCode loads one plugin per location |
| **I19** `transcripts` (new) | claude-code | synthetic tree with a `custom-title` beating an `ai-title`, an `.orphaned-*` copy, a `.superseded-*` file, an empty transcript, a subagent file; `hook.js --backfill` skips what must be skipped, takes `host_version`/model/timestamps from the records, and a second run is incremental (older mtimes not opened) | Only Claude Code has transcript files and title records |
| **M1** `real-claude` (manual) | — | On the owner's machine with the real `claude`: `claude -p "say hi"` → row within 2 s; a subagent shows under its parent; `/rename` → title at the next `Stop`; `doctor` green for both platforms | The real product needs an Anthropic account; cannot run in CI (F-22). Recorded with date and versions |

I20–I22 from the first draft of this plan are **dropped**: hook retry is I11 under the Claude Code harness, hook session and subagent are I9 and I12, backfill is I10 and I13, setup is I16. Nothing is tested twice.

### 13.4 Coverage matrix additions

| Path or operation | Covered by |
|---|---|
| `GET /v1/agents?platform=` | I7 (extended) |
| `GET /v1/principal` `by_platform`; dashboard platform facet | I8 (extended) |
| adapter duties D1–D5 on OpenCode | I9, I12, I10, I13, I18, I11, I16 `[opencode]` |
| adapter duties D1–D5 on Claude Code | the same files `[claude-code]` |
| OpenCode only: one registration per event across locations; unload | I14 |
| Claude Code only: transcript rules, incremental backfill | I19 |
| Claude Code, the real product | M1 (manual, owner's machine) |

### 13.5 CI

`ci.yml` runs `server/`, `adapters/` with the Claude Code harness and `claude-code/` on every push (node only), and `adapters/` with the OpenCode harness plus `opencode/` in the job that installs the pinned `@opencode/cli` (`MASP_HARNESSES=opencode` selects harnesses per job). The registry gate walks `test-integration/**`, requires `approved` for every file, and for `adapters/` files checks that the row lists every harness; `manual` rows have no file.

## 14. Delivery plan (0.4.0)

Each step is one commit that compiles and passes; the order keeps `main` releasable at every point.

| Step | Output | Done when |
|---|---|---|
Status 2026-10-29: steps 0–5 are on `main` (commits `a697737`, `0308a95`, `d7f6862`, `2b680b0`, `0d237ed`, `d989ea5`); the Claude Code harness is built and validated locally (9/9; 18/18 with both harnesses) and held behind the approval gate; step 6 waits for the owner's approval of the `[claude-code]` runs, I19 and M1; step 7 follows.

| 0 | This LLD v1.0; `TESTING.md` rows and M1 proposed; docs 01–03, README, `AGENTS.md` aligned | Owner approves the rows |
| 1 | `@masp/shared`: `Platform` enum, `HANDLE_PREFIX`; server: `platform` filter, `by_platform` counts, index; dashboard platform facet; I7/I8 extended | `npm run check` green; existing rows unaffected |
| 2 | `@masp/adapter-core` extracted from the OpenCode plugin (`queue`, `client`, `activity`, `handle`, `AdapterStore`) plus the generic `FileStore`; `packages/opencode-masp` → `packages/adapters/opencode` importing it; bundle paths `dist/adapters/opencode/` | All 18 integration tests green; plugin behaviour unchanged |
| 3 | Tests regrouped: `server/`; `adapters/` with the `AdapterHarness` interface and the OpenCode harness (I9–I13, I16, I18 rewritten against the harness, same assertions); `opencode/I14`; gate walks recursively and checks the harness column; CI selects harnesses per job | CI green with one harness |
| 4 | `adapters/claude-code`: `transcript.ts`, `scanner.ts`, `builder.ts`, `dispatch.ts`, `hook.ts` (using `FileStore`); unit tests for `summarize` and `handle`; bundle `dist/adapters/claude-code/hook.js` | Unit tests green; `node hook.js` with a sample payload registers against a local serve |
| 5 | `setup`/`doctor`: Claude Code detection, `upsertClaudeSettings` (+ unit test), hook install, `meta.json`, detached backfill, doctor section | I16 `[claude-code]` green |
| 6 | Claude Code harness added; every adapter duty test green for both harnesses; I19 approved and green; M1 performed on the owner's machine and recorded | Coverage matrix complete |
| 7 | Release 0.4.0: both adapters in one tarball, README/DEPLOY updated, `v0.4.0` tag | Owner's machine shows OpenCode and Claude Code history side by side |

## 15. What Box 2 adds (orientation only)

**Discovery and messaging** ([05-lld-box2-discovery.md](05-lld-box2-discovery.md)): the identity line and the small table of active agents injected into every session's context (OpenCode `session.hook("context")`; Claude Code `SessionStart` / `UserPromptSubmit` `additionalContext`), the full directory and five tools implemented once in MainSpace (`masp_whoami`, `masp_agents`, `masp_describe`, `masp_send`, `masp_inbox`; in-process in OpenCode, over `/mcp` in Claude Code), a self-set handle and summary (`agent.described`), spaces derived from the project directory, and messages between any two agents stored in a `message` table and delivered into the receiving session by an adapter-side courier that wakes an idle session (Claude Code's per-session inbox socket; OpenCode `session.prompt`), with `message.sent` / `message.delivered` events. It adds two columns, one table, three events and two allowed `UPDATE`s (`describeAgent`, `markDelivered`) to this box's schema. Keys on every call, `MASP_TOKEN`, capability keys and delegation move to Box 3; explicit spaces, threads and artifacts to Box 4.
