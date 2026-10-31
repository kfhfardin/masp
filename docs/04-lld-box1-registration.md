# MASP Box 1: Low-Level Design — Registration

**Document 4** · Current registration subsystem · Reviewed 2026-10-31

OpenCode registration was introduced in 0.1–0.3 and Claude Code in 0.4. Those are historical delivery milestones, not the current feature limit. The checkout also includes discovery, dispatch, SubSpaces and schema-v5 native consent/authentication. See [status](README.md), [HLD](03-high-level-design.md) and [TESTING.md](../TESTING.md).

## 1. Scope

**Codex development extension:** [LLD 08 §14.12](08-lld-unified-installation.md#1412-development-implementation-and-pinned-runtime-findings) implements per-store, concrete-thread identity beside OpenCode and Claude Code. A fork is a new thread; shared session-tree IDs are not Agent keys. Parent linkage uses native `parentThreadId` or the stored `source.subAgent.thread_spawn.parent_thread_id`, never hook `session_id` or fork lineage. Metadata backfill does not resume conversations or fabricate live presence. Published 0.9.0 still accepts only its two released platforms.

Automatic identity for supported host sessions, backfill, durable registration, activity, parent linkage, setup and health. Registration is an adapter operation and does not require a model turn or a participation prompt. Joining a SubSpace is a separate native-consent operation (LLD 07 §17).

### 1.1 Definitions

- **Agent:** one host session with exclusive context, including every subagent.
- **Identity:** unique `(platform, host_session_id)`; `agent_id` is the permanent MASP identifier.
- **Parent:** resolved from `host_parent_session_id` on the same platform; backfilled when necessary.
- **Origin:** `live` means observed activity/session creation; `backfill` means discovered history.
- **Adapter:** OpenCode plugin or Claude hook, built on adapter-core.
- **Principal:** `prn_local`, created for the current local single-owner deployment.

### 1.2 Adapter contract

| Duty | OpenCode | Claude Code |
|---|---|---|
| D1 Live registration | `session.created` | `SessionStart`, `SubagentStart` |
| D2 Backfill | All-project session listing, oldest-first; service API fallback where needed | Retained transcripts, sessions then subagents, incremental rescans |
| D3 Activity | Execution/status/usage/inbox events and renames | Prompt/stop/end events and transcript title discovery |
| D4 Durability | Persist before sending; retry timers | Persist before sending; drain on the next hook invocation |
| D5 Setup/health | Bundled plugin, config entry, credentials, host checks | Bundled hook, settings/MCP entries, credentials, transcript scan |

D6/D7 (discovery), D8 (delivery), D9 (room conversation) and D10 (native participation) extend this contract in LLDs 05–07. A new adapter needs authenticated session binding and the same approved duty coverage, not just a platform enum.

### 1.3 Acceptance criteria

| ID | Criterion | Evidence |
|---|---|---|
| A1 | New host sessions register promptly without model/tool registration | I9, both harnesses |
| A2 | Registry/dashboard expose the Agent and its platform | I7/I8 |
| A3 | Replayed native identity creates only one Agent | I3, unique index |
| A4 | An outage does not lose queued registration | I11, both harnesses; credentials established before outage |
| A5 | Subagents have their own Agent and parent link | I6/I12 |
| A5b | A late parent links waiting children | I6/I13 |
| A6 | Registration key returned once, never in public reads | I2/I3 |
| A7 | Registration/activity state changes have the correct ledger actors | I5/I8/I18 |
| A8 | Runtime registration is self-hosted; integration fixture traffic is loopback | Fixture design; dependency installation itself is not an egress-blocked test |
| A9 | Retained history across projects/subagents is backfilled | I10/I13 and I19 transcript rules |
| A10 | Claude SessionStart maps its native identity and metadata | I9 on Claude; M1 history in TESTING.md |
| A11 | Claude SubagentStart maps child and parent identities | I12 on Claude |
| A12 | Claude transcript rules and incremental scan preserve discovered records | I19 |
| A13 | Host event/transcript knowledge remains in adapters | Package boundaries and review |
| A14 | Platform facets, setup and doctor cover both hosts | I7/I8/I15/I16 |

## 2. Installation

Use a selected server artifact and `masp setup`; [DEPLOY.md](../DEPLOY.md) is the authoritative procedure. Both adapters are bundled. Native local authenticated setup needs the server's keys to exist before it writes adapter `auth.json`. Remote URLs do not provision credentials automatically.

### 2.1 Topology

OpenCode loads `$MASP_DATA_DIR/opencode/index.js` through its installed package entry. Claude runs `$MASP_DATA_DIR/claude-code/hook.js` per event and uses `<server>/mcp` for tools. MainSpace defaults to loopback and `~/.masp`; its database and credentials are separate files that must be backed up together.

## 3. Components

| Component | Responsibility |
|---|---|
| RegistryService | Idempotent registration, activity, listing, parent linking |
| Repository/SQLite | Constraints and transactional persistence |
| Ledger | Append state events in the same transaction |
| RegistrationQueue | Persist requests, classify responses, retry, store Agent mapping |
| ActivityReporter | Throttle routine reports; propagate changed titles/work |
| Host request builders | Map native event/history metadata to shared schema |
| Setup/doctor | Install bundles/configuration and inspect configured components |

## 4. Data design

### 4.1 Entity model

One Principal owns Agent rows; Agent rows may reference a parent Agent. `(platform, host_session_id)` is unique. Agent metadata includes handle, title, directory/project, model, host version/timestamps, origin, last-seen and first-online timestamps. Later discovery fields are summary/description and the live work line.

### 4.2 Persistence

`schema.sql` contains initial tables; `sqlite.ts` applies migrations through current schema v5. The stored `presence` field is a historical write snapshot, not read-time truth. Domain records and events are not deleted. Allowed mutations across the current system are documented in the database AGENTS.md; registration's own changes are insert, parent backfill and monotonic activity.

### 4.3 Platform and handles

Implemented platforms are `opencode` and `claude-code`; adapter-generated handles use `@opencode-…` and `@claude-…`. The common handle pattern is `^@[a-z0-9][a-z0-9-]{2,31}$`. Handles can later be changed through discovery tools and are unique among active Agents, not permanent identities.

### 4.4 Adapter state and credentials

OpenCode uses host plugin storage. Claude uses `agents.json`, `pending/*.json` and `activity.json` under its adapter directory. Both retain Agent mappings and queued requests, not the one-time registration key. Origin-bound platform credentials live in adapter `auth.json`; Claude session tokens are obtained separately for protected MCP calls.

## 5. Interface specification

The shared registration/activity Zod schemas and route implementation are authoritative. Protected calls also pass the current authentication guards.

| Route | Contract and identity |
|---|---|
| `POST /v1/agents` | Trusted platform credential without an Agent selector; body platform must match. `201` first insert with `agent_key`, `200` replay without it; validated registration body |
| `GET /v1/agents` | Public metadata list, ordered by last-seen then ID; limit/cursor and directory, parent, platform, kind, origin, presence/active filters |
| `GET /v1/agents/{id}` | Public Agent metadata; `200` or `404` |
| `POST /v1/agents/{id}/activity` | Bound caller (or authenticated owner as permitted by the route guard); `{at?, title?, working_on?}`; monotonic last-seen |
| `GET /v1/events` | Owner-authenticated ledger; since, type, subject and limit filters |
| `GET /v1/principal` | Public local-owner metadata/counts, including per-platform counts |
| `GET /healthz` | Public `{ok, version, db}` health response |
| `GET /` | Dashboard shell; private data/actions require owner sign-in |

Authentication failures are `401`/`403` according to the guard; validation/domain errors use the route's JSON error mapping. Unexpected server failures use `INTERNAL` with a request ID, not a promised `DB_UNAVAILABLE` contract. Responses carry `X-MASP-Version`.

## 6. Behavior

### 6.1 Register

Validate → look up native identity → replay if found. Otherwise mint key and Agent ID, infer thread/subagent, resolve parent, then insert Agent and ledger events in one transaction. Live origin uses current last-seen and first-online; backfill uses host timestamps and does not write an online event merely for being discovered. Waiting children are linked with events when their parent appears.

### 6.2 Presence and titles

An Agent is online when last-seen is inside the configured active window (default ten minutes). Routine activity is throttled; changed title/work can bypass the throttle. Activity after an offline interval writes `agent.online`; repeated activity within the window does not. Title/work are mirrored host metadata, not a new event on every update.

### 6.3 Ledger semantics

| Event | Meaning | Actor |
|---|---|---|
| `agent.registered` | The session is recorded | Principal |
| `agent.online` | Live registration or observed offline → online activity | Agent |
| `agent.parent_linked` | A previously missing parent was found | Principal |

A recently updated backfilled record may derive online presence from its timestamp; that does not invent a live-registration event.

### 6.4 Retry

Persist before the first attempt. `201`/`200` complete registration; `400` is permanent; other responses/failures retry. OpenCode uses backoff timers. Claude drains on later hook invocations or explicit backfill; doctor inspects state rather than acting as a retry worker. Missing credentials are retryable but require credential provisioning to recover.

### 6.5 Backfill

Discover retained host sessions, parents before children where possible. Skip IDs already mapped or queued. Partial listing failures remain retryable. MASP cannot reconstruct host history already deleted before installation, but keeps all records it successfully received.

### 6.6 Subagents

The child has its own identity and activity. Parent linking does not confer room membership, native consent or another thread's credentials. This applies to live and backfilled children.

## 7. OpenCode adapter

`Plugin.define` loads one instance per activated location. The live-event filter prevents another location's instance from registering the same new session; backfill intentionally spans projects. `session.created` carries session ID, optional parent and location. Session metadata comes from `session.get`/listing. Renames and activity events feed ActivityReporter.

`session.list` is used where available; older V2 hosts use their own service API and service-registration credentials for history listing. Those OpenCode service credentials are distinct from MASP platform credentials. Historical verification on 2.0.28/2.2.0 is recorded in the adapter AGENTS.md; native-consent compatibility is separately verified by I34/M5.

The plugin also supplies discovery/tools/delivery/consent described by LLDs 05–07. Current options are documented in its README and `options.ts`.

## 8. Claude Code adapter

### 8.1 Mechanism

One bundled Node process per hook event, JSON on stdin, no interactive stdin prompting. Setup writes absolute Node/hook paths. The process exits 0; output is only documented host-hook JSON. A failed identity binding can deny the affected MASP tool through PreToolUse without impersonating a session.

### 8.2 Settings and event modes

| Synchronous | Asynchronous |
|---|---|
| SessionStart, UserPromptSubmit, Stop, PreToolUse | SubagentStart, SubagentStop, SessionEnd |

Setup preserves foreign hooks/settings and uses a 20 s timeout. PreToolUse ignores non-MASP tools. Use setup's generated settings rather than the obsolete registration-only all-async fragment. Configuration changes may need a new/reloaded host session; an already loaded hook script uses the newly installed bundle on its next invocation.

### 8.3 Process lifecycle

Read meta/credentials → read input → drain pending within budget → dispatch recognized event → persist mapping/activity → print permitted context/decision output. Backfill mode scans transcripts instead. The script does not become a permanent idle-wake daemon.

### 8.4 Field mapping

SessionStart uses `session_id`, `cwd`, optional title/model and recorded host version. SubagentStart uses its own `agent_id` as native ID and the parent's `session_id`. Prompt/stop/end events report activity; title discovery reads transcript metadata. PreToolUse uses the host's top-level session/subagent fields, never model-selected `tool_input.agent_id`.

### 8.5 Transcript backfill

Paths: `$CLAUDE_CONFIG_DIR/projects/<encoded-cwd>/<session>.jsonl` and `<session>/subagents/agent-<child>.jsonl`. Skip orphaned/superseded copies and records without useful session metadata. Read bounded head/tail slices: cwd, timestamp, version, model and generated/custom titles (custom wins). Incremental scan tracks file modification times; `--full` ignores the marker. Claude's own retention setting controls which transcripts are available.

### 8.6 Differences from OpenCode

Claude persists throttle/queue state between short processes; OpenCode keeps throttling in memory and durable registration in plugin storage. Claude delivers through active hooks; OpenCode can inject a new idle turn. Neither adapter stores the registration agent key as its current auth mechanism.

### 8.7 Failures

Server outage/401/403 leaves retryable registration queued; activity is best-effort. Bad stdin exits without action. Unreadable transcript metadata is skipped/retried by the relevant discovery path. Missing/wrong-origin credentials prevent protected operations. Setup/doctor and actual native workflow checks are complementary; doctor alone is not a consent test.

## 9. Code structure

`packages/shared/src/register.ts` defines the wire contract. Adapter-core owns queue/activity/client/store behavior. `packages/adapters/<platform>/src/` owns host mapping, events and history. MainSpace routes/services/repository are host-independent domain layers with an explicit local-auth boundary. The server bundle copies adapter artifacts; it never imports adapter implementation code.

## 10. Configuration

See DEPLOY.md for actual `MASP_*` settings and credential locations. OpenCode uses plugin options; Claude uses `meta.json`, optional `MASP_SERVER`, and origin-bound `auth.json`. The development Codex adapter adds origin-bound `codex/auth.json`, installer-owned store enrollment and per-thread queues; its exact runtime pin and acceptance status are in LLD 08 and TESTING.md.

## 11. Error handling and logging

No key or key hash in logs/public output. OpenCode uses `[masp]` log lines; Claude keeps bounded `hook.log`; MainSpace uses structured logs for application errors plus its startup line. Registration failures must not erase the queued request except permanent validation failure.

## 12. Security

Registration now requires a trusted platform credential. Activity/self calls are bound to the registered session. The one-time `agent_key` remains a separate hashed registration artifact. Local credentials do not implement OAuth, arbitrary cross-user isolation or capability delegation. Native consent for collaboration is defined in LLD 07 §17.

## 13. Tests

Core targets and unit files live in package/directory AGENTS.md and TESTING.md. I1–I8/I15 cover basic server paths; I9–I13/I16/I18 run per host; I14 is OpenCode-specific; I19 is Claude transcript-specific. Those IDs and approvals are maintained in TESTING.md rather than duplicated as proposed future files here. I33–I35 cover the authentication/consent extensions.

## 14. Delivery history

OpenCode registration, setup, backfill and activity shipped incrementally in 0.1–0.3; shared adapter-core and Claude support followed in 0.4. Discovery and dispatch are already implemented, not on hold. Current checkout and installed/published artifact status are recorded separately in the documentation index and test registry.

## 15. Adjacent boxes

LLD 05 adds current discovery/context, LLD 06 current delivery, and LLD 07 current SubSpaces/consent. Capability-key delegation, project-workspace/artifact storage, additional platforms, fully idle Claude wake-up and A2A federation remain future work. Neither `MASP_TOKEN` nor archived presence is a current Box 2 setting/feature.
