# MASP test registry

## Purpose and rules

This file is the test registry and the verification record. It lists every unit and integration test, the owner's approval of each integration and manual check, the coverage of every API path and operation, and the evidence behind each release and deployment. Design and operating documents describe behavior; evidence lives here.

The binding rules are in [AGENTS.md](AGENTS.md) (HLD §17.1): tests never live under `src/` (T1); one unit file per core function, named after it (T2); about one unit file per 200 lines of real code (T3); every unit file is listed below (T4); one approved integration test per unique API path and operation, with the coverage matrix naming each one as covered or deferred (T5); **every integration test needs the owner's approval before its file is created** (T6); this file changes in the same change as any source or test (T7); every package and `src/` directory has an `AGENTS.md` (T8).

`npm run test:registry` checks T1, T4, T6 and T8 against this file. `npm run test:ratio` prints the counts in the real-code table. `scripts/verify-release.mjs` checks the acceptance rows and lines the release workflow requires. A passing local test is not publication, and publication is not deployment: each is recorded separately.

## Current verification

Checked 2026-11-05 for release **0.11.4**.

| check | result |
|---|---|
| Unit | `npm run check` (typecheck, unit tests, registry, ratio) passed **140 unit cases in 48 files** |
| Integration files | **44 approved files**: I1–I47, with I32 retired with its route, I37 merged into I36 and I42 deferred (no file) |
| Server suite | 35 of 35 cases in 20 files (I44 included; I38 run alone) |
| Host suites | Every integration under `adapters/`, `opencode/`, `claude-code/` and `codex/` on OpenCode, Claude Code and pinned Codex `0.165.0-alpha.1.2`: **63 of 63 cases in 23 files** (59 in the parallel run, I47 and I36 alone), I16b included |
| CI | Five jobs (checks, server, OpenCode, Claude, Docker) passed in [CI 41592036637](https://github.com/kfhfardin/masp/actions/runs/41592036637) on `d797a19` |
| Native parity | `.github/workflows/parity.yml` runs macOS ARM64/Intel and Linux x64/ARM64; last verified run [41261204287](https://github.com/kfhfardin/masp/actions/runs/41261204287) (before 0.11.0, see the release history) |
| Manual | M2–M7, M9 and M10 passed; M1 is a historical partial result; M8 is deferred |

Practical notes: I38 needs Windows `tar.exe`; Git Bash's `tar` breaks its loopback registry fixture. The Codex harness needs the pinned engine (`@openai/codex@0.165.0-alpha.1.2`, selected through `CODEX_BIN` exactly as `parity.yml` does); any other installed Codex reports `incompatible` before a case runs.

### 0.11.4 release acceptance

LLD 10: every Agent's context carries the same MASP rules, a confirmation that did not come back is reported to the Agent with a next step, and the Claude Code hook allows MASP's own calls with the bound input so auto mode does not block MASP's confirmation (MASP's own form still asks the user). LLD 09 release acceptance: passed. `npm run check` passed 140 unit cases; the server suite passed (35 of 35); every host integration passed on OpenCode, Claude Code and Codex 0.166.0 (62 of 62); `main` at `4ccd256` passed ci and native parity (macOS Intel on a re-run). Since parity moved to Codex 0.166.0, the macOS Intel lane has failed timing-sensitive Codex cases on first runs three times (I9 2324 ms against its 2 s limit on `3273f98`; I31 waiting for a consented room read and I22 on the active table on `4ccd256`) and passed each time on a re-run, while the other three lanes passed. Recorded as a follow-up: give those Codex cases more time on the slowest lane, or find what in Codex 0.166.0 is slower there.

### 0.11.3 release acceptance

The relay follows an installed upgrade over the host's open connection (see Relay self-upgrade below), and every host is accepted from a floor with no ceiling (see Host version policy below; Codex 0.165.0 or newer, so the owner's 0.166 desktop app works), so open Claude Code and Codex sessions need no reconnect after an upgrade from this release on; relays started before it need one reconnect, once. 
LLD 09 release acceptance: passed. `npm run check` passed 136 unit cases; the server suite passed (35 of 35, I38 alone); every host integration passed on OpenCode, Claude Code and pinned Codex (59 of 59 in the parallel run) plus I47 (3 of 3) and I36 alone; `main` at `addb49b` passed ci and native parity on all four platforms, including both macOS runners that had failed on the first push of the relay shell.

### Reaching the user for confirmation (LLD 10, 2026-11-05)

After 0.11.3 a Codex thread's invitation reached neither invitee's user: Claude Code's auto mode refused the Agent's `masp_subspace_accept` because the MASP `PreToolUse` hook changed the call's input without a permission decision, and Codex declined MASP's form on its own (the ledger shows both denials in the same second as the request). LLD 10 adds: (D1) a standing "MASP rules" line in every Agent's context on every host (`MASP_RULES`, `renderContext`), (D2) a pending result that tells the Agent its user's confirmation did not come back (`confirmation: "not_answered"`, with a next step) instead of a bare pending status, and (D3) `permissionDecision: "allow"` from the Claude Code hook for MASP's own tools, the pairing Claude Code documents for a hook that changes input. MASP's own form still asks the user. Tests: `renderContext.test.ts` (rules present once, before the provenance line), I33 (an answer without a choice stays pending with `not_answered`), I39 (the hook answers `allow` with the bound input).

### Host version policy (2026-11-05)

