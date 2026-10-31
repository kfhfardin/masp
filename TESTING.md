# MASP test registry

Updated with every code change (HLD §17.1, T7). `npm run test:registry` checks this file against the test files on disk; `npm run test:ratio` fills the line counts.

## Real code (T3)

| package | real code lines | unit test files | ratio (lines per test) |
|---|---|---|---|
| packages/shared | 347 | 0 (schemas only, no core functions) | n/a |
| packages/adapter-core | 634 | 5 | 127 (shared by every adapter: tested once) |
| packages/adapters/opencode | 644 | 5 | 129 |
| packages/adapters/claude-code | 533 | 3 | 178 (the scanner and the entry do real I/O and are exercised through the Claude Code harness) |
| packages/mainspace | 2791 | 10 | 279 (the dashboard HTML in `routes/ui.ts`, the MCP route and the OS-specific service installers have no core functions; they are integration-tested) |

Yardstick: about one unit test file per 200 lines of real code. Above 1 per 100 fails CI; below 1 per 400 warns.

## Unit tests (T2, T4) — no approval needed

| file | core function |
|---|---|
| packages/mainspace/test/register.test.ts | RegistryService.register |
| packages/mainspace/test/list.test.ts | RegistryService.list |
| packages/mainspace/test/linkWaitingChildren.test.ts | SqliteRepository.linkWaitingChildren |
| packages/mainspace/test/upsertOpenCodeConfig.test.ts | upsertOpenCodeConfig |
| packages/mainspace/test/touch.test.ts | RegistryService.touch (derived presence, title mirroring) |
| packages/mainspace/test/upsertClaudeSettings.test.ts | upsertClaudeSettings |
| packages/mainspace/test/describe.test.ts | DiscoveryService.describe |
| packages/mainspace/test/active.test.ts | DiscoveryService.active (and directory, whoami) |
| packages/mainspace/test/dispatchCreate.test.ts | DispatchService.create (and list, pending, waitForPending) |
| packages/mainspace/test/markDelivered.test.ts | DispatchService.markDelivered (and acknowledge, inbox) |
| packages/adapter-core/test/attempt.test.ts | RegistrationQueue.attempt (timer and next-drain retry modes) |
| packages/adapter-core/test/report.test.ts | ActivityReporter.report (titles and work lines unthrottled) |
| packages/adapter-core/test/renderContext.test.ts | renderContext (and excerpt) |
| packages/adapter-core/test/frameDispatch.test.ts | frameDispatch (and frameDispatches) |
| packages/adapter-core/test/pollerOnce.test.ts | DispatchPoller.once (and the loop, claimAndDeliver) |
| packages/adapters/opencode/test/acceptsLive.test.ts | SessionFilter.acceptsLive |
| packages/adapters/opencode/test/build.test.ts | RegistrationBuilder.build |
| packages/adapters/opencode/test/backfillRun.test.ts | Backfill.run (native list and HTTP fallback) |
| packages/adapters/opencode/test/buildSystemPart.test.ts | buildSystemPart |
| packages/adapters/opencode/test/decideDelivery.test.ts | decideDelivery (and SessionStatusMap, makeDeliverer) |
| packages/adapters/claude-code/test/handle.test.ts | HookDispatcher.handle (incl. dispatch context and the Stop wake) |
| packages/adapters/claude-code/test/stopDecision.test.ts | stopDecision |
| packages/adapters/claude-code/test/summarize.test.ts | transcript.summarize (and titleFrom, transcriptID) |

## Integration tests (T5, T6) — each requires owner approval before the file is created

Each test is one path or one operation. S-tests (I1–I8, I15, I17, I22) start a real `masp serve` on a temp data dir and talk HTTP or run the CLI; they need no agent platform. P-tests (I9–I14, I16, I18) load the plugin into a real, isolated OpenCode service from the pinned `@opencode/cli` dev dependency. In 0.4.0 (LLD §13.2) the adapter rows become **duty tests**: written once against the `AdapterHarness` interface in `test-integration/adapters/` and run once per harness; the OpenCode harness drives the real OpenCode, the Claude Code harness drives the built hook script with the documented stdin payloads and synthetic transcripts against a real `masp serve` (no Anthropic account; F-22). Platform directories hold only what one platform alone does (I14 OpenCode, I19 Claude Code). M-rows are manual checks on the owner's machine against the real product and have no file.

