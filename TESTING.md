# MASP test registry

Updated with every code change (HLD §17.1, T7). `npm run test:registry` checks this file against the test files on disk; `npm run test:ratio` fills the line counts.

## Real code (T3)

| package | real code lines | unit test files | ratio (lines per test) |
|---|---|---|---|
| packages/shared | 121 | 0 (schemas only, no core functions) | n/a |
| packages/mainspace | 1542 | 5 | 308 (the dashboard HTML in `routes/ui.ts` and the OS-specific service installers have no core functions; they are integration-tested) |
| packages/opencode-masp | 560 | 5 | 112 |

Yardstick: about one unit test file per 200 lines of real code. Above 1 per 100 fails CI; below 1 per 400 warns.

## Unit tests (T2, T4) — no approval needed

| file | core function |
|---|---|
| packages/mainspace/test/register.test.ts | RegistryService.register |
| packages/mainspace/test/list.test.ts | RegistryService.list |
| packages/mainspace/test/linkWaitingChildren.test.ts | SqliteRepository.linkWaitingChildren |
| packages/mainspace/test/upsertOpenCodeConfig.test.ts | upsertOpenCodeConfig |
| packages/mainspace/test/touch.test.ts | RegistryService.touch (derived presence, title mirroring) |
| packages/opencode-masp/test/acceptsLive.test.ts | SessionFilter.acceptsLive |
| packages/opencode-masp/test/build.test.ts | RegistrationBuilder.build |
| packages/opencode-masp/test/attempt.test.ts | RegistrationQueue.attempt |
| packages/opencode-masp/test/backfillRun.test.ts | Backfill.run (native list and HTTP fallback) |
| packages/opencode-masp/test/report.test.ts | ActivityReporter.report |

## Integration tests (T5, T6) — each requires owner approval before the file is created

Each test is one path or one operation. S-tests (I1–I8, I15, I17, I22) start a real `masp serve` on a temp data dir and talk HTTP or run the CLI; they need no agent platform. P-tests (I9–I14, I16, I18) load the plugin into a real, isolated OpenCode service from the pinned `@opencode/cli` dev dependency. C-tests (I19–I21) run the built Claude Code hook script with the documented stdin payloads and synthetic transcripts against a real `masp serve`; they need no Anthropic account (F-22). M-rows are manual checks on the owner's machine against the real product and have no file. In 0.4.0 the files move into `test-integration/{server,opencode,claude-code}/` keeping their ids (LLD §9.1).

