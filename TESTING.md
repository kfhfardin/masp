# MASP test registry

Updated with every code change (HLD §17.1, T7). `npm run test:registry` checks this file against the test files on disk; `npm run test:ratio` fills the line counts.

## Real code (T3)

| package | real code lines | unit test files | ratio (lines per test) |
|---|---|---|---|
| packages/shared | 121 | 0 (schemas only, no core functions) | n/a |
| packages/mainspace | 688 | 3 | 229 |
| packages/opencode-masp | 419 | 4 | 105 |

Yardstick: about one unit test file per 200 lines of real code. Above 1 per 100 fails CI; below 1 per 400 warns.

## Unit tests (T2, T4) — no approval needed

| file | core function |
|---|---|
| packages/mainspace/test/register.test.ts | RegistryService.register |
| packages/mainspace/test/list.test.ts | RegistryService.list |
| packages/mainspace/test/linkWaitingChildren.test.ts | SqliteRepository.linkWaitingChildren |
| packages/opencode-masp/test/acceptsLive.test.ts | SessionFilter.acceptsLive |
| packages/opencode-masp/test/build.test.ts | RegistrationBuilder.build |
| packages/opencode-masp/test/attempt.test.ts | RegistrationQueue.attempt |
| packages/opencode-masp/test/backfillRun.test.ts | Backfill.run |

## Integration tests (T5, T6) — each requires owner approval before the file is created

| id | file | exercises | why it must exist | proves | status | approved by / date |
|---|---|---|---|---|---|---|
| I1 | test-integration/I1-register-live.test.ts | Real `masp serve` + plugin in a real OpenCode service; create a session; spawn a subagent; two rows within 2 s, child linked, both online; `GET /` shows both | The only test that proves the OpenCode event name, the `Session.Info` shape, the HTTP contract, and the SQLite write line up. Unit tests fake every one of those boundaries | A1 A2 A5 A7 | pending | — |
| I2 | test-integration/I2-retry-when-down.test.ts | Stop server; create session; start server; row within 30 s with no user action | Proves a real `ECONNREFUSED` is classified retryable and `pending/` survives in real `ctx.storage` across a plugin reload | A4 | pending | — |
| I3 | test-integration/I3-backfill-history.test.ts | Seed 50 sessions across 2 projects (with subagents, one child-before-parent pair) before install; install; 50 rows `backfill`/`offline`, parents linked, oldest first | "All previous sessions visible" rests on `ctx.session.list` without `directory` spanning all projects, which the OpenCode docs do not state | A9 A5b | pending | — |
| I4 | (not yet proposed) | `POST /v1/agents` 400 validation mapping | — | — | deferred | — |
| I5 | (not yet proposed) | `GET /v1/agents` filters and cursor; `GET /v1/agents/{id}` 200 and 404 | — | — | deferred | — |
| I6 | (not yet proposed) | `GET /v1/events` default/`since`/`type`/`subject_id`; `GET /healthz` | — | — | deferred | — |
| I7 | (not yet proposed) | Two open locations, one session created, exactly one `POST`; plugin unload stops timers and stream | — | — | deferred | — |

## Coverage matrix (T5): every unique API path and operation

| path or operation | covered by | status |
|---|---|---|
| `POST /v1/agents` live → 201 | I1 | pending |
| `POST /v1/agents` replay → 200 | I2 | pending |
| `POST /v1/agents` backfill origin → offline | I3 | pending |
| `POST /v1/agents` invalid → 400 | I4 | deferred |
| `GET /v1/agents` default list and order | I1 | pending |
| `GET /v1/agents` filters (`kind`, `origin`, `parent_agent_id`, `presence`, `directory`) and cursor | I5 | deferred |
| `GET /v1/agents/{agent_id}` 200 and 404 | I5 | deferred |
| `GET /v1/events` default, `since`, `type`, `subject_id` | I6 | deferred |
| `GET /` | I1 | pending |
| `GET /healthz` | I6 | deferred |
| plugin: live registration on `session.created` | I1 | pending |
| plugin: subagent registered with parent present | I1 | pending |
| plugin: subagent before parent, later linked | I3 | pending |
| plugin: retry after outage, `pending/` survives reload | I2 | pending |
| plugin: backfill all sessions, all projects, oldest first | I3 | pending |
| plugin: live event for another location ignored | I7 | deferred |
| plugin: unload stops timers and stream | I7 | deferred |