| id | file | exercises | why it must exist | proves | status | approved by / date |
|---|---|---|---|---|---|---|
| I1 | test-integration/server/I1-serve-health.test.ts | `masp serve` on a temp dir; `GET /healthz` → 200 `{ok:true, db:"ok"}`; `X-MASP-Version` present | Proves the built CLI boots, finds `schema.sql` in `dist/`, migrates a fresh file, and binds loopback. Nothing else runs the real binary | A8 | approved | owner / 2026-10-28 |
| I2 | test-integration/server/I2-register-live.test.ts | `POST /v1/agents` (live) → 201 with `agent_key`; `GET /v1/agents/{id}` → 200, `presence: online` | The one write path, through the real HTTP stack and real file-backed SQLite (unit tests use `:memory:`) | A1 A6 | approved | owner / 2026-10-28 |
| I3 | test-integration/server/I3-register-replay.test.ts | Same body twice → second response 200, `created:false`, no `agent_key` | Proves the UNIQUE index and the 200 mapping hold on disk, not only in memory | A3 A6 | approved | owner / 2026-10-28 |
| I4 | test-integration/server/I4-register-invalid.test.ts | Body missing `handle` → 400 `{error:"VALIDATION", issues}` | The only test of the route's 400 mapping; the service test never sees an invalid body | — | approved | owner / 2026-10-28 |
| I5 | test-integration/server/I5-register-backfill.test.ts | `POST` with `origin:"backfill"` → row `presence: offline`, `last_seen = host_updated_at`; `GET /v1/events?subject_id=` shows `agent.registered` only | Proves "recorded but not alive" end to end, including that no `agent.online` leaks through the real stack | A7 A9 | approved | owner / 2026-10-28 |
| I6 | test-integration/server/I6-subagent-link.test.ts | Parent then child → child `parent_agent_id` set; child then parent → `GET /v1/agents/{child}` updated and `agent.parent_linked` in events | The only `UPDATE` in the system, exercised on a real file with real transaction boundaries | A5 A5b | approved | owner / 2026-10-28 |
| I7 | test-integration/server/I7-agents-list.test.ts | Three agents; `GET /v1/agents` default order; `kind`, `origin`, `presence`, `directory`, `parent_agent_id` filters; cursor page 2; `GET /v1/agents/agt_missing` → 404 | Covers every read path of the agents resource through real query-string parsing | A2 | approved | owner / 2026-10-28 |
| I8 | test-integration/server/I8-events-and-page.test.ts | `GET /v1/events` default, `since`, `type`, `subject_id`; `GET /` → HTML containing both handles | Covers the ledger read path and the page, the two things a human looks at | A2 A7 | approved | owner / 2026-10-28 |
| I9 | test-integration/adapters/I9-live-session.test.ts | Plugin loaded into a real OpenCode service pointed at a running `masp serve`; create one session through the OpenCode API; row with `origin: live` within 2 s | The only test that proves the OpenCode event name, the `Session.Info` shape, and the plugin's HTTP call line up. Unit tests fake all three | A1 A2 | approved | owner / 2026-10-28 |
| I10 | test-integration/adapters/I10-backfill.test.ts | Seed 5 sessions in one project before installing the plugin; install; 5 rows `origin: backfill`, oldest first, each with `agent.registered` only (no `agent.online`: never seen alive; presence reads `online` because `last_seen` comes from OpenCode's `time.updated` and the window is 10 min) | "All previous sessions visible" rests on `ctx.session.list` behaviour the docs do not state | A9 | approved | owner / 2026-10-28 |
| I11 | test-integration/adapters/I11-retry.test.ts | Plugin configured against a port with no server; create a session; start `masp serve` on that port; row within 30 s with no user action | Proves a real `ECONNREFUSED` is classified retryable by the real `fetch`, the request persists in real `ctx.storage`, and the backoff timer fires inside OpenCode | A4 | approved | owner / 2026-10-28 |
| I12 | test-integration/adapters/I12-subagent.test.ts | Create a session, then a child session with `parentID`; second row `kind: subagent` linked to the first | Proves the `session.created` event really carries `parentID` for OpenCode subagents and the plugin forwards it | A5 | approved | owner / 2026-10-28 |
| I13 | test-integration/adapters/I13-backfill-projects.test.ts | Seed a parent+child in project A and a session in project B before install; install; activate A only; all three backfilled, child linked, directories correct | Proves `ctx.session.list` without `directory` spans projects and that oldest-first ordering registers a parent before its child | A5b A9 | approved | owner / 2026-10-28 |
| I14 | test-integration/opencode/I14-multi-location-unload.test.ts | Two activated locations; one session in A → exactly one `POST` (counted by a proxy); remove the plugin from config → a new session produces no `POST` | Proves the per-location filter stops duplicate registrations across plugin instances and that unload stops the watcher | — | approved | owner / 2026-10-28 |
| I15 | test-integration/server/I15-principal.test.ts | `GET /v1/principal` → 200 with `principal_id: prn_local`, the OS username as `display_name`, and agent counts that match two registered agents (one subagent, one backfill) | The Owner view of the dashboard is built on this path; it is the only read of the `principal` table and the only aggregate query in Box 1 | — | approved | owner / 2026-10-29 |
| I16 | test-integration/adapters/I16-setup-doctor.test.ts | Run the built `masp setup --no-service --no-restart --no-open` against a temp HOME; the plugin files land in `~/.masp/plugin`, `opencode.jsonc` gains exactly the MASP entry; start an isolated OpenCode with that config; it loads the plugin from that path (`source: local`) and a new session registers live. Then `masp doctor` exits 0 | This is the install path everyone uses from now on. Unit tests cover the config edit; only this proves OpenCode accepts the bundled copy at the path setup writes, which is what removes the second npm package and the `.npmrc` dependency for the plugin | — | approved | owner / 2026-10-29 |
| I17 | test-integration/server/I17-service-lifecycle.test.ts | On the CI runner's OS: `masp service install --port N` → `/healthz` answers and `service status` is `running`; `service uninstall` → stopped and `not installed`; nothing left in the user's startup location | The service installer is the only code that writes outside `~/.masp` and the OpenCode config, and the only code that differs per OS; it was broken on Windows (elevation) in its first version and only a real run shows that | — | approved | owner / 2026-10-29 |
| I18 | test-integration/adapters/I18-activity-title.test.ts | Register a session, wait past a short active window (`MASP_ACTIVE_WINDOW_MIN` set low), confirm it reads `offline`; send a prompt-free activity (e.g. rename or a synthetic message) in the real OpenCode; the row returns to `online` within 5 s and `GET /v1/events` shows `agent.online {via: "activity"}`; then rename the session through OpenCode's API and confirm the agent's `title` follows within 5 s and it is first in `GET /v1/agents` | Presence is now derived from activity the plugin reports, titles arrive after registration, and the listing ranks by last activity; nothing else proves OpenCode emits the subscribed event names (`session.renamed` included) on a real runtime and that the report reaches `POST /v1/agents/{id}/activity` | — | approved | owner / 2026-10-29 |
| I19 | test-integration/claude-code/I19-transcripts.test.ts | Synthetic `$CLAUDE_CONFIG_DIR/projects` tree with what only Claude Code has: a `custom-title` record beating an `ai-title`, an `.orphaned-*` copy, a `.superseded-*` file, an empty transcript, a subagent file under `<session>/subagents/`; `hook.js --backfill` skips what must be skipped, takes `host_version`, model and timestamps from the records, and a second run is incremental (files with older mtimes are not opened) | The generic backfill duty (I10, I13) proves "all history, oldest first, linked" for every harness; the transcript rules themselves exist on no other platform and rest on record shapes the Claude Code docs only partly state (verified on 2.1.308), so a format change must fail loudly here | A12 | approved | owner / 2026-10-29 |
| M1 | (manual, owner's machine, no file) | `claude -p "say hi"` in a project → `@claude-…` row with the right `cwd` within 2 s; a session that spawns a subagent shows the child under it; `/rename` → title at the next `Stop`; `masp doctor` green for both platforms | The only check against the real product; needs an Anthropic account so it cannot run in CI (F-22). Recorded here with date and versions when performed. **Partial result 2026-10-29, Claude Code 2.1.308, masp 0.3.1+**: `claude -p` registered `@claude-36bd` from the project cwd within 3 s (`agent.registered`, `agent.online`), `last_seen` advanced on `Stop`/`SessionEnd`; `masp doctor` all green; `masp setup` backfilled 129 real transcripts (93 subagents linked). The exchange itself did not run (Claude login expired), so title and subagent remain to be seen after `/login` | A10 A11 | approved | owner / 2026-10-29 |
| I20 | test-integration/server/I20-mcp-tools.test.ts | An MCP client (SDK, Streamable HTTP) against `masp serve`: initialize, `tools/list` = 3; three agents, one quiet past a short window; `masp_agents` returns all three with presence and `active_only` the two; `masp_whoami`; `masp_describe` sets handle and summary, a second agent taking the same handle gets `HANDLE_TAKEN`; `agent.described` in the ledger with the agent as actor | Box 2 (LLD 05 §13.2). The only proof the MCP transport, the SDK and the shared tool schemas line up end to end | A17 A18 A19 A20 | approved | owner / 2026-10-29 |
| I21 | test-integration/server/I21-roster-describe.test.ts | `GET /v1/roster`: etag and 304, `window_min`, `space` filter, `total_agents`, active only; `GET /v1/agents?active_only=1`; `POST /v1/agents/{id}/describe`: 200, 400, 404, 409, no-op writes no event | Box 2. The HTTP faces of `DiscoveryService`, used by the OpenCode in-process tools and both adapters' roster clients | A17 A19 | approved | owner / 2026-10-29 |
| I22 | test-integration/adapters/I22-discovery-context.test.ts | Per harness: install; open A; open B; the context B's model receives holds B's identity line and A in the active table; A is given a prompt → B's next context shows A's `now:` excerpt with an age; A quiet past a short window → gone from B's next context; A describes a summary → B's next context shows `says:`; the block respects its line cap | Box 2 duties D6 and the extended D3 on both platforms; nothing else proves the injection channels (OpenCode system prompt, Claude Code `additionalContext`) carry the active table and the live work line, and refresh them | A15 A16 A16b A21 | approved | owner / 2026-10-29 |
| I23 | test-integration/adapters/I23-discovery-tools.test.ts | Per harness: from A call `masp_agents` and `masp_describe` through the platform's own tool path (OpenCode in-process tool with the session bound; Claude Code MCP with the injected `agent_id`); the registry reflects each | Box 2 duty D7 on both platforms through the real session → agent binding | A18 A20 | approved | owner / 2026-10-29 |
| M2 | (manual, owner's machine, no file) | An OpenCode thread and a Claude Code session open at once; each asked "who else is working right now?" names the other; one sets a summary with `masp_describe` and the other sees it on its next prompt | Box 2 with the real products and real models. **Performed 2026-10-29, Claude Code 2.1.312, OpenCode 2.0.28 (desktop), masp 0.4.0+ on main**: a `claude -p` run, given only its SessionStart context, listed the three active OpenCode threads by handle and quoted @opencode-0aac's `now:` line (and refused to treat it as an instruction); a second run with the MCP tools allowed (`--allowedTools mcp__masp__*`) called `masp_describe` (summary set, `agent.described` with its own agent as actor) and `masp_agents` (listed itself and the others); the OpenCode thread that built the box then saw `@claude-e412 � says: M2 check: real Claude Code describing itself` in its own `[MASP]` block. Note for users: in `-p` mode Claude Code asks for a tool grant unless `mcp__masp__*` is allowed | A15 A16 A17 A18 | approved | owner / 2026-10-29 |
| I24 | test-integration/server/I24-dispatch-http.test.ts | `POST /v1/agents/{id}/dispatches` (201, 200 on a repeated idempotency_key, 400, 404); `GET /v1/dispatches` filters and `wait=` (returns on create, empty list at the deadline); `POST …/delivered` once, then 409 and 403 for another agent; `POST …/ack` 200 / 409 / 403, ack of a pending one delivers first; `GET /v1/agents/{id}/dispatches`; `dispatch.created` with actor `prn_local` and no text, `dispatch.delivered` / `dispatch.acknowledged` with the agent as actor | Box 6 Part 1 (LLD 06 §13.2). The HTTP faces of `DispatchService`, used by every adapter and the CLI; the once-only guarantee is a database condition and must be proven over HTTP | A22 A23 A24 A28 A31 | approved | owner / 2026-10-29 |
| I25 | test-integration/server/I25-dispatch-tools.test.ts | Over `/mcp`: `masp_inbox` returns the caller's dispatches and marks pending ones delivered `via: tool.inbox`; `masp_ack` with a note moves one to acknowledged; another agent's ack is `NOT_YOURS` | Box 6 Part 1. The tool path is the only delivery channel a host without hooks has, and the loop closure the owner relies on | A28 | approved | owner / 2026-10-29 |
| I26 | test-integration/adapters/I26-dispatch-deliver.test.ts | Per harness, duty D8: a dispatch to an idle A reaches A's model through the platform's channel with the framed text (OpenCode: a new user message on the session, read through the service API; Claude Code: `additionalContext` at the next prompt, and a `Stop` block within the wake budget, no block when `stop_hook_active`); the registry reads `delivered` with the right `via` and `dispatch.delivered` has A as actor; a dispatch to a session this adapter does not own stays pending; with two pollers only one delivers | Box 6 Part 1. The generic delivery duty on both platforms: the proof that MainSpace → agent works end to end without a model | A25 A26 A27 A29 A30 | approved | owner / 2026-10-29 |
| I27 | test-integration/server/I27-cli-send.test.ts | `masp send @handle "text"` and `masp dispatches --pending` against a running server: handle resolution (active first, then directory), the ambiguity error, `--wait` following a dispatch to delivered | Box 6 Part 1. The owner's command-line face | A32 | approved | owner / 2026-10-29 |
| M3 | (manual, owner's machine, no file) | From the dashboard, send to an idle real OpenCode thread: it starts a turn, works, calls `masp_ack`; send to a real Claude Code session mid-task: it continues at `Stop` with the dispatch; the notes show on the dashboard | Box 6 Part 1 with the real products and real models. **Performed 2026-10-29, Claude Code 2.1.312, OpenCode 2.0.28 (desktop), masp 0.6.0 on main**: (1) a `claude -p` session was given a slow counting task; a dispatch created mid-turn was delivered at its `Stop` (`via: claude-code.stop`), the model continued, answered `FOLLOWUP` and called `masp_ack` with the note `done`; the ledger shows `dispatch.created` by `prn_local`, `dispatch.delivered` and `dispatch.acknowledged` by the agent. (2) `masp send @opencode-3498 … --wait 90` to an idle real OpenCode thread: `delivered via opencode.synthetic`, the thread started a turn, answered `ROUNDTRIP` and called the in-process `masp_ack`; the CLI printed `acknowledged: acked from OpenCode`. Along the way M3 found that on the Code Mode runtime the in-process tools never reached the model without a declared namespace and JSON-Schema inputs (fixed in the same step) | A25 A27 A28 A32 | approved | owner / 2026-10-29 |
| I28 | test-integration/server/I28-subspace-http.test.ts | `POST /v1/subspaces` (201, MEMBER_UNKNOWN, cap, idempotency), `…/messages` (201, 403 NOT_MEMBER, 409 CLOSED, `to`), `GET /v1/subspaces/{id}` (order, since_seq, marks the caller's message dispatches delivered via tool.read, unread), `PUT …/fields/{name}` (each of the six types, 400 TYPE), `…/invitations` and `…/answer` (owner only, accept/decline once, the invitee's dispatch), `…/requests` and `…/answer` (any non-member, approve/deny once with reason, denied-recently), a non-member's read gives the existence view and 403 for content, `?scope=all` with the caller's relation, `…/leave` and `…/remove` (reason required, owner only, an ended member refused and reading up to its seq, a member quiet past the window still a member and still receiving), `…/close` (once, then 409), `GET /v1/subspaces`; ledger actors; no message text in events | Box 6 Part 2 (LLD 07 §13.2). The HTTP faces of `SubspaceService` | A33 A34 A36 A37 A40 A43 A44 | pending | — |
| I29 | test-integration/server/I29-secret-http.test.ts | `POST …/secrets` (201, 409 EXISTS), `…/secrets/{name}/take` once (200), then 409 TAKEN with by and at, 403 NOT_FOR_YOU, `*` first-come, the observer refused; the value absent from every list, event and dashboard payload; `secret.key` created 0600 | Box 6 Part 2. The secret path has one job: the value goes to one place, once | A38 A39 A43 | pending | — |
| I30 | test-integration/server/I30-subspace-tools.test.ts | The sixteen tools over `/mcp` from three agents: A opens with B; C sees it exists (`scope: all`) and requests, A approves; a round trip A → B → C → A; A invites D who declines; a field; a secret put by A and taken by B; close | Box 6 Part 2. The tool path is what Claude Code uses | A33 A34 A36 A37 A38 A39 A40 | pending | — |
| I31 | test-integration/adapters/I31-subspace-deliver.test.ts | Per harness, duty D9: A opens a subspace with B; B's channel carries the framed open message and then A's say, framed as from A in the subspace (not the user); B's context block lists the subspace with unread and the waiting secret name; B's read marks delivered; two pending messages arrive as one frame; A invites C and C's channel carries the framed invitation, C accepts through its tool binding and receives the next say | Box 6 Part 2. The conversation duty on both platforms: the proof that agent → agent works end to end without a model | A35 A41 | pending | — |
| M4 | (manual, owner's machine, no file) | A real OpenCode thread opens a subspace with a real Claude Code session, sets a field, puts a secret; Claude Code answers through `masp_subspace_say` and takes the secret; the owner posts from the dashboard; both threads see the exchange in their blocks; the owner never sees the value | Box 6 Part 2 with the real products and real models | A35 A38 A39 A41 A42 | pending | — |

### Adapter duty tests run per harness (0.4.0, LLD §13.2–13.3)

The adapter rows above (I9, I10, I11, I12, I13, I16, I18) are written once against the `AdapterHarness` interface in `test-integration/adapters/`; the same file runs as `I<n> [opencode]` and `I<n> [claude-code]`. Their assertions do not change. What the owner approves here is the second harness on each existing row; there is no separate "Claude Code live registration" test, no separate retry, backfill or setup test, so nothing is tested twice.

The Claude Code harness (`test-integration/harness/claude-code.ts`) runs by default and in CI (its own job, node only) since the rows below were approved. Validated locally by the implementer on 2026-10-29: all 7 duty files, 9 cases, pass on the Claude Code harness (5.4 s), and 18/18 with both harnesses together.

| duty test | id | harnesses | `[claude-code]` run |
|---|---|---|---|
| live-session | 9 | opencode, claude-code | approved, owner / 2026-10-29 |
| subagent | 12 | opencode, claude-code | approved, owner / 2026-10-29 |
| backfill | 10 | opencode, claude-code | approved, owner / 2026-10-29 |
| backfill-projects | 13 | opencode, claude-code | approved, owner / 2026-10-29 |
| activity-title | 18 | opencode, claude-code | approved, owner / 2026-10-29 |
| retry | 11 | opencode (timer), claude-code (drain at next event) | approved, owner / 2026-10-29 |
| setup-doctor | 16 | opencode, claude-code (foreign hook preserved, six entries, `meta.json`, idempotent) | approved, owner / 2026-10-29 |
| multi-location-unload | 14 | opencode only (`test-integration/opencode/`) | — |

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
| `GET /v1/agents?platform=` | I7 | passing |
| `GET /v1/principal` `by_platform`; dashboard platform facet | I8 | passing |
| adapter duties D1–D5 on Claude Code (live, subagent, backfill, activity/title, retry, setup/doctor) | I9, I12, I10, I13, I18, I11, I16 `[claude-code]` | passing |
| claude-code only: transcript rules, incremental backfill | I19 | passing |
| claude-code: the real product | M1 (manual) | approved; registration half performed 2026-10-29, title/subagent half after `/login` |
| Box 2: `/mcp` initialize, `tools/list`, `masp_whoami`, `masp_agents`, `masp_describe` | I20 | passing |
| Box 2: `GET /v1/roster`, `GET /v1/agents?active_only`, `POST /v1/agents/{id}/describe` | I21 | passing |
| Box 2: adapter duty D6 (roster in context, live work line) on both platforms | I22 | passing |
| Box 2: adapter duty D7 (tools bound to the session) on both platforms | I23 | passing |
| Box 2: setup writes the Claude Code MCP entry (`claude mcp add`); doctor checks it and `/v1/roster` | I16 | passing |
| Box 2: dashboard active table, now, summary and space facet | I8 | passing (renders from `/v1/roster`; asserted by I8b's page checks) |
| Box 2: the real products | M2 (manual) | performed 2026-10-29, both directions |
| Box 6 Part 1: `POST /v1/agents/{id}/dispatches`, `GET /v1/dispatches` (+ `wait`), `POST /v1/dispatches/{id}/delivered`, `POST /v1/dispatches/{id}/ack`, `GET /v1/agents/{id}/dispatches` | I24 | passing |
| Box 6 Part 1: `masp_inbox`, `masp_ack` over `/mcp` | I25 | passing |
| Box 6 Part 1: adapter duty D8 (deliver) on both platforms | I26 | passing |
| Box 6 Part 1: `masp send`, `masp dispatches` | I27 | approved, building |
| Box 6 Part 1: dashboard Send box and Dispatches view | I8 | passing (page checks) |
| Box 6 Part 1: the real products | M3 (manual) | performed 2026-10-29, both platforms |
| Box 6 Part 2: `POST /v1/subspaces`, `GET /v1/subspaces`, `GET /v1/subspaces/{id}`, `…/messages`, `…/members`, `…/fields/{name}`, `…/invitations`, `…/invitations/answer`, `…/requests`, `…/requests/answer`, `…/leave`, `…/remove`, `…/close`, `GET /v1/roster?agent_id=` | I28 | pending approval |
| Box 6 Part 2: `…/secrets`, `…/secrets/{name}/take` | I29 | pending approval |
| Box 6 Part 2: the sixteen subspace tools over `/mcp` | I30 | pending approval |
| Box 6 Part 2: adapter duty D9 (converse) on both platforms | I31 | pending approval |
| Box 6 Part 2: dashboard Subspaces view, observer post | I8, to extend | planned |
| Box 6 Part 2: the real products | M4 (manual) | pending approval |
| plugin: live registration on `session.created` | I9 | passing |
| plugin: backfill existing sessions, oldest first | I10 | passing |
| plugin: retry after outage, `pending/` survives | I11 | passing |
| plugin: subagent registered with parent present | I12 | passing |
| plugin: backfill across projects, child linked to parent | I13 | passing |
| plugin: live event for another location ignored | I14 | passing |
| plugin: unload stops the watcher | I14 | passing |

Every unique API path and operation in 0.4.0, on both platforms, including the `masp setup` / `doctor` / `service` commands, the activity path and the platform facet, is covered by an approved, passing integration test. The adapter duty rows run on every harness. Box 2 (agent discovery, LLD 05) is covered the same way: I20–I21 on the server, I22–I23 once per harness, M2 performed on both real products. M1 is the one check still half-done (its title/subagent half follows the owner's next interactive Claude Code session). Box 6 Part 1 (dispatch, LLD 06) is covered the same way: I24, I25, I27 on the server, I26 once per harness, M3 performed on both real products. The rows marked `pending approval` and `planned` belong to **Box 6 Part 2, subspaces** (LLD 07); no file exists for them.