| id | file | exercises | why it must exist | proves | status | approved by / date |
|---|---|---|---|---|---|---|
| I1 | test-integration/I1-serve-health.test.ts | `masp serve` on a temp dir; `GET /healthz` → 200 `{ok:true, db:"ok"}`; `X-MASP-Version` present | Proves the built CLI boots, finds `schema.sql` in `dist/`, migrates a fresh file, and binds loopback. Nothing else runs the real binary | A8 | approved | owner / 2026-10-28 |
| I2 | test-integration/I2-register-live.test.ts | `POST /v1/agents` (live) → 201 with `agent_key`; `GET /v1/agents/{id}` → 200, `presence: online` | The one write path, through the real HTTP stack and real file-backed SQLite (unit tests use `:memory:`) | A1 A6 | approved | owner / 2026-10-28 |
| I3 | test-integration/I3-register-replay.test.ts | Same body twice → second response 200, `created:false`, no `agent_key` | Proves the UNIQUE index and the 200 mapping hold on disk, not only in memory | A3 A6 | approved | owner / 2026-10-28 |
| I4 | test-integration/I4-register-invalid.test.ts | Body missing `handle` → 400 `{error:"VALIDATION", issues}` | The only test of the route's 400 mapping; the service test never sees an invalid body | — | approved | owner / 2026-10-28 |
| I5 | test-integration/I5-register-backfill.test.ts | `POST` with `origin:"backfill"` → row `presence: offline`, `last_seen = host_updated_at`; `GET /v1/events?subject_id=` shows `agent.registered` only | Proves "recorded but not alive" end to end, including that no `agent.online` leaks through the real stack | A7 A9 | approved | owner / 2026-10-28 |
| I6 | test-integration/I6-subagent-link.test.ts | Parent then child → child `parent_agent_id` set; child then parent → `GET /v1/agents/{child}` updated and `agent.parent_linked` in events | The only `UPDATE` in the system, exercised on a real file with real transaction boundaries | A5 A5b | approved | owner / 2026-10-28 |
| I7 | test-integration/I7-agents-list.test.ts | Three agents; `GET /v1/agents` default order; `kind`, `origin`, `presence`, `directory`, `parent_agent_id` filters; cursor page 2; `GET /v1/agents/agt_missing` → 404 | Covers every read path of the agents resource through real query-string parsing | A2 | approved | owner / 2026-10-28 |
| I8 | test-integration/I8-events-and-page.test.ts | `GET /v1/events` default, `since`, `type`, `subject_id`; `GET /` → HTML containing both handles | Covers the ledger read path and the page, the two things a human looks at | A2 A7 | approved | owner / 2026-10-28 |
| I9 | test-integration/I9-plugin-live-session.test.ts | Plugin loaded into a real OpenCode service pointed at a running `masp serve`; create one session through the OpenCode API; row with `origin: live` within 2 s | The only test that proves the OpenCode event name, the `Session.Info` shape, and the plugin's HTTP call line up. Unit tests fake all three | A1 A2 | approved | owner / 2026-10-28 |
| I10 | test-integration/I10-plugin-backfill.test.ts | Seed 5 sessions in one project before installing the plugin; install; 5 rows `origin: backfill`, oldest first, each with `agent.registered` only (no `agent.online`: never seen alive; presence reads `online` because `last_seen` comes from OpenCode's `time.updated` and the window is 10 min) | "All previous sessions visible" rests on `ctx.session.list` behaviour the docs do not state | A9 | approved | owner / 2026-10-28 |
| I11 | test-integration/I11-plugin-retry.test.ts | Plugin configured against a port with no server; create a session; start `masp serve` on that port; row within 30 s with no user action | Proves a real `ECONNREFUSED` is classified retryable by the real `fetch`, the request persists in real `ctx.storage`, and the backoff timer fires inside OpenCode | A4 | approved | owner / 2026-10-28 |
| I12 | test-integration/I12-plugin-subagent.test.ts | Create a session, then a child session with `parentID`; second row `kind: subagent` linked to the first | Proves the `session.created` event really carries `parentID` for OpenCode subagents and the plugin forwards it | A5 | approved | owner / 2026-10-28 |
| I13 | test-integration/I13-plugin-backfill-projects.test.ts | Seed a parent+child in project A and a session in project B before install; install; activate A only; all three backfilled, child linked, directories correct | Proves `ctx.session.list` without `directory` spans projects and that oldest-first ordering registers a parent before its child | A5b A9 | approved | owner / 2026-10-28 |
| I14 | test-integration/I14-plugin-multi-location.test.ts | Two activated locations; one session in A → exactly one `POST` (counted by a proxy); remove the plugin from config → a new session produces no `POST` | Proves the per-location filter stops duplicate registrations across plugin instances and that unload stops the watcher | — | approved | owner / 2026-10-28 |
| I15 | test-integration/I15-principal.test.ts | `GET /v1/principal` → 200 with `principal_id: prn_local`, the OS username as `display_name`, and agent counts that match two registered agents (one subagent, one backfill) | The Owner view of the dashboard is built on this path; it is the only read of the `principal` table and the only aggregate query in Box 1 | — | approved | owner / 2026-10-29 |
| I16 | test-integration/I16-setup-configures-opencode.test.ts | Run the built `masp setup --no-service --no-restart --no-open` against a temp HOME; the plugin files land in `~/.masp/plugin`, `opencode.jsonc` gains exactly the MASP entry; start an isolated OpenCode with that config; it loads the plugin from that path (`source: local`) and a new session registers live. Then `masp doctor` exits 0 | This is the install path everyone uses from now on. Unit tests cover the config edit; only this proves OpenCode accepts the bundled copy at the path setup writes, which is what removes the second npm package and the `.npmrc` dependency for the plugin | — | approved | owner / 2026-10-29 |
| I17 | test-integration/I17-service-lifecycle.test.ts | On the CI runner's OS: `masp service install --port N` → `/healthz` answers and `service status` is `running`; `service uninstall` → stopped and `not installed`; nothing left in the user's startup location | The service installer is the only code that writes outside `~/.masp` and the OpenCode config, and the only code that differs per OS; it was broken on Windows (elevation) in its first version and only a real run shows that | — | approved | owner / 2026-10-29 |
| I18 | test-integration/I18-plugin-activity.test.ts | Register a session, wait past a short active window (`MASP_ACTIVE_WINDOW_MIN` set low), confirm it reads `offline`; send a prompt-free activity (e.g. rename or a synthetic message) in the real OpenCode; the row returns to `online` within 5 s and `GET /v1/events` shows `agent.online {via: "activity"}`; then rename the session through OpenCode's API and confirm the agent's `title` follows within 5 s and it is first in `GET /v1/agents` | Presence is now derived from activity the plugin reports, titles arrive after registration, and the listing ranks by last activity; nothing else proves OpenCode emits the subscribed event names (`session.renamed` included) on a real runtime and that the report reaches `POST /v1/agents/{id}/activity` | — | approved | owner / 2026-10-29 |
| I19 | test-integration/claude-code/I19-claude-hook-session.test.ts | Run the built `hook.js` against a running `masp serve` with a `SessionStart` payload → row `platform: claude-code`, handle `@claude-…`, `origin: live`, `directory = cwd`, model `{anthropic, <model>}`; `SubagentStart` → `kind: subagent`, `host_session_id = agent_id`, linked to the session, title = `agent_type`; write a synthetic transcript with an `ai-title` record at `transcript_path`, send `Stop` → title mirrored, `last_seen` advanced | The only proof that the documented hook input shapes (verified on Claude Code 2.1.308), the file store and the HTTP calls line up through the real built script; unit tests fake all three | A1 A5 A10 A11 | pending | — |
| I20 | test-integration/claude-code/I20-claude-hook-retry.test.ts | Server down: `SessionStart` → `pending/<id>.json` written, exit 0 within 3 s; server up: `Stop` → pending drained, row exists, activity lands | Durability in the short-lived "drain at next event" mode is a different code path from the plugin's timer retry | A4 | pending | — |
| I21 | test-integration/claude-code/I21-claude-backfill.test.ts | Synthetic `$CLAUDE_CONFIG_DIR/projects` tree: two projects, five sessions, one subagent transcript, one `custom-title`, one `ai-title`, one `.orphaned-*` copy, one empty file; `hook.js --backfill` → rows oldest first, subagent linked, titles right (custom beats ai), orphaned and empty skipped, `host_created_at`/`host_updated_at`/`host_version`/model from the records; run again → nothing new | A12 rests on a file layout and record shapes the Claude Code docs only partly state; the shapes verified on the owner's machine are encoded here so a format change fails loudly | A9 A12 | pending | — |
| I22 | test-integration/server/I22-setup-claude-code.test.ts | Temp `HOME` with a fake `claude` shim on `PATH` and a `settings.json` holding a foreign hook; `masp setup --platform claude-code --no-open` → hook file copied to `~/.masp/claude-code/hook.js`, six hook entries added in exec form, foreign hook intact, `meta.json` written; second run → byte-identical `settings.json`; `masp doctor` reports Claude Code ok | D5 for the second platform; the settings merge is the one thing that can damage a user's Claude Code configuration | A14 | pending | — |
| M1 | (manual, owner's machine, no file) | `claude -p "say hi"` in a project → `@claude-…` row with the right `cwd` within 2 s; a session that spawns a subagent shows the child under it; `/rename` → title at the next `Stop`; `masp doctor` green for both platforms | The only check against the real product; needs an Anthropic account so it cannot run in CI (F-22). Recorded here with date and versions when performed | A10 A11 | pending | — |

## Coverage matrix (T5): every unique API path and operation

| path or operation | covered by | status |
|---|---|---|
| `GET /healthz` | I1 | passing |
| `POST /v1/agents` live → 201 | I2 | passing |
| `GET /v1/agents/{agent_id}` 200 | I2 | passing |
| `POST /v1/agents` replay → 200 | I3 | passing |
| `POST /v1/agents` invalid → 400 | I4 | passing |
| `POST /v1/agents` backfill origin → offline | I5 | passing |
| server: subagent with parent present → linked | I6 | passing |
| server: subagent before parent → `agent.parent_linked` | I6 | passing |
| `GET /v1/agents` default order | I7 | passing |
| `GET /v1/agents` filters and cursor | I7 | passing |
| `GET /v1/agents/{agent_id}` 404 | I7 | passing |
| `GET /v1/events` default, `since`, `type`, `subject_id` | I8 | passing |
| `GET /` | I8 | passing |
| `GET /v1/principal` | I15 | passing |
| cli: `masp setup` installs plugin and edits `opencode.jsonc`; OpenCode loads the bundled plugin | I16 | passing |
| cli: `masp doctor` exit codes | I16 | passing |
| cli: `masp service install / status / uninstall` | I17 | passing |
| `POST /v1/agents/{agent_id}/activity` (`at`, `title`) and derived presence | I18 | passing |
| plugin: activity events reported, session returns to online; `session.renamed` reported, title follows | I18 | passing |
| `GET /v1/agents` ordered by `last_seen DESC` with cursor | I7 | passing |
| `GET /v1/agents?platform=` (0.4.0) | I7, extended | planned |
| `GET /v1/principal` `by_platform`; dashboard platform facet (0.4.0) | I8, extended | planned |
| claude-code: live session, subagent, title on `Stop` | I19 | pending approval |
| claude-code: pending drained at the next hook | I20 | pending approval |
| claude-code: backfill from transcripts, incremental | I21 | pending approval |
| cli: `masp setup` / `doctor` for Claude Code | I22 | pending approval |
| claude-code: the real product | M1 (manual) | pending approval |
| plugin: live registration on `session.created` | I9 | passing |
| plugin: backfill existing sessions, oldest first | I10 | passing |
| plugin: retry after outage, `pending/` survives | I11 | passing |
| plugin: subagent registered with parent present | I12 | passing |
| plugin: backfill across projects, child linked to parent | I13 | passing |
| plugin: live event for another location ignored | I14 | passing |
| plugin: unload stops the watcher | I14 | passing |

Every unique API path and operation shipped in 0.3.1, including the `masp setup` / `doctor` / `service` commands and the activity path (I18), is covered by an approved, passing integration test. The rows marked `planned` and `pending approval` belong to the 0.4.0 generalisation (LLD v1.0, Parts C and D): the platform facet and the Claude Code adapter. No file exists for them yet.