Codex tool calls from the owner's desktop app (engine `0.166.0-alpha.5.1`) were refused with `CODEX_IDENTITY_UNSUPPORTED` because four checks required the exact engine `0.165.0-alpha.1.2`. On the owner's direction the adapter is now permissive and multi-version: any engine from `0.165.0` on is accepted through one shared policy (`codexSupport` in `@masp/shared`; the per-call binding, engine discovery, the stored enrollment and the installer all use it), the verified engines are listed, and CI parity runs the newest one. The same policy now covers OpenCode and Claude Code (`hostSupport` and `HOST_SUPPORT` in `@masp/shared`, used by the installer's `planHost` and by the release catalog): a floor per host and no ceiling, so a newer major (OpenCode 3.x, Claude Code 3.x) or a prerelease is configured as untested instead of being refused as `incompatible` or `version_unknown`; only an older or unreadable version is refused. Neither adapter has a version check of its own at runtime. The binding stays strict about what actually identifies a call: the reserved metadata shape is checked on every call and fails closed. The 0.165 to 0.166 move was reviewed in the open Codex source (identical `turn_metadata.rs`; `mcp_tool_call.rs` changed only in trace recording). Verified: every Codex integration (17 files, 23 cases, none skipped) on the real `0.166.0-alpha.5.1` engine and again on `0.165.0-alpha.1.2`; `hostSupport.test.ts`, the rewritten `planHost.test.ts` and the extended `callerThread.test.ts`.

Supported builds, verified 2026-11-05: OpenCode 2.2.0 or newer (verified 2.2.0 and 2.2.5, the latest `@opencode/cli`); Claude Code 2.1.316 or newer (verified 2.1.316 through the hook harness and 2.1.318, the latest, in the owner's daily use with this release's hooks and relay); Codex desktop engine 0.165.0 or newer (verified 0.165.0-alpha.1.2, 0.166.0-alpha.5.1 and 0.166.0, the latest stable build). The stable 0.166.0 was checked in the Codex source first (`turn_metadata.rs` and `mcp_tool_call.rs` identical to `0.166.0-alpha.5.1`) and then run: every Codex integration (17 files, 23 cases) passed on it; one parallel run failed I22 [codex] on its quiet-agent timing and I22 then passed 3 of 3 alone and the full Codex set passed again. CI parity now runs `@openai/codex@0.166.0`. The README and DEPLOY.md list these builds from `HOST_SUPPORT`. I36 failed once at its time limit after the host suites and passed alone (114 s).

### Relay self-upgrade (2026-11-05)

The stdio relay is now a small shell that owns the host connection plus an engine that belongs to one release. After an upgrade the shell loads the engine of the installed release and carries on over the same connection, so open Claude Code and Codex sessions no longer need an MCP reconnect or a restart. Relays built before this change cannot do it and still need one reconnect once. Evidence: `planUpgrade.test.ts`; I47 (approved 2026-11-05) on both relay paths: a relay of a mismatched release answers `INCOMPATIBLE_RELEASE`, follows the installation to the matching release on the same open connection, does not switch under a call that is waiting for the human, never replays it, and moves once idle; the Codex relay moves to the new engine and binding the same way. I39, I41, I34 and I46 pass unchanged on the refactor. Verified: 136 unit cases, the server suite (35 of 35), every host suite (59 of 59), I47 (2 of 2), I38, and I36 alone (its loopback package registry fixture once answered HTTP 500 for a dependency tarball in a full parallel run; it passes alone, as before).

Parity finding, 2026-11-05: the first push of the relay shell failed `native parity` on both macOS runners ("timed out waiting for Claude relay connection" in every Claude Code case) and passed on Linux. macOS reaches its temp and home directories through a symlink (`/var` is `/private/var`), so the shell compared the real path of the release it runs from with the aliased path in `install/state.json` as text, took the alias for a newer release and swapped to the same engine on every check, dropping calls during each swap. The shell now compares real paths and loads a release at most once per process, and a release that fails to load is retried after a minute, not on every check. I47 gained a case in which the installation names the running release through an alias (a directory junction on Windows); it fails (one move) with both guards disabled and passes with them.

### 0.11.2 release acceptance

Patch release for a restart bug found while upgrading the owner's installation to 0.11.1 on 2026-11-05. Every start re-runs every migration step, and the schema v4 step recreated a unique index (`subspace_secret_waiting_idx`, one unsent secret per room, name and recipient) that schema v6 had replaced. A retained vault secret that a newer put had retired still has `taken_at` NULL, so a database holding a replaced vault secret failed with `UNIQUE constraint failed: subspace_secret...` and the server could not start. The same applies to 0.11.0 and 0.11.1 and to any build of the LLD 09 code. The v4 step now creates that index only before schema v6. `migrate.test.ts` reproduces the failure (it fails on the old code with the same error) and passes with the fix; the fixed build was also started on a copy of the owner's real backed-up database (schema v6, 304 agents) on a spare port and came up healthy.

LLD 09 release acceptance: passed. `npm run check` passed 135 unit cases; the server suite passed (35 of 35); every host integration passed on OpenCode, Claude Code and pinned Codex (59 of 59 in the parallel run). I36 and I38 do not touch the changed step.

### 0.11.1 release acceptance

Security release: the twelve findings of the 2026-11-03/04 audit (reviewed one at a time with an independent agent) plus the I20 and subspaceOpen test-timing fixes. Behavior, in short: native consent answers count only on a transport that presents the host's adapter credential and call tokens live two minutes; signed tokens are channel-bound (owner cookie versus bearer); every route refuses a rebound Host, cross-site or other-port requests and a foreign Origin, and bodies over 256 KB; the owner cookie is `Path=/v1` and `Secure` over HTTPS and Origin matching includes the scheme (`X-Forwarded-Proto` only with `MASP_ALLOW_REMOTE=1`); peer text cannot forge or close a MASP frame; approvals are bound to the handles they name; CLI input and Windows scripts are validated and `taskkill` verifies the process; the owner credential cannot act as an Agent; per-poll and per-read decryption is bounded by what is returned; client times are clamped to the server clock; the recovery digest is confirmed by receipt instead of by reading. The schema stays at v6; no migration. Each item is recorded below in the order it was done.

LLD 09 release acceptance: passed. `npm run check` passed 134 unit cases; the server suite passed (35 of 35, I38 alone); every host integration passed on OpenCode, Claude Code and pinned Codex (59 of 59 in the parallel run, I36 alone); main passed ci and native parity on `54eaf95` (CI and parity on all four platforms). I36 failed once at its time limit while the machine was loaded by other work and passed alone on the next run (163 s); it is load-sensitive, as recorded for I38.

### 0.11.0 release acceptance and publication

LLD 09 release acceptance: passed. `npm run check` passed 122 unit cases; every server integration passed, including I44; every host integration passed on OpenCode, Claude Code and pinned Codex (60 of 60, including I45 and I46); all five CI jobs passed on `ba6efaf`; M10 passed (owner-reported); the local service has run this code since 2026-11-03 with verified backups. The release gate requires I44, I45, I46 and M10 to be approved and this line to be recorded.

Publication, 2026-11-03: tag `v0.11.0` at `d797a19`. [CI 41592036637](https://github.com/kfhfardin/masp/actions/runs/41592036637) passed all five jobs on that commit. [Release workflow 41592676850](https://github.com/kfhfardin/masp/actions/runs/41592676850) passed `verify` (paired versions, acceptance gate and the full integration suite), `publish to GitHub Packages`, `docker` (amd64 and arm64) and `github-release`. Published, all private: `@kfhfardin/masp@0.11.0` and `@kfhfardin/masp-adapter@0.11.0` on GitHub Packages; `ghcr.io/kfhfardin/masp:0.11.0`, `:0.11` and `:latest`; the [v0.11.0 Release](https://github.com/kfhfardin/masp/releases/tag/v0.11.0) with both tarballs. These are the only two published npm packages: the standalone `@kfhfardin/opencode-masp` and `@kfhfardin/claude-code-masp` were deleted from GitHub Packages on 2026-11-03, with local copies kept in `~/.masp-backups/retired-packages-1793683967`.

### Local deployment

The owner's installation on `http://127.0.0.1:8787` runs the 0.11.0 code built from `main`, schema v6, with all three host adapters. LLD 09 was installed on 2026-11-03 (first at `4e8991d`) after integration verification. Backup `~/.masp-backups/before-lld09-1793677322399` holds the online and stopped SQLite backups, all keys, the previous runtime files, host install state and the `protect-rooms` backup. `masp protect-rooms` sealed 44 messages, 3 fields, 65 dispatches, 1 note and 5 receipts, ended 7 owner observer memberships, verified 40 messages against their ledger hashes with no mismatches and left no plaintext. Afterwards all 269 Agents, 779 events, 7 rooms, 44 messages and 65 dispatches were present, keys were unchanged, integrity passed, no work lines were stored, the OpenCode plugin was active on the new files, self-spaces provisioned on first context and the owner saw room metadata only.

**0.11.4, 2026-11-05.** Upgraded from 0.11.3 with the published `@kfhfardin/masp-adapter@0.11.4` run from outside the checkout (backup `~/.masp-backups/before-upgrade-1793887853153`, operation `committed`, `/healthz` 0.11.4). First live proof of the relay self-upgrade: the open Claude Code relay (pid 49636, started 03:27) and the open Codex relay (pid 54084, started 03:32) both reported `ready` on 0.11.4 within seconds, with no reconnect and the same processes. First live proof of LLD 10 D3: in this Claude Code session in auto mode, `masp_subspace_accept` for a Codex thread's invitation was no longer refused by auto mode; MASP's own confirmation asked the owner, who allowed it, and the session joined. (The first attempt reached MainSpace but its confirmation expired after the relay's connection dropped during the upgrade; the call was not replayed, and a fresh attempt joined.)

**0.11.3, 2026-11-05.** Upgraded from 0.11.2 with the published `@kfhfardin/masp-adapter@0.11.3` run from outside the checkout (backup `~/.masp-backups/before-upgrade-1793877407885`, operation `committed`, `/healthz` 0.11.3). The plan and the result report OpenCode 2.2.5, Claude Code 2.1.318 and Codex 0.166.0-alpha.5.1 as configured; Codex was `incompatible` before this release. After the owner's `/mcp` reconnect the Claude Code relay reported `ready` on 0.11.3. The Codex relay still running from 0.11.2 reported `incompatible` and was stopped; Codex starts a new relay when a thread starts, so the owner opens a new Codex thread once. Relays started from 0.11.3 on follow later upgrades over their open connection.

**0.11.2, 2026-11-05.** The installation now runs the published `@kfhfardin/masp@0.11.2` from `~/.masp/runtime/releases/0.11.2` (backup-backed `masp-adapter upgrade`, operation phase `committed`, `/healthz` 0.11.2, schema v6, all 305 agents present). Sequence: the first upgrade to 0.11.1 stopped the old server, took backup `~/.masp-backups/before-upgrade-1793854623045` (integrity ok, schema v6, 304 agents) and then the 0.11.1 server could not start on this database, because the schema v4 migration step recreated a unique index that a replaced vault secret violates (fixed in 0.11.2, see its acceptance section; the data was never modified). MainSpace was down from the stop until the 0.11.2 server started (hours, not minutes; agents kept working without MASP). Two upgrade attempts from inside the repository checkout used the checkout's own workspace build instead of the published package (`npx` resolves the local workspace first) and stopped at planning with "Staged adapter release does not match this installer" without changing anything; run `npx @kfhfardin/masp-adapter@<release> ...` from a directory outside the checkout. Stale operation records were moved, not deleted, to `~/.masp-backups/stale-operations/`. Backup `~/.masp-backups/before-upgrade-1793865607740` precedes the successful upgrade. OpenCode's plugin path points at the 0.11.2 runtime. The relays already running in open Claude Code and Codex sessions are 0.10.0 builds and report `incompatible` against the 0.11.2 server until each session reconnects its MCP server or restarts; Codex also stays outside the pinned engine (installed `0.166.0-alpha.5.1`), so it is not claimed. `masp-adapter doctor` reports `config_conflict` for the two host files that the hosts rewrite themselves; native acceptance on each host remains a human check. Earlier backups are listed in the release history.

## Real code (T3)

| package | real code lines | unit test files | ratio (lines per test) |
|---|---|---|---|
| packages/shared | 713 | 0 (schemas only, no core functions) | n/a |
| packages/adapter-core | 720 | 6 | 120 (shared by every adapter: tested once) |
| packages/adapter | 1056 | 3 | 352 (installer and relay I/O are exercised by I36, I38 and I39) |
| packages/adapters/opencode | 802 | 6 | 134 |
| packages/adapters/claude-code | 544 | 3 | 181 (the scanner and the entry do real I/O and are exercised through the Claude Code harness) |
| packages/adapters/codex | 297 | 2 | 149 |
| packages/mainspace | 5054 | 23 | 220 |

Yardstick: about one unit test file per 200 lines of real code. Above 1 per 100 fails CI; below 1 per 400 warns.

## Unit tests (T2, T4) — no approval needed

| file | core function |
|---|---|
| packages/mainspace/test/register.test.ts | RegistryService.register |
| packages/mainspace/test/list.test.ts | RegistryService.list |
| packages/mainspace/test/linkWaitingChildren.test.ts | SqliteRepository.linkWaitingChildren |
| packages/mainspace/test/upsertOpenCodeConfig.test.ts | upsertOpenCodeConfig |
| packages/mainspace/test/touch.test.ts | RegistryService.touch (derived presence, title mirroring; the user's words are never recorded, LLD 09 §16) |
| packages/mainspace/test/upsertClaudeSettings.test.ts | upsertClaudeSettings |
| packages/mainspace/test/migrate.test.ts | SqliteRepository.migrate: runs again on a database with a replaced vault secret |
| packages/mainspace/test/unsafeWindowsArg.test.ts | unsafeWindowsArg (with safeBrowserUrl): characters that must never reach a Windows shell, batch file or script |
| packages/mainspace/test/isServeCommandLine.test.ts | isServeCommandLine: the check before the Windows service uninstall kills a process |
| packages/mainspace/test/describe.test.ts | DiscoveryService.describe |
| packages/mainspace/test/active.test.ts | DiscoveryService.active (and directory, whoami) |
| packages/mainspace/test/dispatchCreate.test.ts | DispatchService.create (and list, pending, waitForPending) |
| packages/mainspace/test/markDelivered.test.ts | DispatchService.markDelivered (and acknowledge, inbox) |
| packages/mainspace/test/subspaceOpen.test.ts | SubspaceService.open |
| packages/mainspace/test/subspaceSay.test.ts | SubspaceService.say (and paginated read receipts; content sealed at rest and hidden in the owner's dispatch view) |
| packages/mainspace/test/fieldSet.test.ts | SubspaceService.fieldSet |
| packages/mainspace/test/fileReferences.test.ts | fileReferences (explicit labeled local paths) |
| packages/mainspace/test/approvalCommand.test.ts | ApprovalService.command (participation then free conversation, inactivity, rejoin and legacy review) |
| packages/mainspace/test/approvalDecide.test.ts | ApprovalService.decide (denial, expiry, stale context, replay, redacted preview, once-only secret result and private outcome notification) |
| packages/mainspace/test/identify.test.ts | AuthService.identify (platform/session binding and decision-channel separation) |
| packages/mainspace/test/secretTake.test.ts | SubspaceService.secretTake (put, encryption and metadata isolation; self-space vault reveal, supersede-retirement and keep) |
| packages/mainspace/test/provisionSelf.test.ts | SubspaceService.provisionSelf (and resolveSelf: one self-space per live Agent, lazy for others, invisible to other Agents and the MainSpace owner, no governance) |
| packages/mainspace/test/recordCompaction.test.ts | SubspaceService.recordCompaction (and contextFor's self section and once-only recovery digest; renderRecovery bounds) |
| packages/mainspace/test/sealExistingRooms.test.ts | sealExistingRooms (LLD 09 §15.6: in-place sealing of legacy room content, observer end, ledger-hash verification, idempotent rerun) |
| packages/mainspace/test/membershipEnd.test.ts | SubspaceService.leave (and owner removal, read cutoff, rejoin) |
| packages/mainspace/test/subspaceJoin.test.ts | SubspaceService.invite (and access requests, answers, closure) |
| packages/adapter-core/test/attempt.test.ts | RegistrationQueue.attempt (timer and next-drain retry modes) |
| packages/adapter-core/test/report.test.ts | ActivityReporter.report (titles and compaction signals unthrottled; no prompt text) |
| packages/adapter-core/test/renderContext.test.ts | renderContext (no user words, private-memory line and recovery digest) |
| packages/adapter-core/test/frameDispatch.test.ts | frameDispatch (and frameDispatches) |
| packages/adapter-core/test/frameMessage.test.ts | frameMessage (peer provenance and room reply path) |
| packages/adapter-core/test/pollerOnce.test.ts | DispatchPoller.once (and the loop, claimAndDeliver) |
| packages/adapters/opencode/test/acceptsLive.test.ts | SessionFilter.acceptsLive |
| packages/adapters/opencode/test/build.test.ts | RegistrationBuilder.build |
| packages/adapters/opencode/test/backfillRun.test.ts | Backfill.run (native list and HTTP fallback) |
| packages/adapters/opencode/test/buildSystemPart.test.ts | buildSystemPart (table on primary requests only; nothing reported from user messages) |
| packages/adapters/opencode/test/decideDelivery.test.ts | decideDelivery (and SessionStatusMap, makeDeliverer, makeBatchDeliverer): immediate nonblocking invitation tasks, routing/claim deduplication, location and unload guards |
| packages/adapters/opencode/test/confirmParticipation.test.ts | confirmParticipation (native per-thread prompt before decision; unsupported host and denial; concurrent automatic/explicit acceptance, child isolation, terminal state and unload) |
| packages/adapters/claude-code/test/handle.test.ts | HookDispatcher.handle (incl. dispatch context, the Stop wake, no prompt reporting and the compaction signal) |
| packages/adapters/claude-code/test/stopDecision.test.ts | stopDecision |
| packages/adapters/claude-code/test/summarize.test.ts | transcript.summarize (and titleFrom, transcriptID) |
| packages/adapter/test/planHost.test.ts | planHost (compatibility, exclusions and drift) |
| packages/adapter/test/patchHostConfig.test.ts | patchHostConfig (ownership, deduplication, preservation and idempotency) |
| packages/adapter/test/classifyFailure.test.ts | classifyFailure (session loss, transient/terminal failures and bounded retry delay) |
| packages/shared/test/hostSupport.test.ts | hostSupport: which OpenCode, Claude Code and Codex versions are accepted (tested, or untested from the floor on, no ceiling) and refused |
| packages/adapter/test/planUpgrade.test.ts | planUpgrade: when a running relay moves to a newer installed release |
| packages/adapters/codex/test/callerThread.test.ts | callerThread (reserved metadata, pinned runtime and conflicting/missing identifiers) |
| packages/adapters/codex/test/normalizeThread.test.ts | normalizeThread (store-scoped identity, forks, immediate parents and timestamp units) |

## Integration tests (T5, T6) — each requires owner approval before the file is created

Each integration file has an approved observable scope. `server/` tests start a built MainSpace with isolated state and use HTTP, MCP or the CLI. `adapters/` duties run the same scenario once per supported harness: real OpenCode with a local model stub, the built Claude Code hook with synthetic transcripts and an MCP client, and the pinned native Codex engine. `opencode/`, `claude-code/` and `codex/` hold host-specific operations. Under the platform-uniformity rule (AGENTS.md), every adapter feature is proved by a shared `adapters/` test on all three harnesses. M-rows are real-product checks with a human; a manual helper is not an automated result. A new integration still needs approval before its file exists.

### Registration, discovery and dispatch

| id | file | exercises | why it must exist | proves | status | approved by / date |
|---|---|---|---|---|---|---|
| I1 | test-integration/server/I1-serve-health.test.ts | `masp serve` on a temp dir; `GET /healthz` → 200 `{ok:true, db:"ok"}`; `X-MASP-Version` present | Proves the built CLI boots, finds `schema.sql` in `dist/`, migrates a fresh file, and binds loopback. Nothing else runs the real binary | A8 | approved | owner / 2026-10-28 |
| I2 | test-integration/server/I2-register-live.test.ts | `POST /v1/agents` (live) → 201 with `agent_key`; `GET /v1/agents/{id}` → 200, `presence: online` | The one write path, through the real HTTP stack and real file-backed SQLite (unit tests use `:memory:`) | A1 A6 | approved | owner / 2026-10-28 |
| I3 | test-integration/server/I3-register-replay.test.ts | Same body twice → second response 200, `created:false`, no `agent_key` | Proves the UNIQUE index and the 200 mapping hold on disk, not only in memory | A3 A6 | approved | owner / 2026-10-28 |
| I4 | test-integration/server/I4-register-invalid.test.ts | Body missing `handle` → 400 `{error:"VALIDATION", issues}` | The only test of the route's 400 mapping; the service test never sees an invalid body | — | approved | owner / 2026-10-28 |
| I5 | test-integration/server/I5-register-backfill.test.ts | `POST` with `origin:"backfill"` → row `presence: offline`, `last_seen = host_updated_at`; `GET /v1/events?subject_id=` shows `agent.registered` only | Proves "recorded but not alive" end to end, including that no `agent.online` leaks through the real stack | A7 A9 | approved | owner / 2026-10-28 |
| I6 | test-integration/server/I6-subagent-link.test.ts | Parent then child → child `parent_agent_id` set; child then parent → `GET /v1/agents/{child}` updated and `agent.parent_linked` in events | Verifies parent backfill on a real file with transaction boundaries | A5 A5b | approved | owner / 2026-10-28 |
| I7 | test-integration/server/I7-agents-list.test.ts | Three agents; `GET /v1/agents` default order; `kind`, `origin`, `presence`, `directory`, `parent_agent_id` filters; cursor page 2; `GET /v1/agents/agt_missing` → 404 | Covers every read path of the agents resource through real query-string parsing | A2 | approved | owner / 2026-10-28 |
| I8 | test-integration/server/I8-events-and-page.test.ts | Authenticated ledger filters/order; dashboard HTML controls/script paths; separate registry/principal reads verify the browser's data sources | Covers ledger and static UI contract; real browser interaction is M4/M5 where applicable | A2 A7 | approved | owner / 2026-10-28 |
| I9 | test-integration/adapters/I9-live-session.test.ts | Per harness, install and open a native session; registration appears with live origin and correct host metadata | Verifies the real event/hook-to-authenticated-HTTP path | A1 A2 A10 | approved | owner / 2026-10-28; Claude harness / 2026-10-29 |
| I10 | test-integration/adapters/I10-backfill.test.ts | Seed 5 sessions in one project before installing the plugin; install; 5 rows `origin: backfill`, oldest first, each with `agent.registered` only (no `agent.online`: never seen alive; presence reads `online` because `last_seen` comes from OpenCode's `time.updated` and the window is 10 min) | "All previous sessions visible" rests on `ctx.session.list` behaviour the docs do not state | A9 | approved | owner / 2026-10-28 |
| I11 | test-integration/adapters/I11-retry.test.ts | Per harness, install credentials, stop MainSpace, open a session during the outage, restart the same data directory and observe registration through timer/next-hook retry | Proves a real connection failure preserves durable registration with authenticated recovery | A4 | approved | owner / 2026-10-28; authenticated fixture update / 2026-10-31 |
| I12 | test-integration/adapters/I12-subagent.test.ts | Create a session, then a child session with `parentID`; second row `kind: subagent` linked to the first | Proves the `session.created` event really carries `parentID` for OpenCode subagents and the plugin forwards it | A5 | approved | owner / 2026-10-28 |
| I13 | test-integration/adapters/I13-backfill-projects.test.ts | Seed a parent+child in project A and a session in project B before install; install; activate A only; all three backfilled, child linked, directories correct | Proves `ctx.session.list` without `directory` spans projects and that oldest-first ordering registers a parent before its child | A5b A9 | approved | owner / 2026-10-28 |
| I14 | test-integration/opencode/I14-multi-location-unload.test.ts | Two activated locations; one session in A → exactly one `POST` (counted by a proxy); remove the plugin from config → a new session produces no `POST` | Proves the per-location filter stops duplicate registrations across plugin instances and that unload stops the watcher | — | approved | owner / 2026-10-28 |
| I15 | test-integration/server/I15-principal.test.ts | `GET /v1/principal` → 200 with `principal_id: prn_local`, the OS username as `display_name`, and agent counts that match two registered agents (one subagent, one backfill) | The Owner view of the dashboard is built on this path; it is the only read of the `principal` table and the only aggregate query in Box 1 | — | approved | owner / 2026-10-29 |
| I16 | test-integration/adapters/I16-setup-doctor.test.ts | Per harness, setup under an isolated HOME, preserve foreign config, install under `.masp/<platform>`, check idempotency/MCP entry, start server, rerun setup for credentials, verify doctor and live registration | Proves bundled installation/configuration and authenticated bootstrap rather than only testing JSON edits | — | approved | owner / 2026-10-29; authenticated fixture update / 2026-10-31 |
| I17 | test-integration/server/I17-service-lifecycle.test.ts | On the CI runner's OS: `masp service install --port N` → `/healthz` answers and `service status` is `running`; `service uninstall` → stopped and `not installed`; nothing left in the user's startup location | The service installer is the only code that writes outside `~/.masp` and the OpenCode config, and the only code that differs per OS; it was broken on Windows (elevation) in its first version and only a real run shows that | — | approved | owner / 2026-10-29 |
| I18 | test-integration/adapters/I18-activity-title.test.ts | Register a session, wait past a short active window (`MASP_ACTIVE_WINDOW_MIN` set low), confirm it reads `offline`; send a prompt-free activity (e.g. rename or a synthetic message) in the real OpenCode; the row returns to `online` within 5 s and `GET /v1/events` shows `agent.online {via: "activity"}`; then rename the session through OpenCode's API and confirm the agent's `title` follows within 5 s and it is first in `GET /v1/agents` | Presence is now derived from activity the plugin reports, titles arrive after registration, and the listing ranks by last activity; nothing else proves OpenCode emits the subscribed event names (`session.renamed` included) on a real runtime and that the report reaches `POST /v1/agents/{id}/activity` | — | approved | owner / 2026-10-29 |
| I19 | test-integration/claude-code/I19-transcripts.test.ts | Synthetic `$CLAUDE_CONFIG_DIR/projects` tree with what only Claude Code has: a `custom-title` record beating an `ai-title`, an `.orphaned-*` copy, a `.superseded-*` file, an empty transcript, a subagent file under `<session>/subagents/`; `hook.js --backfill` skips what must be skipped, takes `host_version`, model and timestamps from the records, and a second run is incremental (files with older mtimes are not opened) | The generic backfill duty (I10, I13) proves "all history, oldest first, linked" for every harness; the transcript rules themselves exist on no other platform and rest on record shapes the Claude Code docs only partly state (verified on 2.1.308), so a format change must fail loudly here | A12 | approved | owner / 2026-10-29 |
| M1 | (manual, owner's machine, no file) | Original real-Claude registration/title/subagent scenario | **Historical partial result, 2026-10-29, Claude 2.1.308, MASP 0.3.1+**: live registration and activity were observed; setup backfilled 129 transcripts with 93 linked subagents. Model exchange could not run because login was expired at that time. The title/subagent manual half remains deferred; later M2–M5 results do not retroactively complete this exact scenario | A10 A11 | approved | owner / 2026-10-29 |
| I20 | test-integration/server/I20-mcp-tools.test.ts | Stateful MCP initialization; `tools/list` = 22; authenticated self/describe, full and active directory, handle conflict and ledger actor | Verifies SDK transport, tool schemas and discovery semantics together | A17 A18 A19 A20 | approved | owner / 2026-10-29 |
| I21 | test-integration/server/I21-roster-describe.test.ts | `GET /v1/roster`: etag and 304, `window_min`, `space` filter, `total_agents`, active only; `GET /v1/agents?active_only=1`; `POST /v1/agents/{id}/describe`: 200, 400, 404, 409, no-op writes no event | Box 2. The HTTP faces of `DiscoveryService`, used by the OpenCode in-process tools and the adapters' roster clients | A17 A19 | approved | owner / 2026-10-29 |
| I22 | test-integration/adapters/I22-discovery-context.test.ts | Per harness: install; open A; open B; the context B's model receives holds B's identity line and A in the active table; A is given a prompt → B's next context never contains A's prompt text; A describes a summary → B's next context shows `says:`; A quiet past a short window → gone from B's next context; the block respects its line cap | Box 2 duty D6 on every platform; nothing else proves the injection channels (OpenCode system prompt, Claude Code and Codex `additionalContext`) carry and refresh the active table, and that prompts are never shared (LLD 09 §16) | A15 A16 A16b A21 | approved | owner / 2026-10-29; LLD 09 update / 2026-11-02 |
| I23 | test-integration/adapters/I23-discovery-tools.test.ts | Per harness: from A call `masp_agents` and `masp_describe` through the platform's own tool path (OpenCode in-process tool with the session bound; Claude Code and Codex MCP with the bound caller); the registry reflects each | Box 2 duty D7 through the real session → agent binding | A18 A20 | approved | owner / 2026-10-29 |
| M2 | (manual, owner's machine, no file) | An OpenCode thread and a Claude Code session open at once; each asked "who else is working right now?" names the other; one sets a summary with `masp_describe` and the other sees it on its next prompt | Box 2 with the real products and real models. **Performed 2026-10-29, Claude Code 2.1.312, OpenCode 2.0.28 (desktop), masp 0.4.0+**: a `claude -p` run, given only its SessionStart context, listed the active OpenCode threads by handle; a second run with `mcp__masp__*` allowed called `masp_describe` and `masp_agents`; the OpenCode thread then saw `@claude-e412 says: M2 check: real Claude Code describing itself` in its `[MASP]` block. (The `now:` prompt excerpt it also showed at the time was removed in LLD 09.) | A15 A16 A17 A18 | approved | owner / 2026-10-29 |
| I24 | test-integration/server/I24-dispatch-http.test.ts | `POST /v1/agents/{id}/dispatches` (201, 200 on a repeated idempotency_key, 400, 404); `GET /v1/dispatches` filters and `wait=` (returns on create, empty list at the deadline); `POST …/delivered` once, then 409 and 403 for another agent; `POST …/ack` 200 / 409 / 403, ack of a pending one delivers first; `GET /v1/agents/{id}/dispatches`; ledger actors and text exclusion | LLD 06 §13: verifies the HTTP faces and once-only database claim through real transport | A22 A23 A24 A28 A31 | approved | owner / 2026-10-29 |
| I25 | test-integration/server/I25-dispatch-tools.test.ts | Over `/mcp`: `masp_inbox` returns the caller's dispatches and marks pending ones delivered `via: tool.inbox`; `masp_ack` with a note moves one to acknowledged; another agent's ack is `NOT_YOURS` | Box 6 Part 1. The tool path is the only delivery channel a host without hooks has, and the loop closure the owner relies on | A28 | approved | owner / 2026-10-29 |
| I26 | test-integration/adapters/I26-dispatch-deliver.test.ts | Per harness, duty D8: a dispatch to an idle A reaches A's model through the platform's channel with the framed text (OpenCode: a new user message on the session; Claude Code and Codex: `additionalContext` at the next prompt, and a `Stop` block within the wake budget, no block when `stop_hook_active`); the registry reads `delivered` with the right `via` and `dispatch.delivered` has A as actor; a dispatch to a session this adapter does not own stays pending; with two pollers only one delivers | Box 6 Part 1. The generic delivery duty: the proof that MainSpace → agent works end to end without a model | A25 A26 A27 A29 A30 | approved | owner / 2026-10-29 |
| I27 | test-integration/server/I27-cli-send.test.ts | `masp send @handle "text"` and `masp dispatches --pending` against a running server: handle resolution (active first, then directory), the ambiguity error, `--wait` following a dispatch to delivered | Box 6 Part 1. The owner's command-line face | A32 | approved | owner / 2026-10-29 |
| M3 | (manual, owner's machine, no file) | From the dashboard, send to an idle real OpenCode thread: it starts a turn, works, calls `masp_ack`; send to a real Claude Code session mid-task: it continues at `Stop` with the dispatch; the notes show on the dashboard | Box 6 Part 1 with the real products and real models. **Performed 2026-10-29, Claude Code 2.1.312, OpenCode 2.0.28 (desktop), masp 0.6.0**: a dispatch created mid-turn reached a `claude -p` session at its `Stop` (`via: claude-code.stop`); the model continued and called `masp_ack`. `masp send @opencode-3498 … --wait 90` to an idle OpenCode thread was `delivered via opencode.synthetic`; the thread started a turn and acknowledged. M3 also found that on the Code Mode runtime the in-process tools needed a declared namespace and JSON-Schema inputs (fixed in the same step) | A25 A27 A28 A32 | approved | owner / 2026-10-29 |

### SubSpaces, consent and notifications

| id | file | exercises | why it must exist | proves | status | approved by / date |
|---|---|---|---|---|---|---|
| I28 | test-integration/server/I28-subspace-http.test.ts | Subspace HTTP lifecycle: schema upgrade and idempotent restart; open/idempotency/cap; ordered messages and directed delivery; paginated reads/receipts; public existence and member-only content; six field types; owner invitations and access approvals/denials; leave/removal/history cutoff; offline membership; close; ledger actors | HTTP faces of SubspaceService, including schema migration and validation | A33 A34 A36 A37 A40 A43 A44 A45 A46 A47 A48 A49 A50 A51 A52 A53 A54 | approved | owner / 2026-10-31 |
| I29 | test-integration/server/I29-secret-http.test.ts | Encrypted put, duplicate rejection, take once under concurrent requests, wrong-recipient and owner refusal, wildcard first-come, no plaintext in lists/events/dispatches, key-file permissions and restart persistence | The secret goes to the authorized recipient once | A38 A39 A43 | approved | owner / 2026-10-31 |
| I30 | test-integration/server/I30-subspace-tools.test.ts | Sixteen subspace tools over MCP: open/read/say/list/fields/secrets, invitation accept/decline, access request approve/deny, leave/remove/close, multi-agent round trip | Real MCP transport and service binding | A33 A34 A36 A37 A38 A39 A40 | approved | owner / 2026-10-31 |
| I31 | test-integration/adapters/I31-subspace-deliver.test.ts | Every platform harness: open/say delivery, peer framing, per-session room context and secret names, read receipts, batched messages, invitation acceptance and subsequent delivery | Real adapter D9 paths without a model | A35 A41 | approved | owner / 2026-10-31 |
| M4 | (manual, owner's machine, no file) | Real OpenCode/Claude Code room exchange, field and synthetic secret, model context, no secret value in dashboard | Performed 2026-10-31 on isolated MainSpace port 8789, room `sub_01a19153-41ba-7163-9f06-ee87e5409189`: OpenCode opened it, set `status=ready`, put a synthetic secret and posted; Claude Code read the field, took the secret and replied. The dashboard showed taken-secret metadata and no plaintext. (Its owner-post step tested behavior removed by LLD 09 §15.) | A35 A38 A39 A41 A42 | approved | owner / 2026-10-31 |
| I32 | test-integration/server/I32-shared-file-location.test.ts | POST /v1/subspaces/{id}/files/reveal: same-origin requirement, only paths referenced by visible room messages, unavailable file errors, OS reveal invocation; Shared panel exact label/path and secret-value exclusion | New local file-manager operation requested after I28–I31 approval | shared-file location UI | retired | owner / 2026-10-31; retired 2026-11-02 with the operation (LLD 09 §15), file removed |
| I33 | test-integration/server/I33-user-consent.test.ts | Session authentication, approval prepare/status/preview/trusted decision, no dashboard decision authority, no joins before consent, free messages and fields after consent, separately guarded secrets, initial invitations, wrong session, denial/expiry/stale/replay, legacy content suppression, auth-sensitive raw HTTP and MCP paths | Native consent must be enforced at every server entry point | A55 A56 A57 A58 A59 A61 | approved | owner / 2026-10-31 |
| I34 | test-integration/adapters/I34-user-consent.test.ts | D10 on every harness: forced native ask despite broad grants, caller binding including children, denial without execution, free messages/fields after joining and separate redacted secret prompts. I33 owns disconnected/headless transport assertions | Same participation permission contract on every platform; no MainSpace fallback | A55 A56 A57 A58 A60 | approved | owner / 2026-10-31 |
| M5 | (manual; `test-integration/helpers/manual-consent.ts` prepares fixtures) | Human native refusal/approval outcomes, ordinary conversation afterward, simpler no-checkbox/no-ID confirmation and separate secret handoff | Actual host-native human UI and ownership boundaries. **Passed 2026-10-31** in room `sub_01a191a2-e875-7d1d-bd88-3795a5c3032b` on OpenCode and real Claude Code | A55 A56 A57 A60 | approved | owner / 2026-10-31 |
| I35 | test-integration/adapters/I35-approval-notify.test.ts | On every harness, an approval outcome queues one private system notice for the requesting thread; normal result retrieval consumes that notice, while an uncollected outcome reaches the thread through existing delivery. Denial/replay, recipient isolation and secret-value exclusion | Approval answers must reach the agent without the user relaying them | automatic approval-result delivery | approved | owner / 2026-10-31 |

### Universal adapter (LLD 08)

The owner combined installation and reconciliation into I36; I37 keeps its number without a file.

| id | file | exercises | why it must exist | proves | status | approved by / date |
|---|---|---|---|---|---|---|
| I36 | test-integration/adapters/I36-universal-install.test.ts | Combined installation/reconciliation on OpenCode and Claude harnesses: two-package release/catalog contract, exact-version local-registry bootstrap, native dependency load, cache-independent service/adapter startup, all-host detection, incompatible/config-only states, repeated setup, later host installation, exclusions, foreign config preservation and activation status | One scenario proves the complete durable install and subsequent host reconciliation without separate overlapping setup fixtures | UI-01 UI-02 UI-03 UI-04 UI-05 UI-06 UI-07 UI-11 | approved | owner / 2026-10-31; combine I36 and I37 |
| I37 | (merged into I36; no file) | Original universal-reconciliation scope is included in I36 | Retain the historical ID; do not create a duplicate test or reuse this number | UI-02 UI-05 UI-06 UI-07 UI-11 | merged | owner / 2026-10-31 |
| I38 | test-integration/server/I38-managed-upgrade.test.ts | Staged paired upgrade, lock contention, changed config preimages, server identity/shutdown, complete backup and interrupted-journal recovery with retained records | Installer failures must not replace the wrong process or discard state | UI-05 UI-10 UI-12 | approved | owner / 2026-10-31 |
| I39 | test-integration/claude-code/I39-relay-recovery.test.ts | Stdio relay kept alive across backend downtime/stale sessions; tool availability, upstream reinitialization, native elicitation forwarding/cancellation, session and child identity isolation, no replay of uncertain mutations or consuming reads | HTTP registration retry does not test host MCP tool recovery or proxy consent boundaries | UI-08 UI-09 UI-11 UI-12 | approved | owner / 2026-10-31 |
| M6 | (manual; test-integration/helpers/manual-universal.ts prepares fixtures) | One universal setup command on real supported hosts, initial activation, human participation forms, free conversation, then backend outage beyond initial host retries and automatic recovery without /mcp after relay activation | Real host UI and session recovery cannot be inferred from a proxy harness. **Passed 2026-10-31**: real OpenCode and Claude confirmations, a repeated 45-second outage and a final Claude read/write with no manual reconnect (room `sub_01a1924a-2cfa-79cc-b6df-cad3c958ab62`) | UI-02 UI-04 UI-06 UI-08 UI-09 UI-11 | approved | owner / 2026-10-31 |

### Codex (LLD 08 §14)

The owner approved I40/I41, the shared-harness enrollment below and M7 on 2026-10-31. Supported scope: Windows Codex desktop with engine `0.165.0-alpha.1.2`; Codex CLI/IDE UI is not claimed.

| id | file | exercises | why it must exist | proves | status | approved by / date |
|---|---|---|---|---|---|---|
| I40 | test-integration/codex/I40-onboarding.test.ts | Codex TOML/hook ownership, definition-hash trust diagnostics, activation, per-store metadata pagination and seconds-to-ms mapping, distinct root/fork/nested-child identities and immediate parents, concurrent same-store enrollment, aliases/relocation/clones and multi-client identity | Codex discovery, config and thread/session-tree semantics differ from the existing hosts | CX-01 CX-02 CX-03 CX-07 CX-09 | approved | owner / 2026-10-31 |
| I41 | test-integration/codex/I41-invocation-consent.test.ts | Real Codex reserved-metadata relay binding, missing/conflicting/spoofed metadata and unknown-thread rejection, discarded caller auth arguments, direct MainSpace auth rejection, deferred/concurrent call isolation, hook-failure and host-deny behavior, native MCP form forwarding/cancellation and no-human/automatic-response rejection | Concrete-thread metadata must be host-generated on the enrolled channel; hook success and automatic review cannot replace caller authentication or human consent | CX-04 CX-05 CX-08 CX-09 | approved | owner / 2026-10-31 |
| M7 | (manual, no file) | Real three-host SubSpace with every claimed Codex CLI/desktop/IDE surface; native consent/refusal, free conversation/fields, separately approved synthetic secret, private outcomes and backend/host recovery | Mock MCP and one passing host surface cannot establish native per-thread behavior across three products. **Passed 2026-10-31 on the Windows desktop app** with OpenCode and Claude Code in room `sub_01a192b5-a86c-7c03-a34d-8ca534f66a69`, including a controlled 15-second outage and a separate Codex Agent's two native denials; CLI/IDE UI not inferred | CX-05 CX-06 CX-08 CX-09 CX-10 | approved | owner / 2026-10-31 |

| Existing scenario group | Codex enrollment | Approval |
|---|---|---|
| Registration, backfill, retry, children and activity | I9–I13 and I18, add Codex harness | approved owner / 2026-10-31 |
| Discovery/context/tools and dispatch/room delivery | I22/I23/I26/I31, add Codex harness | approved owner / 2026-10-31 |
| Native consent and private approval outcomes | I34/I35, add Codex harness | approved owner / 2026-10-31 |

### Linux/macOS parity (LLD 08 §15)

Approved 2026-10-31, prioritizing macOS ARM64 and GitHub-hosted runners. The automated lanes passed (see the release history). The owner selected automated checks only for this phase: I42 needs a disposable guest and an external controller, M8 needs interactive native access; both are deferred and I42 has no file.

| id | file | exercises | why it must exist | proves | status | approved by / date |
|---|---|---|---|---|---|---|
| I42 | test-integration/server/I42-user-session-persistence.test.ts | Dedicated Linux/macOS guest logout/login or reboot, followed by MainSpace and reconciliation-service recovery with retained identities, keys, settings and no duplicated workers | Existing single-session install/upgrade tests cannot prove persistence across a real user-session or OS boundary | POSIX login-service persistence and recovery | approved | owner / 2026-10-31 |
| M8 | (manual, no file) | Native Linux/macOS OpenCode, Claude and supported Codex desktop surfaces: trust, allow/deny, independent thread consent, ordinary messages/fields, separate synthetic secrets, private outcomes and recovery | Protocol mocks, containers and headless runner success do not prove native UI consent | Linux/macOS human-visible adapter parity | approved | owner / 2026-10-31 |

| Existing scenario group | Scope extension | Approval |
|---|---|---|
| Service lifecycle | I17 strict successful systemd-user/launchd paths in dedicated guest users; retain no-manager diagnostics as negative coverage only | approved owner / 2026-10-31 |
| Paired setup, reconciliation and upgrade | I36 and I38 real-manager Linux/macOS variants, cache-independent launch, paths/permissions, backup preservation and fault/resume | approved owner / 2026-10-31 |
| Shared adapter contract | I9–I13, I18, I22/I23/I26/I31/I34/I35 on target OS/architecture/host tuples not already evidenced | approved owner / 2026-10-31 |
| Relay and Codex-native contract | I39/I40/I41 Linux/macOS enrollment after native binary discovery, POSIX command and schema fixes | approved owner / 2026-10-31 |

Parity jobs fail on missing binaries or service managers and on unexpected skipped cases. I17/I36/I38 use real managers only on disposable runner users (`MASP_NATIVE_SERVICES=1`).

### Immediate OpenCode invitation prompt

| id | file | exercises | why it must exist | proves | status | approved by / date |
|---|---|---|---|---|---|---|
| I43 | test-integration/opencode/I43-invitation-prompt.test.ts | Invitation receipt raises a real native permission without a recipient prompt/tool call; idle/busy and child recipient routing; unrelated delivery while waiting; explicit-accept race, rejection and closed/stale invitation handling. Adjust I31/I34 fixtures to answer the automatic prompt where necessary | Earlier fixtures hid a model-dependent delay between invitation and prompt | Immediate recipient-bound ask, no join before human decision, no duplicate prompt or poller stall | approved | owner / 2026-11-02 |
| M9 | (manual, no file) | Human observes and answers a fresh automatic invitation prompt on the installed OpenCode UI after a backup-backed local build update | Synthetic permission replies cannot prove the actual popup. **Passed 2026-11-02** on OpenCode 2.2.5: the acceptance request began 39 ms after invitation creation; the human allowed it in the web UI and membership followed | Human-visible immediate accept/refuse flow | approved | owner / 2026-11-02 |

### Self-spaces, room confidentiality and platform uniformity (LLD 09)

On the owner's instruction ("remove the old behaviour completely"), I8, I21, I22, I28, I29 and I33 were updated to LLD 09 behavior on 2026-11-02 and I32 was retired with its route. I44 also covers A70 (owner exclusion).

Security audit Issue #1 (2026-11-03): native MCP elicitation answers count as decisions only on a transport that presents the Agent's platform adapter credential (the host relay), and call tokens live two minutes. I33's headless test now proves that a client holding a valid call token but no adapter credential cannot approve its own pending proposal. I30, I33 and I44 open their `/mcp` clients through `mcpTransport` (adapter credential); the relay-based harnesses, I39 and I41 are unchanged and pass. `identify.test.ts` covers `mcpTransport`, `mcpDecisionSource` and token expiry. Verified: 122 unit cases, the server suite, I34/I35/I45/I46 on OpenCode, Claude Code and pinned Codex, I39, I41 and I38 (alone). A direct `type: "http"` Claude Code entry can no longer carry native confirmations.

Security audit Issue #2 (2026-11-03): signed tokens are channel-bound (cookie versus bearer), proved by `identify.test.ts` (the owner cookie as a bearer and an Agent token as a cookie are both rejected; each still works in its own channel). `masp upgrade` backups no longer write an operator-supplied `MASP_SECRET_KEY` to `external-secret.key`; the manifest only records that one is in use (no test or restore path read that file). Verified: 122 unit cases, the server suite (31 cases), I34/I39/I41 on the relay hosts, and I38 alone.

Security audit Issue #3 (2026-11-03): every route refuses a non-loopback `Host` (unless `MASP_ALLOW_REMOTE=1`), `Sec-Fetch-Site: cross-site|same-site` and a foreign `Origin`; `masp_agents` validates a claimed identity; a trusted relay evicts the longest-idle untrusted `/mcp` session at the 100-session cap. Added to existing approved tests: I1 (browser guard, via `node:http` because `fetch` cannot set those headers), I20 (`masp_agents` identity, new case I20c for eviction). Verified: 122 unit cases, the server suite (33 cases), every host suite on OpenCode, Claude Code and pinned Codex (59/60 in the full parallel run; I36 failed under load and passes alone, I38 passes alone).

Security audit Issues #4 and #10 (2026-11-03): the `masp_owner` cookie is `Path=/v1` and `Secure` over HTTPS; owner actions and the browser guard compare `Origin` with the origin the browser addressed (Host plus scheme, `X-Forwarded-Proto` trusted only with `MASP_ALLOW_REMOTE=1`). `identify.test.ts` covers the origin rules; I33 asserts the cookie attributes and adds a case with a declared TLS proxy. Verified: 122 unit cases, the server suite (34 cases), I34/I46/I39/I41.

Security audit Issue #5 (2026-11-03): peer text cannot forge MASP framing. `frameMessage` and `renderContext` (shared by every host) clean single-line fields and defang `[MASP` / `[End of` openers in peer messages, fields, invitation prose, purposes, titles, summaries and space names (`adapter-core/src/safe.ts`); the server keeps an Agent title to one line on register and touch. Owner dispatches stay verbatim. `frameMessage.test.ts`, `renderContext.test.ts` and `touch.test.ts` cover it (125 unit cases). Verified: the server suite (34 cases) and every host suite on OpenCode, Claude Code and pinned Codex except I36 (59/59; I36 is installer-only and was not re-run).

Security audit Issue #6 (2026-11-03): an approval is bound to the current @handle of every agent it names (the actor, the room's members and any agent in `members`, `to`, `agent`, `member`, `for`) and to a vault secret's `retired_at`, so a rename or a replaced secret while the user decides makes `decide` return `stale`. `ApprovalService` resolves @handles with the configured active window (`MASP_ACTIVE_WINDOW_MIN`) instead of a fixed ten minutes. `approvalDecide.test.ts` gains a case that fails without the change (126 unit cases). Verified: the server suite (34 cases) and every host suite except I36 (59/59).

Security audit Issue #7 (2026-11-03): `masp --port` and `--server` are validated (exit 2); on Windows the generated startup script and the `.cmd`/`.bat` and browser launches refuse quotes, `%`, `&`, `|`, `<`, `>`, `^` and line breaks; `uninstallService` kills a process from `masp.pid` only after its command line is verified as a MainSpace `dist/cli.js serve` (otherwise it removes the stale pid file and leaves the process alone). Two new unit files cover the pure checks; the Windows-only paths are exercised by I17 on a Windows host.

Security audit Issue #8 (2026-11-04): the owner credential can no longer describe, report activity for or read whoami as an existing Agent (403; an unknown id still gets its 404), so the ledger actor is always the Agent, and `GET /v1/dispatches/{id}` authorizes against the dispatch's real recipient (`DispatchService.agentOf`), so another Agent gets 403 whether or not the recipient has consented. Added to I21 (owner forgery) and I33 (consent oracle); both fail without the change. Verified: 128 unit cases, the server suite (34 cases) and every host suite except I36 (59/59).

Security audit Issue #9 (2026-11-04): work is bounded by what is returned. Request bodies over 256 KB are refused with 413 before parsing (`MAX_BODY_BYTES`); `DispatchService.pending` decides readability from metadata and decrypts only the rows it returns (`listDispatches` `accept`/`take`); a roster poll counts self-space notes in SQL and decrypts only the newest few, and only when a recovery digest is due (`countMessages(kind)`, `latestMessages`). New cases: I1 (413), `dispatchCreate.test.ts` (60 pending rows, 5 returned, 5 decrypted) and `recordCompaction.test.ts` (12 notes counted, 5 carried). Verified: 130 unit cases, the server suite (35 cases) and every host suite except I36 (59/59).

Security audit Issue #11 (2026-11-04): a client-supplied time is clamped to the server clock. `RegistryService.register` caps `host_created_at` and `host_updated_at` and `touch` caps `at`, so a far-future claim can no longer pin an Agent online (last_seen only moves forward) or hold its @handle forever; past times are kept. `touch.test.ts` gains the far-future case and its forward-only case now advances the clock. Verified: 131 unit cases, the server suite (35 cases) and every host suite except I36 (59/59).

Security audit Issue #12 remainder and the #9 follow-up (2026-11-04): `SubspaceService.read` scans only a room's newest 200 messages for shared files (`latestMessages`), and `fileReferences` no longer indexes prose: a label with a slash, a path with `; < > " | ? *` or `://`, or a spaced path without a file extension is not a share. Reading the roster only offers the recovery digest; `POST /v1/agents/{id}/recovery` (the receipt, sent by `RosterClient` on every host after it hands the digest out) marks it delivered with its ledger event, so a response that never arrived is offered again instead of lost. `GET /v1/roster` no longer changes state. New and changed cases: `fileReferences.test.ts`, `subspaceSay.test.ts`, `recordCompaction.test.ts`, `renderContext.test.ts` (receipt sent, failed receipt retried); I45 proves the receipt end to end on OpenCode, Claude Code and pinned Codex. Verified: 134 unit cases, the server suite (35 cases) and every host suite except I36 (59/59).

I20 fixture race, 2026-11-04: native parity failed on macOS Intel in I20b ("expected false to be true" on the HANDLE_TAKEN check). The server runs with a three-second active window and nothing refreshed the agents between setup and the test, so a slow runner let the holder of the handle go quiet and the handle was correctly free. I20a and I20b now report both agents active first; product code and assertions are unchanged.

subspaceOpen unit flake, 2026-11-04: native parity failed on macOS arm64 because the owner and the first invitee are added in the same millisecond and `listMembers` breaks that tie by random UUIDv7 id, so the test's expected `[owner, member]` order held only half the time. The test now compares the members as a set; product code is unchanged.

| id | file | exercises | why it must exist | proves | status | approved by / date |
|---|---|---|---|---|---|---|
| I44 | test-integration/server/I44-self-space.test.ts | v5→v6 migration on a copied real database; live and lazy provisioning; `self` alias over HTTP/MCP; privacy refusals and `NOT_FOUND`; vault put/reveal/retire; room take with `keep`; value exclusion from events | New room kind, schema, alias resolution and re-revealable secrets change server authorization paths | A62 A63 A64 A65 A66 A67 A69 A70 | approved | owner / 2026-11-03 |
| I45 | test-integration/adapters/I45-compaction-recovery.test.ts | Claude Code, OpenCode and Codex harnesses: compaction signal, marker, once-only digest, ETag refresh and framing | Each host signals compaction differently; unit rendering cannot prove delivery | A68 | approved | owner / 2026-11-03 |
| I46 | test-integration/adapters/I46-invitation-uniform.test.ts | All three harnesses: an invitation reaches the invited session at the first moment its host can act, with the identical frame; that session's native confirmation appears without the user asking; no membership before the answer; membership and free conversation after approval. OpenCode raises the confirmation itself; Claude Code and Codex deliver the frame at the next turn and the agent's accept opens the form | The platform-uniformity rule: I43 proved the immediate prompt on OpenCode only | Uniform invitation-to-confirmation behavior on every supported host | approved | owner / 2026-11-03 ("complete integration for OpenCode, Claude and Codex") |
| I47 | test-integration/adapters/I47-relay-self-upgrade.test.ts | Starts a relay from one installed release over a real stdio MCP connection against a real server of another release (the relay answers `INCOMPATIBLE_RELEASE`), then points the installation state at the matching release; the same open connection recovers without a reconnect, a call in flight at the time is not interrupted or replayed, and the Codex relay (`MASP_RELAY_PLATFORM=codex`) moves the same way. Runs on the Claude Code and Codex relay paths | A host keeps its relay process for the whole session, so a release upgrade stranded every open session until the user reconnected by hand. The unit test proves the decision; only a real relay, host connection and server prove the switch keeps the connection and never replays a call | A relay follows the installation to a newer release over the host's existing connection; no business call is replayed | approved | owner / 2026-11-05 |
| M10 | (manual, no file) | Real Claude Code and OpenCode threads store fields and a synthetic vault secret, compact for real, recover from the digest and reveal through a human native confirmation | Real compaction and native reveal UI cannot be simulated | Human-visible recovery and reveal | approved; **passed (owner-reported, 2026-11-03)** | owner / 2026-11-03 |

I45 found a real defect: OpenCode's cached roster view could inject the recovery digest twice; the shared `RosterClient` now hands it out once. M10 is the owner's report; the agent did not observe the human session.

### Shared harness duties

The original registration duties share one scenario across harnesses; later duty rows above list their own harness scope. There is no duplicate test file per platform.

| duty test | id | harnesses | approval |
|---|---|---|---|
| live-session | 9 | opencode, claude-code, codex | approved, owner / 2026-10-29; Codex / 2026-10-31 |
| subagent | 12 | opencode, claude-code, codex | approved, owner / 2026-10-29; Codex / 2026-10-31 |
| backfill | 10 | opencode, claude-code, codex | approved, owner / 2026-10-29; Codex / 2026-10-31 |
| backfill-projects | 13 | opencode, claude-code, codex | approved, owner / 2026-10-29; Codex / 2026-10-31 |
| activity-title | 18 | opencode, claude-code, codex | approved, owner / 2026-10-29; Codex / 2026-10-31 |
| retry | 11 | opencode (timer), claude-code and codex (drain at next event) | approved, owner / 2026-10-29; Codex / 2026-10-31 |
| setup-doctor | 16 | opencode, claude-code (foreign settings preserved, seven hooks, MCP entry, credentials, idempotent) | approved, owner / 2026-10-29; auth/consent update / 2026-10-31 |
| multi-location-unload | 14 | opencode only (`test-integration/opencode/`) | — |

## Coverage matrix (T5): every unique API path and operation

| path or operation | covered by | status |
|---|---|---|
| `GET /healthz` | I1 | passing |
| `POST /v1/agents` live → 201; `GET /v1/agents/{agent_id}` 200 | I2 | passing |
| `POST /v1/agents` replay → 200 | I3 | passing |
| `POST /v1/agents` invalid → 400 | I4 | passing |
| `POST /v1/agents` backfill origin → offline | I5 | passing |
| server: subagent with parent present → linked; subagent before parent → `agent.parent_linked` | I6 | passing |
| `GET /v1/agents` order by `last_seen DESC`, filters (incl. `platform`), cursor; `GET /v1/agents/{agent_id}` 404 | I7 | passing |
| `GET /v1/events` default, `since`, `type`, `subject_id` | I8 | passing |
| `GET /` dashboard: platform facet, active table with summaries, Send box, Dispatches view (room content redacted), SubSpaces metadata view | I8 | passing (page checks) |
| `GET /v1/principal` (incl. `by_platform`) | I15, I8 | passing |
| cli: `masp setup` / adapter installation and host configuration; `masp doctor` exit codes | I16, I36 | passing |
| cli: `masp service install / status / uninstall` | I17 | passing |
| `POST /v1/agents/{agent_id}/activity` (`at`, `title`, `compacted`) and derived presence | I18, I45 | passing |
| `POST /v1/agents/{agent_id}/recovery`: the receipt that a recovery digest reached the model (Agent only; the owner credential gets 403) | I45 (every host) | passing |
| adapter duties D1–D5 (live, subagent, backfill, activity/title, retry) on every harness | I9, I10, I11, I12, I13, I18 | passing |
| plugin: live event for another location ignored; unload stops the watcher | I14 | passing |
| claude-code only: transcript rules, incremental backfill | I19 | passing |
| claude-code: original M1 scenario | M1 (manual) | historical partial result; its title/subagent half is deferred |
| `/mcp` initialize, `tools/list` (22), `masp_whoami`, `masp_agents`, `masp_describe` | I20 | passing |
| `GET /v1/roster`, `GET /v1/agents?active_only`, `POST /v1/agents/{id}/describe` | I21 | passing |
| adapter duty D6: roster in context, no prompt text shared | I22 | passing |
| adapter duty D7: tools bound to the calling session | I23 | passing |
| Discovery with the real products | M2 (manual) | performed 2026-10-29 |
| `POST /v1/agents/{id}/dispatches`, `GET /v1/dispatches` (+ `wait`), `POST /v1/dispatches/{id}/delivered`, `POST /v1/dispatches/{id}/ack`, `GET /v1/agents/{id}/dispatches` | I24 | passing |
| `masp_inbox`, `masp_ack` over `/mcp` | I25 | passing |
| adapter duty D8: deliver | I26 | passing |
| cli: `masp send`, `masp dispatches` | I27 | passing |
| Dispatch with the real products | M3 (manual) | performed 2026-10-29 |
| `POST /v1/subspaces`, `GET /v1/subspaces`, `GET /v1/subspaces/{id}`, `…/messages`, `…/fields/{name}`, `…/invitations`, `…/invitations/answer`, `…/requests`, `…/requests/answer`, `…/leave`, `…/remove`, `…/close`, `GET /v1/roster?agent_id=` | I28, I31 | passing |
| `…/secrets`, `…/secrets/{name}/take` | I29 | passing |
| the sixteen subspace tools over `/mcp` | I30 | passing |
| adapter duty D9: converse | I31 | passing |
| SubSpaces with the real products | M4 (manual) | performed 2026-10-31 |
| shared local-file references (labeled paths in room reads) | `fileReferences` unit test | passing; the reveal route and I32 were retired 2026-11-02 |
| `POST /v1/auth/human`: owner sign-in, no agent-approval authority | I33 | passing |
| `POST /v1/auth/session`: trusted adapter issues a session-bound credential | I33 | passing |
| `GET /v1/approvals/{id}`: bound-agent status and once-only secret result; reserved `pending` selects the caller's latest unexpired proposal | I33 | passing |
| `GET /v1/approvals/{id}/preview`: trusted adapter's redacted native-prompt preview | I33 | passing |
| `POST /v1/approvals/{id}/decision`: native adapter decisions and atomic participation/secret/governance execution | I33 | passing |
| participation guard: consent before joining, free conversation afterward, legacy review | I33 | passing |
| stateful MCP elicitation tied to the calling tool request, cancellation and reconnect | I33 | passing |
| adapter duty D10: native user permission | I34 | passing |
| real user permission and ownership flows | M5 | passed |
| durable approval-result notification, private delivery and direct-result consumption | I35 | passing |
| paired-package bootstrap, cache-independent runtime, host reconciliation and activation diagnostics | I36 (includes former I37) | passing on Windows and all four native POSIX runner tuples |
| managed paired upgrade and installer-journal recovery; `masp verify-state` | I38, I36 | passing on Windows and all four native POSIX runner tuples |
| Claude stdio relay and backend reconnection | I39, M6 | protocol passing on Windows and native POSIX tuples; real-Claude M6 is Windows evidence |
| Codex hook/config enrollment and per-store thread discovery | I40 | passing |
| Codex reserved-metadata caller binding, authenticated upstream translation and native consent | I41 | passing; M8 human UX deferred |
| Codex shared duties and three-host native collaboration | shared harness enrollment, M7 | passing; M7 passed on Windows desktop |
| OpenCode immediate invitation prompt | I43, M9 | passing; M9 passed |
| self-spaces: schema v6, live/lazy provisioning, `self` alias over HTTP/MCP, privacy, vault reveal/retire/keep | I44 | passing |
| compaction recovery digest on every host | I45, M10 | passing; M10 passed |
| uniform invitation-to-confirmation on every host | I46 | passing |
| member-only room content and owner metadata-only view | I28, I33, I44, I8 | passing |
| cli: `masp protect-rooms` (one-time room sealing) | `sealExistingRooms` unit test | integration deferred; exercised by isolated manual checks on 2026-11-02 and the 2026-11-03 local migration |
| Linux/macOS strict automated platform enrollment | scope extensions above | passing on all four native runner tuples |
| Linux/macOS persistence across a real user-session or VM restart | I42 | deferred; disposable guest and external controller needed |
| Linux/macOS native human UX | M8 | deferred by the owner |

No roadmap capability (idle Claude Code/Codex wake-up, multi-user keys/OAuth, artifacts, more hosts, A2A, alternative storage) is implied by these passes.

## Release history

Each entry names the release, its gates and where the evidence is retained. Counts are those of that release, not current totals.

| release | evidence |
|---|---|
| 0.3.x–0.6.0 (2026-10-28/29) | Box 1 registration, Box 2 discovery and Box 6 Part 1 dispatch: I1–I27 approved and passing; M1 (partial), M2 and M3 on the real products |
| 0.7.0 (2026-10-31, local only) | SubSpaces: I28–I32 and M4 passed with 81 unit and 57 integration cases; installed on the local 8787 service with a pre-upgrade backup; not published |
| 0.8.0 (2026-10-31) | Native consent, authentication and outcome notices (schema v5): I33–I35 and M5 passed, 88 unit and 64 integration cases. Tag at `e86309a`, [CI 41201262861](https://github.com/kfhfardin/masp/actions/runs/41201262861), [release 41201635196](https://github.com/kfhfardin/masp/actions/runs/41201635196) published three packages, GHCR and the Release page. Deployed with backup `~/.masp-backups/before-0.8.0-2026-10-31T12-51-20.088Z`; all prior records retained |
| 0.9.0 (2026-10-31) | Universal adapter and Claude relay: I36/I38/I39 and M6 passed, 97 unit and 67 integration cases. Universal adapter release acceptance: passed. Tag at `9a14109`, [CI 41211190961](https://github.com/kfhfardin/masp/actions/runs/41211190961), [release 41211618500](https://github.com/kfhfardin/masp/actions/runs/41211618500) (Release page completed locally from the unchanged workflow tarballs after a billing block). Deployed with backup `~/.masp-backups/before-upgrade-1793458952052`; all 225 original Agents and 525 events retained; artifacts in `~/.masp-backups/releases/0.9.0` |
| 0.10.0 (2026-10-31) | Codex Windows desktop support: I40/I41, the shared Codex enrollment and M7 passed, 107 unit and 85 integration cases across completed runs. Codex release acceptance: passed. Tag at `993c8ba`, [CI 41221341081](https://github.com/kfhfardin/masp/actions/runs/41221341081), [release 41221697912](https://github.com/kfhfardin/masp/actions/runs/41221697912). Deployed with backup `~/.masp-backups/before-upgrade-1793466331792`; all 226 Agents and 527 events retained; 27 Codex histories backfilled, 619 parentless guardian records deferred; artifacts and M7 evidence in `~/.masp-backups/releases/0.10.0` |
| Parity (2026-10-31, branch) | [Run 41261204287](https://github.com/kfhfardin/masp/actions/runs/41261204287) at `ae18847`: macOS ARM64/Intel and Linux x64/ARM64 each passed 108 unit and 85 integration cases with real launchd/systemd and zero skips; merged to `main`, no release |
| Local, 2026-11-02 | OpenCode immediate invitation prompt: I43 and M9 passed, 112 unit cases; adapter-only local install with backup `~/.masp-backups/before-invitation-fix-1793618200549` |
| Local, 2026-11-03 | LLD 09 installed from `main` with backup `~/.masp-backups/before-lld09-1793677322399` and `masp protect-rooms` (see Local deployment) |
| 0.11.0 (2026-11-03) | LLD 09 self-spaces, member-only sealed rooms, prompt privacy and uniform invitations: I44–I46 and M10 passed, 122 unit cases. Tag at `d797a19`, CI 41592036637, release 41592676850 (see above). Standalone adapter packages retired |
| 0.11.1 (2026-11-05) | Security release for the twelve audit findings plus the I20 and subspaceOpen test fixes, 134 unit cases. Tag at `63acfff`, [CI 41847291412](https://github.com/kfhfardin/masp/actions/runs/41847291412) and [parity 41847291889](https://github.com/kfhfardin/masp/actions/runs/41847291889) passed, [release 41963098623](https://github.com/kfhfardin/masp/actions/runs/41963098623) published both packages, the image and the Release. Superseded by 0.11.2: the schema v4 migration step stopped a server from restarting on a database with a replaced vault secret. |
| 0.11.2 (2026-11-05) | Fixes that restart failure (`migrate.test.ts`), 135 unit cases. Tag at `4eacad2`, [release 41983707441](https://github.com/kfhfardin/masp/actions/runs/41983707441) published both packages (`@kfhfardin/masp@0.11.2`, `@kfhfardin/masp-adapter@0.11.2`), `ghcr.io/kfhfardin/masp:0.11.2`, `:0.11` and `:latest`, and the Release with both tarballs. Installed on the owner's service the same day (see Local deployment). |
| 0.11.3 (2026-11-05) | Relay self-upgrade over the host's open connection (I47) and one floor-based version policy for every host, so Codex 0.165.0 or newer is accepted (verified 0.165.0-alpha.1.2, 0.166.0-alpha.5.1 and the latest stable 0.166.0), 139 unit cases. Tag at `e317875`, ci and native parity passed on all four platforms with Codex 0.166.0, release workflow 42015258157 published both packages, `ghcr.io/kfhfardin/masp:0.11.3`, `:0.11` and `:latest`, and the Release with both tarballs. Installed on the owner's service the same day. |
| 0.11.4 (2026-11-05) | LLD 10: MASP rules in every context, a clear "not answered" result, and the Claude Code hook's allow decision for MASP's own calls; 140 unit cases. Tag at `21607ba`, ci and native parity passed on all four platforms, release workflow 42039854236 published both packages, `ghcr.io/kfhfardin/masp:0.11.4`, `:0.11` and `:latest`, and the Release. Installed on the owner's service the same day; open relays followed it without a reconnect. |

**I34 fixture race, 2026-11-03.** Native parity 41597594000 failed on Ubuntu x64 only (the three other platforms passed): in I34 [opencode], `child`'s explicit accept returned `stale` before any answer, because `b` joining first made `child`'s automatic invitation proposal stale. Product behavior is correct, since stale never authorizes. The fixture now handles an early `stale` as it already handled a late one: it clears the outdated prompt and requires a fresh, human-answered confirmation. Scope and assertions are otherwise unchanged. Passed 3 of 3 local runs on OpenCode and Claude Code.
