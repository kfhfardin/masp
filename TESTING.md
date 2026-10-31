# MASP test registry

**Universal adapter release acceptance: passed** for the approved local Windows release scope, 2026-10-31. The migrated suite passed 67 integration cases; M6 completed with real OpenCode and Claude native confirmations, free post-join messages/fields, a repeated 45-second outage and a final Claude read/write without manual MCP reconnection or new participation approval. The owner supplied the real Claude transcript confirming the outcome. The final marker `M6_CC_AFTER_RESTART` is seq 8 in `sub_01a1924a-2cfa-79cc-b6df-cad3c958ab62`, from the original Claude Agent. The original relay PID 58484 was retained through recovery. Earlier interrupted/expired-fixture attempts remain recorded below and are not counted as passes. New installations now default to the verified relay; explicit/direct-HTTP installations keep their chosen transport. Native POSIX service-manager coverage remains qualified separately.

Final 0.9.0 candidate rerun after enabling the default relay: `npm run check` passed (97 unit cases, typecheck, registry and ratio), followed by `npm run test:integration -- --maxWorkers=3` with all 67 cases in 38 files passing. The full integration run took 299 seconds, including real watcher/bootstrap and Windows upgrade checks. Release guard, local documentation links and whitespace checks also passed. CI/tag/publication/deployment are subsequent distinct checkpoints.

M6 incidental identity review: `@claude-6ddc` has native child ID `a10142ece2881d907`, linked to the correct test parent session `fa4dc131-cc17-4e82-b09e-1d3881143a62`; a similar untitled child appeared after the first turn. Claude's official SubagentStop reference states that internal helpers (for example prompt suggestions or side questions) also emit that event, with an empty agent type in ordinary sessions. No matching saved child transcript was found, so the exact internal task is not asserted. This is consistent with host-internal activity, not evidence that the model explicitly spawned a task or that identity crossed sessions. No domain record was removed.

0.9.0 release preparation authorized, 2026-10-31: the owner selected 0.9.0 and approved M6 plus migration of the existing integration fixtures to the universal installer. Complete full-suite and real-human acceptance before sequential commit/CI, tag/publication and backup-backed deployment. These approvals do not constitute completed acceptance or publication.

Legacy fixture migration: adapter-domain rigs use prepared paired artifacts and the universal host-config functions; I36 continues to own registry/bootstrap verification. I16 invokes the real universal CLI against a running fixture server (the new installer's credential prerequisite), then verifies down/up diagnostics and native activation. Claude tool scenarios now traverse the installed stdio relay and built identity hook. I19 and the retained M5 helper use the universal package's hook artifact. This migration was owner-approved for 0.9.0.

0.9.0 full local integration run: `npm run test:integration -- --maxWorkers=3` passed **67 cases in 38 files** on Windows, including both host harnesses, migrated setup/backfill fixtures, relay-backed Claude tool/consent calls, I36/I38/I39 and the server suite. A subsequent I36 rerun passed with the additional assertion that the enabled Windows reconciliation worker automatically detects a newly installed Claude host (126 seconds). M6 completion is recorded above; no release tag or deployment has occurred yet.

### Earlier implementation/manual checkpoints (superseded by completed acceptance above)

M6 checkpoint: isolated candidate server `http://127.0.0.1:56888`, OpenCode UI at `http://127.0.0.1:63601`, test home `masp-universal-4nAooe` in the approved temporary directory. The owner confirmed completing both native consents. The driver observed OpenCode room creation/message/field and Claude's joined-room ready message. Room: `sub_01a1924a-2cfa-79cc-b6df-cad3c958ab62`. The authorized 45-second backend outage/recovery check is in progress; do not yet mark full M6 acceptance passed. The live 8787 service is not this test server.

M6 first outage attempt: MainSpace recovered and the existing Claude relay reported ready, but the isolated OpenCode process was no longer reachable for its post-outage RPC. This attempt is not a pass. `manual-universal-recover.ts` resumes the retained native sessions, adds host exit/stderr evidence and repeats the same approved outage scenario. The OpenCode harness stop helper now also handles an already-exited process instead of waiting indefinitely for a past exit event.

M6 continuation: the repeated 45-second outage completed; retained OpenCode membership successfully posted `M6_OC_AFTER_RESTART`, and the original Claude relay PID 58484 reconnected automatically. The final Claude reply remains pending. During the subsequent authorization wait the test driver expired; the isolated server was restored from the same runtime/data without restarting that Claude relay. Separately, the owner completed GitHub's package-read authorization, private npm metadata returned HTTP 200, and the scoped npm credential was saved locally without printing its value. This resolves the package-download prerequisite, not the remaining M6 acceptance gate.

Universal adapter implementation (LLD 08), 2026-10-31: the owner authorized implementation, then reviewed the test plan and requested combining I36/I37. **Combined I36, I38 and I39 are approved; I37 is merged into I36 and its ID is retained without a file. M6 remains pending.** The checkout adds two-package distribution, durable staging/journaling, host reconciliation and an opt-in Claude relay. The existing 0.8.0 release/live installation is unchanged. Legacy I16/I17 host setup fixtures still need an approved migration to the universal entry point before the new release can pass full integration gates. Universal adapter release acceptance: pending.

Approved integration implementation is in progress: I36 uses an isolated loopback registry repacking the checkout's first-party artifacts and already-installed target-platform dependencies (including the compiled SQLite addon); npm lifecycle scripts are disabled in this fixture to avoid external downloads. Its OpenCode activation uses the real pinned host and local model endpoint; Claude activation invokes the actual configured hook. I38 exercises native service replacement on the Windows runner; other OS service-manager variants are explicitly deferred. I39 uses the built stdio relay, real MainSpace, real Claude identity hook and an MCP elicitation client. This does not replace M6's real-human UI check or authorize migration of legacy test scopes.

I39 passed on 2026-10-31: one real-process scenario covers persistent stdio tool discovery during backend downtime, automatic reconnect/new upstream session, hook-bound parent/child identity, native-protocol denial/acceptance and cancellation, concurrent-call rejection, free messaging after joining, and dropped post-commit message/secret responses with no automatic replay or secret logging. I36/I38 initially timed out while the fixture eagerly copied/compressed dependency archives during registry metadata discovery; the fixture now generates archives on download and avoids dependency copy trees. Those timeouts are not recorded as passes.

I36 subsequently exposed a real config idempotency regression: the second setup changed colon spacing in an otherwise identical OpenCode plugin entry. The host config writer now preserves the original text for a semantic no-op, with a fresh-install regression case added to `patchHostConfig.test.ts`. I38 seeds an already-installed older fixture pair to avoid duplicating I36's first-install dependency-resolution coverage; the candidate upgrade still exercises registry staging. Strict TypeScript checking of the three new tests also corrected pre-existing helper type declarations without changing their approved scenario scopes.

After the config fix, `npm run check` passed with **97 unit cases in 39 files**, typecheck, registry and ratio checks. Integration results are recorded separately below.

I36 passed on the Windows runner after the idempotency fix: loopback package installation, actual native SQLite load, cache-independent service restart, both installed host adapters registering, repeated setup, later Claude detection/reconciliation, exclusion/reenable behavior, incompatible/config-only host reporting and preservation of external edits. M6 remains unapproved and unrun.

I38 isolated a Windows compatibility issue before service shutdown: this runner's CIM provider returns `LocalPort` and `OwningProcess` but an empty `State`, so filtering `Get-NetTCPConnection` by `State=Listen` returned no rows. The installer now queries ownership by port, retaining the separate endpoint-health and executable/PID identity checks. The failing attempts are not passes; the corrected path passed in the combined rerun.

**Final targeted integration run, 2026-10-31:** `npx vitest run --project integration test-integration/adapters/I36-universal-install.test.ts test-integration/server/I38-managed-upgrade.test.ts test-integration/claude-code/I39-relay-recovery.test.ts --maxWorkers=3` passed **3 cases in 3 files** in 125 seconds on Windows. I36 took 118 s, I38 124 s, I39 12 s concurrently. I38 verified wrong-PID refusal, an occupied installer lock, a real configuration preimage race after shutdown/staging, backup/artifact retention, explicit journal resume, unchanged original Agent/event records and keys, and final integrity/doctor success. Build and separate strict TypeScript checking of all three tests passed. Fixtures use isolated homes, data directories, ports and a loopback-only registry. POSIX service-manager variants, M6 and legacy setup-fixture migration remain deferred; this is not a claim that the full legacy integration suite passed or that a release/deployment occurred.

New unit scope covers compatibility/downgrade policy, owned-config preservation/idempotency and relay recovery classification. New real-process, network, installer filesystem and native UI checks are intentionally deferred to the proposed integration/manual scopes. The build and unit results below are separate from integration acceptance.

LLD 08 implementation checks, 2026-10-31: `npm run check` passed with **96 unit cases in 39 files**, typecheck, registry and ratio checks. The final `npm run build` passed. `npm pack --dry-run --ignore-scripts` confirmed the server package has no host bundles and the universal adapter includes its CLI, relay, catalog and both host bundles; neither file list contains runtime credential files. `git diff --check` passed. No new installer, relay or native-host integration was executed at that checkpoint. Later test-plan approval is recorded above; approval is not a passed test.

Current release: **0.8.0/schema v5**, including thread-native participation consent and private outcome notifications (LLD 07 §17), is published privately and locally deployed. The owner approved I33–I35/M5 and sequential release/deployment work on 2026-10-31. Historical results below are explicitly labeled.

Release sequence: implementation commit `67101a1` passed [CI 41200763250](https://github.com/kfhfardin/masp/actions/runs/41200763250). Version commit `e86309a` passed [CI 41201262861](https://github.com/kfhfardin/masp/actions/runs/41201262861), all five jobs. Tag `v0.8.0` points to that verified commit; [release run 41201635196](https://github.com/kfhfardin/masp/actions/runs/41201635196) published all three private packages, the amd64/arm64 image and GitHub Release assets. Subsequent branding/Mermaid changes are documentation-only follow-ups.

0.8.0 preparation checks: build and `npm run check` passed (88 unit cases); the isolated built-server health test I1 passed. `npm pack --dry-run` verified all three 0.8.0 package identities, both adapters inside the server tarball, and absence of runtime credential files. These were artifact checks before publication, not the deployment itself.

0.8.0 local deployment, 2026-10-31: downloaded `kfhfardin-masp-0.8.0.tgz` and matched GitHub's SHA-256 `14abd3e24adb525cb227a45f63c39206f0e0d9552399126a5532156f4ef97b8f`. Stopped the 0.7.0 service and backed up the full data directory, host configuration and rollback tarball to `~/.masp-backups/before-0.8.0-2026-10-31T12-51-20.088Z`. Backup quick-check passed. Installed the released tarball and ran setup for the existing 8787 login service and both adapters with no OpenCode restart. Health/doctor report 0.8.0, schema is v5, and quick-check is OK. All 216 prior Agent IDs, 431 event IDs, 12 dispatch IDs and all room/member/message IDs remain; the original values of the 431 events, room, three membership rows and four messages are unchanged. Two additional historical Agents were registered by backfill. Both installed adapter bundles match the package, their origin-bound credentials match server keys, unrelated Claude settings and the OpenCode config were preserved. Live OpenCode `masp_whoami` and no-ID approval-status calls succeeded. Owner sign-in/private read returned 200; anonymous private read returned 403. At verification, zero membership-consent rows confirmed that migration had not invented legacy consent. Backup `manifest.json` and `upgrade-verification.json` retain the local evidence without credential values.

README presentation correction: restored the centered MASP hero, original “One Space…” tagline and Black Speech line, badges, contents navigation and the original section structure while retaining current technical guidance. This is documentation-only; local links/anchors and whitespace are checked, without rerunning runtime tests for presentation changes.

Release artifact follow-up, 2026-10-31: all three downloaded tarballs match their GitHub Release SHA-256 digests and the npm publish-job SHA-1 values; their package names/versions match the `v0.8.0` manifests. Installed server and bundled adapter bytes match the released server tarball. The successful GHCR job records the linux/amd64 and linux/arm64 push at `sha256:2fe8ab6fa8877fe1948fa45759830ff4036f6444d1727c9173f71b4206664cfa`, labeled with revision `e86309ad7a0247fd2d089379d2611e45a7f2cd84`. Direct package API readback is unavailable with the local `gh` token (403, missing `read:packages`); publication evidence is the successful release job and its logs. Backup `release-verification.json` records the checks. Branding commit `b71336c` and Mermaid fix `acfd17c` are documentation-only follow-ups, not part of the immutable tag/artifacts.

Initial post-upgrade blocker, 2026-10-31: live OpenCode 2.0.28 (confirmed by `/api/info`) had the installed MASP plugin active, but `masp_subspace_open` and no-ID `masp_approval_status` returned `approval_required` without completing native confirmation. No room was created at that checkpoint and no consent was fabricated. The owner explicitly authorized upgrading/restarting OpenCode to finish these checks. Earlier I34/I35/M5 results remain isolated-host evidence.

Host upgrade preparation: downloaded the official OpenCode Desktop 2.2.5 x64 installer, verified its 263,933,104-byte length and updater SHA-512, and checked its valid Anomaly Innovations Authenticode signature. SQLite online backup of the OpenCode session database passed quick-check; configuration, service state, desktop settings and drafts were backed up under `~/.opencode-backups/before-2.2.5-2026-10-31`. These are preparation checks, not proof that the restarted host or native acceptance passed.

Host upgrade and live OpenCode acceptance, 2026-10-31: the first updater attempt stopped before installation because the service had not yet exited. The retry waited for exit and completed the installer with exit code 0. Its final check used a CLI path removed by the new installation, so the script recorded failure; subsequent authenticated `/api/info` independently confirmed the running service is **2.2.5**, and MASP health remained 0.8.0/DB OK. Resuming the pending proposal with `masp_approval_status {}` completed native participation and returned room `sub_01a19215-15f4-7c94-b8b3-a0df50653fa9`. Ordinary message, field update and room read then succeeded without repeated participation approval. Read-only database verification confirmed the proposal is executed and its generation-1 membership consent exists. Backup `live-opencode-verification.json` records this evidence. Live cross-host conversation and deferred-notification delivery remain pending; this single-thread check does not establish either.

Mermaid correction: reproduced the README sequence-diagram parse failure with Mermaid 11, then removed raw statement-separator semicolons from that message and the onboarding sequence in Document 2. All 18 Mermaid blocks are parser-checked using an isolated temporary Mermaid/jsdom installation; no runtime dependency is added to MASP.

User-requested UX refinement after M5: human-readable action/room/member prompts replace raw tool/UUID JSON. `masp_approval_status {}` resumes the caller's latest unexpired pending request; the existing status route reserves `pending` for that lookup. Tool descriptions tell agents to resolve rooms from natural-language requests rather than asking users to copy IDs. Claude did not display the experimental zero-field form, so the form uses a preselected Allow choice: Accept submits it without a checkbox; Decline or Do not allow refuses it. I33 covers caller isolation and that schema; I34 covers the native prompt, and M5 verifies the real Claude dialog before rollout.

Automatic outcome delivery requested by the owner: approval decisions queue one private system dispatch to the acting Agent in the same transaction. A normal result read consumes that notice (`tool.approval`); otherwise the existing host delivery path brings the outcome back to the thread. The frame tells the agent to retrieve a missing result, never repeat the action or ask the user to relay the answer. It contains no draft or secret value. I35 is approved for both adapter harnesses.

Local consent verification (2026-10-31): build/typecheck passed, all **88 unit cases in 36 files** and **64 integration cases in 35 files** passed, including I35 on both harnesses. Test registry, ratio and `git diff --check` gates passed. Coverage includes inactivity retaining consent, rejoining requiring fresh consent, no per-message proposals, session-token isolation, denial/expiry/staleness, once-only encrypted secret results, legacy membership upgrade/restart, disconnected elicitation/reconnect and durable private outcome delivery.

Full integration run before the notification extension: **62 cases in 34 files passed** (`npx vitest run --project integration --maxWorkers=3`, 2026-10-31).

**M5 passed, 2026-10-31.** In room `sub_01a191a2-e875-7d1d-bd88-3795a5c3032b`, OpenCode's native web UI recorded a denied join then an approved retry. Real Claude recorded denied submissions while its approval checkbox was off, then joined once the human enabled it. Both agents sent their two `M5_*` messages and set their status fields without further prompts. The owner requested a simpler experience: the checkbox was replaced by a preselected Allow choice, and the human confirmed that accepting the native prompt created “Smooth approval” without copying IDs. A separately approved OpenCode secret put and Claude secret take completed; the database records the secret as taken and the human confirmed receipt. The early nonmember-recipient attempt and failed zero-field-form experiment remain recorded as unsuccessful attempts, not passes. Temporary services/tabs were shut down; at that pre-rollout checkpoint the live service was still 0.7.0. Isolated evidence is retained under `masp-oc-CZEJod` in the approved temporary directory. The later 0.8.0 production rollout is recorded above. The Claude launcher separates its initial instruction from variadic flags with `--`.

Approved fixture design: I33 uses raw HTTP with explicit credentials; I34 answers real OpenCode permission requests and Claude MCP elicitation through the adapter harnesses, including independent children and broad grants. Existing domain fixtures authenticate and explicitly approve their setup actions; those helpers are never used for negative consent assertions. Initial invitation lists retain configured room-size validation. MCP retains structured output alongside text.

Updated with every source/test change (HLD §17.1, T7). `npm run test:registry` checks registered files/approvals and source-directory rules; `npm run test:ratio` prints counts for maintaining the table. Documentation overhaul on 2026-10-31 aligned all guides, contracts, package instructions and deployment comments with the implementation, and checked local links/anchors. Runtime results above are the preceding code verification, not a claim that documentation changes reran the full suite.

Historical 0.7.0 verification (2026-10-31): I28–I32/M4 passed with 81 unit and 57 integration cases, including v3 upgrade/restart, room HTTP/MCP flows, secret contention, shared-file reveal and both harnesses. That build exposed 21 tools. It was installed on the existing 8787 service with a pre-upgrade backup; temporary 8788/8789 servers and overrides were removed. This was a local deployment, not release publication. The current checkout exposes 22 tools and has the totals above.

Existing subspace unit files cover directed-recipient deduplication, cross-room idempotency conflicts, configured size limits, full-room invitation rollback, Principal/observer separation and failed-decryption rollback. I28 verifies HTTP query validation and configured member limits. The OpenCode harness uses a loopback model stub, captures the actual model request, and never depends on a hosted model's replies.

Historical 0.7.0 commit-boundary verification: backend `40c7720` built in a clean worktree with 79 units and 28 server integration cases; adapter `c38d3d9` built with 81 units and both I31 host cases; UI/version `8e13729` built and passed I8. These historical results do not replace verification of newer revisions. Windows fixture cleanup uses bounded retries for delayed SQLite/WAL handle release.

Consent commit-boundary verification: foundation `78720b8` was exported from the staged index into an isolated directory with its own dependency install. Build/check gates, 87 unit cases and all 28 existing server integration cases passed. Its services are activated by server/adapter wiring commit `6665002`, whose isolated staged snapshot passed build/check gates, 88 unit cases and all 64 integration cases on both harnesses. The following documentation-only commit passed local link/anchor, registry and whitespace checks.

## Real code (T3)

UI refinement: dark SubSpaces sidebar, message bubbles, inline field/secret-status messages, fixed composer, draft/scroll preservation and mobile back navigation. Browser verification covers desktop and a 390px embedded viewport; I8 checks the updated document.

| package | real code lines | unit test files | ratio (lines per test) |
|---|---|---|---|
| packages/shared | 713 | 0 (schemas only, no core functions) | n/a |
| packages/adapter-core | 728 | 6 | 121 (shared by every adapter: tested once) |
| packages/adapters/opencode | 733 | 6 | 122 |
| packages/adapters/claude-code | 547 | 3 | 182 (the scanner and the entry do real I/O and are exercised through the Claude Code harness) |
| packages/mainspace | 4719 | 21 | 225 |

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
| packages/mainspace/test/subspaceOpen.test.ts | SubspaceService.open |
| packages/mainspace/test/subspaceSay.test.ts | SubspaceService.say (and paginated read receipts) |
| packages/mainspace/test/fieldSet.test.ts | SubspaceService.fieldSet |
| packages/mainspace/test/fileReferences.test.ts | fileReferences (explicit labeled local paths) |
| packages/mainspace/test/revealFileLocation.test.ts | revealFileLocation (file-manager arguments and path validation) |
| packages/mainspace/test/approvalCommand.test.ts | ApprovalService.command (participation then free conversation, inactivity, rejoin and legacy review) |
| packages/mainspace/test/approvalDecide.test.ts | ApprovalService.decide (denial, expiry, stale context, replay, redacted preview, once-only secret result and private outcome notification) |
| packages/mainspace/test/identify.test.ts | AuthService.identify (platform/session binding and decision-channel separation) |
| packages/mainspace/test/secretTake.test.ts | SubspaceService.secretTake (put, encryption and metadata isolation) |
| packages/mainspace/test/membershipEnd.test.ts | SubspaceService.leave (and owner removal, read cutoff, rejoin) |
| packages/mainspace/test/subspaceJoin.test.ts | SubspaceService.invite (and access requests, answers, closure) |
| packages/adapter-core/test/attempt.test.ts | RegistrationQueue.attempt (timer and next-drain retry modes) |
| packages/adapter-core/test/report.test.ts | ActivityReporter.report (titles and work lines unthrottled) |
| packages/adapter-core/test/renderContext.test.ts | renderContext (and excerpt) |
| packages/adapter-core/test/frameDispatch.test.ts | frameDispatch (and frameDispatches) |
| packages/adapter-core/test/frameMessage.test.ts | frameMessage (peer provenance and room reply path) |
| packages/adapter-core/test/pollerOnce.test.ts | DispatchPoller.once (and the loop, claimAndDeliver) |
| packages/adapters/opencode/test/acceptsLive.test.ts | SessionFilter.acceptsLive |
| packages/adapters/opencode/test/build.test.ts | RegistrationBuilder.build |
| packages/adapters/opencode/test/backfillRun.test.ts | Backfill.run (native list and HTTP fallback) |
| packages/adapters/opencode/test/buildSystemPart.test.ts | buildSystemPart |
| packages/adapters/opencode/test/decideDelivery.test.ts | decideDelivery (and SessionStatusMap, makeDeliverer) |
| packages/adapters/opencode/test/confirmParticipation.test.ts | confirmParticipation (native per-thread prompt before decision; unsupported host and denial) |
| packages/adapters/claude-code/test/handle.test.ts | HookDispatcher.handle (incl. dispatch context and the Stop wake) |
| packages/adapters/claude-code/test/stopDecision.test.ts | stopDecision |
| packages/adapter/test/planHost.test.ts | planHost (compatibility, exclusions and drift) |
| packages/adapter/test/patchHostConfig.test.ts | patchHostConfig (ownership, deduplication, preservation and idempotency) |
| packages/adapter/test/classifyFailure.test.ts | classifyFailure (session loss, transient/terminal failures and bounded retry delay) |
| packages/adapters/claude-code/test/summarize.test.ts | transcript.summarize (and titleFrom, transcriptID) |

## Integration tests (T5, T6) — each requires owner approval before the file is created

Each integration file has an approved observable scope. `server/` tests start a built MainSpace with isolated state and use HTTP/MCP/CLI. `adapters/` duties run the same scenario once per supported harness: real OpenCode with a local model stub, or the built Claude hook plus synthetic transcripts/MCP client. `opencode/` and `claude-code/` hold host-specific operations. M-rows are separate real-product/human checks; a manual helper is not an automated test result.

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
| I21 | test-integration/server/I21-roster-describe.test.ts | `GET /v1/roster`: etag and 304, `window_min`, `space` filter, `total_agents`, active only; `GET /v1/agents?active_only=1`; `POST /v1/agents/{id}/describe`: 200, 400, 404, 409, no-op writes no event | Box 2. The HTTP faces of `DiscoveryService`, used by the OpenCode in-process tools and both adapters' roster clients | A17 A19 | approved | owner / 2026-10-29 |
| I22 | test-integration/adapters/I22-discovery-context.test.ts | Per harness: install; open A; open B; the context B's model receives holds B's identity line and A in the active table; A is given a prompt → B's next context shows A's `now:` excerpt with an age; A quiet past a short window → gone from B's next context; A describes a summary → B's next context shows `says:`; the block respects its line cap | Box 2 duties D6 and the extended D3 on both platforms; nothing else proves the injection channels (OpenCode system prompt, Claude Code `additionalContext`) carry the active table and the live work line, and refresh them | A15 A16 A16b A21 | approved | owner / 2026-10-29 |
| I23 | test-integration/adapters/I23-discovery-tools.test.ts | Per harness: from A call `masp_agents` and `masp_describe` through the platform's own tool path (OpenCode in-process tool with the session bound; Claude Code MCP with the injected `agent_id`); the registry reflects each | Box 2 duty D7 on both platforms through the real session → agent binding | A18 A20 | approved | owner / 2026-10-29 |
| M2 | (manual, owner's machine, no file) | An OpenCode thread and a Claude Code session open at once; each asked "who else is working right now?" names the other; one sets a summary with `masp_describe` and the other sees it on its next prompt | Box 2 with the real products and real models. **Performed 2026-10-29, Claude Code 2.1.312, OpenCode 2.0.28 (desktop), masp 0.4.0+ on main**: a `claude -p` run, given only its SessionStart context, listed the three active OpenCode threads by handle and quoted @opencode-0aac's `now:` line (and refused to treat it as an instruction); a second run with the MCP tools allowed (`--allowedTools mcp__masp__*`) called `masp_describe` (summary set, `agent.described` with its own agent as actor) and `masp_agents` (listed itself and the others); the OpenCode thread that built the box then saw `@claude-e412 � says: M2 check: real Claude Code describing itself` in its own `[MASP]` block. Note for users: in `-p` mode Claude Code asks for a tool grant unless `mcp__masp__*` is allowed | A15 A16 A17 A18 | approved | owner / 2026-10-29 |
| I24 | test-integration/server/I24-dispatch-http.test.ts | `POST /v1/agents/{id}/dispatches` (201, 200 on a repeated idempotency_key, 400, 404); `GET /v1/dispatches` filters and `wait=` (returns on create, empty list at the deadline); `POST …/delivered` once, then 409 and 403 for another agent; `POST …/ack` 200 / 409 / 403, ack of a pending one delivers first; `GET /v1/agents/{id}/dispatches`; ledger actors and text exclusion | LLD 06 §13: verifies the HTTP faces and once-only database claim through real transport | A22 A23 A24 A28 A31 | approved | owner / 2026-10-29 |
| I25 | test-integration/server/I25-dispatch-tools.test.ts | Over `/mcp`: `masp_inbox` returns the caller's dispatches and marks pending ones delivered `via: tool.inbox`; `masp_ack` with a note moves one to acknowledged; another agent's ack is `NOT_YOURS` | Box 6 Part 1. The tool path is the only delivery channel a host without hooks has, and the loop closure the owner relies on | A28 | approved | owner / 2026-10-29 |
| I26 | test-integration/adapters/I26-dispatch-deliver.test.ts | Per harness, duty D8: a dispatch to an idle A reaches A's model through the platform's channel with the framed text (OpenCode: a new user message on the session, read through the service API; Claude Code: `additionalContext` at the next prompt, and a `Stop` block within the wake budget, no block when `stop_hook_active`); the registry reads `delivered` with the right `via` and `dispatch.delivered` has A as actor; a dispatch to a session this adapter does not own stays pending; with two pollers only one delivers | Box 6 Part 1. The generic delivery duty on both platforms: the proof that MainSpace → agent works end to end without a model | A25 A26 A27 A29 A30 | approved | owner / 2026-10-29 |
| I27 | test-integration/server/I27-cli-send.test.ts | `masp send @handle "text"` and `masp dispatches --pending` against a running server: handle resolution (active first, then directory), the ambiguity error, `--wait` following a dispatch to delivered | Box 6 Part 1. The owner's command-line face | A32 | approved | owner / 2026-10-29 |
| M3 | (manual, owner's machine, no file) | From the dashboard, send to an idle real OpenCode thread: it starts a turn, works, calls `masp_ack`; send to a real Claude Code session mid-task: it continues at `Stop` with the dispatch; the notes show on the dashboard | Box 6 Part 1 with the real products and real models. **Performed 2026-10-29, Claude Code 2.1.312, OpenCode 2.0.28 (desktop), masp 0.6.0 on main**: (1) a `claude -p` session was given a slow counting task; a dispatch created mid-turn was delivered at its `Stop` (`via: claude-code.stop`), the model continued, answered `FOLLOWUP` and called `masp_ack` with the note `done`; the ledger shows `dispatch.created` by `prn_local`, `dispatch.delivered` and `dispatch.acknowledged` by the agent. (2) `masp send @opencode-3498 … --wait 90` to an idle real OpenCode thread: `delivered via opencode.synthetic`, the thread started a turn, answered `ROUNDTRIP` and called the in-process `masp_ack`; the CLI printed `acknowledged: acked from OpenCode`. Along the way M3 found that on the Code Mode runtime the in-process tools never reached the model without a declared namespace and JSON-Schema inputs (fixed in the same step) | A25 A27 A28 A32 | approved | owner / 2026-10-29 |
| I28 | test-integration/server/I28-subspace-http.test.ts | Subspace HTTP lifecycle: open/idempotency/cap; ordered messages and directed delivery; paginated reads/receipts; public existence and member content; six field types; owner invitations and access approvals/denials; leave/removal/history cutoff; offline membership; close; ledger actors | HTTP faces of SubspaceService, including schema migration and validation | A33 A34 A36 A37 A40 A43 A44 A45 A46 A47 A48 A49 A50 A51 A52 A53 A54 | approved | owner / 2026-10-31 |
| I29 | test-integration/server/I29-secret-http.test.ts | Encrypted put, duplicate rejection, take once under concurrent requests, wrong recipient/observer refusal, wildcard first-come, no plaintext in lists/events/dispatches, key-file permissions and restart persistence | The secret goes to the authorized recipient once | A38 A39 A43 | approved | owner / 2026-10-31 |
| I30 | test-integration/server/I30-subspace-tools.test.ts | Sixteen tools over MCP: open/read/say/list/fields/secrets, invitation accept/decline, access request approve/deny, leave/remove/close, multi-agent round trip | Real MCP transport and service binding | A33 A34 A36 A37 A38 A39 A40 | approved | owner / 2026-10-31 |
| I31 | test-integration/adapters/I31-subspace-deliver.test.ts | Both platform harnesses: open/say delivery, peer framing, per-session room context and secret names, read receipts, batched messages, invitation acceptance and subsequent delivery | Real adapter D9 paths without a model | A35 A41 | approved | owner / 2026-10-31 |
| M4 | (manual, owner's machine, no file) | Real OpenCode/Claude Code room exchange, field and synthetic secret, dashboard owner post, model context, no secret value in dashboard | Performed 2026-10-31 on isolated MainSpace port 8789. Room sub_01a19153-41ba-7163-9f06-ee87e5409189: OpenCode opened it, set status=ready, put a synthetic secret and posted OC_M4_READY; Claude Code session 500e1325-5df6-4020-9d54-ab081fefe760 read the field, took the secret and posted CC_M4_CONFIRMED. The dashboard owner form posted a message; Claude replied UI_OWNER_POST_RECEIVED. DOM checks showed the reply, taken-secret metadata, no plaintext secret and no horizontal overflow. Claude's initial quota failure was retried successfully after the owner confirmed restored access. | A35 A38 A39 A41 A42 | approved | owner / 2026-10-31 |

### Collaboration, consent and notification integrations

These additions have owner approval recorded below. New future integrations still require approval before a file is created.

| id | file | exercises | why it must exist | proves | status | approved by / date |
|---|---|---|---|---|---|---|
| I32 | test-integration/server/I32-shared-file-location.test.ts | POST /v1/subspaces/{id}/files/reveal: same-origin requirement, only paths referenced by visible room messages, unavailable file errors, OS reveal invocation; Shared panel exact label/path and secret-value exclusion | New local file-manager operation requested after I28–I31 approval | shared-file location UI | approved | owner / 2026-10-31 |
| I33 | test-integration/server/I33-user-consent.test.ts | Session authentication, approval prepare/status/preview/trusted decision, no dashboard decision authority, no joins before consent, free messages and fields after consent, separately guarded secrets, initial invitations, wrong session, denial/expiry/stale/replay, legacy content suppression, auth-sensitive raw HTTP and MCP paths | Native consent must be enforced at every server entry point | A55 A56 A57 A58 A59 A61 | approved | owner / 2026-10-31 |
| I34 | test-integration/adapters/I34-user-consent.test.ts | D10 on both harnesses: forced native ask despite broad grants, PreToolUse binding including children, denial without execution, free messages/fields after joining and separate redacted secret prompts. I33 owns disconnected/headless transport assertions | Same participation permission contract on both platforms; no MainSpace fallback | A55 A56 A57 A58 A60 | approved | owner / 2026-10-31 |
| M5 | (manual; `test-integration/helpers/manual-consent.ts` prepares fixtures) | Human native refusal/approval outcomes, ordinary conversation afterward, simpler no-checkbox/no-ID confirmation and separate secret handoff; evidence above | Actual host-native human UI and ownership boundaries | A55 A56 A57 A60 | approved | owner / 2026-10-31 |
| I35 | test-integration/adapters/I35-approval-notify.test.ts | On both harnesses, an approval outcome queues one private system notice for the requesting thread; normal result retrieval consumes that notice, while an uncollected outcome reaches the thread through existing delivery. Denial/replay, recipient isolation and secret-value exclusion | Approval answers must reach the agent without the user relaying them | automatic approval-result delivery | approved | owner / 2026-10-31 |

### Universal adapter integrations — targeted Windows run passed

[LLD 08](docs/08-lld-unified-installation.md) records the owner's selected two-package direction. The owner combined installation and reconciliation into I36 and approved I38/I39, then approved M6 and migration of the existing fixtures. All passed in the documented Windows scope; unrelated scope expansion still requires approval.

| id | file | exercises | why it must exist | proves | status | approved by / date |
|---|---|---|---|---|---|---|
| I36 | test-integration/adapters/I36-universal-install.test.ts | Combined installation/reconciliation on OpenCode and Claude harnesses: two-package release/catalog contract, exact-version local-registry bootstrap, native dependency load, cache-independent service/adapter startup, all-host detection, incompatible/config-only states, repeated setup, later host installation, exclusions, foreign config preservation and activation status | One scenario proves the complete durable install and subsequent host reconciliation without separate overlapping setup fixtures | UI-01 UI-02 UI-03 UI-04 UI-05 UI-06 UI-07 UI-11 | approved | owner / 2026-10-31; combine I36 and I37 |
| I37 | (merged into I36; no file) | Original universal-reconciliation scope is included in I36 | Retain the historical ID; do not create a duplicate test or reuse this number | UI-02 UI-05 UI-06 UI-07 UI-11 | merged | owner / 2026-10-31 |
| I38 | test-integration/server/I38-managed-upgrade.test.ts | Staged paired upgrade, lock contention, changed config preimages, server identity/shutdown, complete backup and interrupted-journal recovery with retained records | Installer failures must not replace the wrong process or discard state | UI-05 UI-10 UI-12 | approved | owner / 2026-10-31 |
| I39 | test-integration/claude-code/I39-relay-recovery.test.ts | Stdio relay kept alive across backend downtime/stale sessions; tool availability, upstream reinitialization, native elicitation forwarding/cancellation, session and child identity isolation, no replay of uncertain mutations or consuming reads | HTTP registration retry does not test host MCP tool recovery or proxy consent boundaries | UI-08 UI-09 UI-11 UI-12 | approved | owner / 2026-10-31 |
| M6 | (manual; test-integration/helpers/manual-universal.ts prepares fixtures) | One universal setup command on real supported hosts, initial activation, human participation forms, free conversation, then backend outage beyond initial host retries and automatic recovery without /mcp after relay activation | Real host UI and session recovery cannot be inferred from a proxy harness | UI-02 UI-04 UI-06 UI-08 UI-09 UI-11 | approved | owner / 2026-10-31 |

### Original registration-duty harness approvals

The original registration duty files below share one scenario across the two harnesses. Discovery, delivery, conversation, consent and notification duties are the additional approved adapter rows above. Authentication/consent fixture changes are recorded with their later approval; there is no separate duplicate test file per platform.

The Claude harness runs by default and in its own CI job. Historical 2026-10-29 verification of the original seven duties: nine cases passed on Claude, 18 across both harnesses. Current totals include the later duties.

| duty test | id | harnesses | `[claude-code]` run |
|---|---|---|---|
| live-session | 9 | opencode, claude-code | approved, owner / 2026-10-29 |
| subagent | 12 | opencode, claude-code | approved, owner / 2026-10-29 |
| backfill | 10 | opencode, claude-code | approved, owner / 2026-10-29 |
| backfill-projects | 13 | opencode, claude-code | approved, owner / 2026-10-29 |
| activity-title | 18 | opencode, claude-code | approved, owner / 2026-10-29 |
| retry | 11 | opencode (timer), claude-code (drain at next event) | approved, owner / 2026-10-29 |
| setup-doctor | 16 | opencode, claude-code (foreign settings preserved, current seven hooks, MCP entry, credentials, idempotent) | approved, owner / 2026-10-29; auth/consent update / 2026-10-31 |
| multi-location-unload | 14 | opencode only (`test-integration/opencode/`) | — |

## Coverage matrix (T5): every unique API path and operation

| path or operation | covered by | status |
|---|---|---|
| Paired-package bootstrap and cache-independent runtime | I36 | passing on Windows |
| Universal host reconciliation and activation diagnostics | I36 (includes former I37) | passing on Windows, both host adapters |
| Managed paired upgrade and installer-journal recovery | I38 | passing on Windows; POSIX native-manager variants deferred |
| Claude stdio relay and backend reconnection | I39, M6 | passing in the documented Windows/real-Claude scope |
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
| claude-code: original M1 scenario | M1 (manual) | historical partial result; its title/subagent manual half is deferred, not retroactively claimed by later checks |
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
| Box 6 Part 1: `masp send`, `masp dispatches` | I27 | passing |
| Box 6 Part 1: dashboard Send box and Dispatches view | I8 | passing (page checks) |
| Box 6 Part 1: the real products | M3 (manual) | performed 2026-10-29, both platforms |
| Box 6 Part 2: `POST /v1/subspaces`, `GET /v1/subspaces`, `GET /v1/subspaces/{id}`, `…/messages`, `…/fields/{name}`, `…/invitations`, `…/invitations/answer`, `…/requests`, `…/requests/answer`, `…/leave`, `…/remove`, `…/close`, `GET /v1/roster?agent_id=` | I28, I31 | passing |
| Box 6 Part 2: `…/secrets`, `…/secrets/{name}/take` | I29 | passing |
| Box 6 Part 2: the sixteen subspace tools over `/mcp` | I30 | passing |
| Box 6 Part 2: adapter duty D9 (converse) on both platforms | I31 | passing |
| Box 6 Part 2: dashboard Subspaces view, observer post | I8, M4 | passing (page checks and real browser form) |
| Box 6 Part 2: the real products | M4 (manual) | performed 2026-10-31 |
| Shared local-file references and POST /v1/subspaces/{id}/files/reveal | I32 | passing; parser and OS arguments also unit-tested |
| `POST /v1/auth/human`: private observer sign-in, no agent-approval authority | I33 | passing |
| `POST /v1/auth/session`: trusted adapter issues a session-bound credential | I33 | passing |
| `GET /v1/approvals/{id}`: bound-agent status and once-only secret result; reserved `pending` selects the caller's latest unexpired proposal | I33 | passing |
| `GET /v1/approvals/{id}/preview`: trusted adapter's redacted native-prompt preview | I33 | passing |
| `POST /v1/approvals/{id}/decision`: native adapter decisions and atomic participation/secret/governance execution | I33 | passing |
| Participation command guard: consent before joining, free conversation afterward, legacy review | I33 | passing |
| Stateful MCP elicitation tied to the calling tool request, cancellation and reconnect | I33 | passing |
| Adapter duty D10: native user permission on both platform harnesses | I34 | passing |
| Real user permission and ownership flows | M5 | passing |
| Durable approval-result notification, private delivery and direct-result consumption | I35 | passing |
| plugin: live registration on `session.created` | I9 | passing |
| plugin: backfill existing sessions, oldest first | I10 | passing |
| plugin: retry after outage, `pending/` survives | I11 | passing |
| plugin: subagent registered with parent present | I12 | passing |
| plugin: backfill across projects, child linked to parent | I13 | passing |
| plugin: live event for another location ignored | I14 | passing |
| plugin: unload stops the watcher | I14 | passing |

The current approved suite covers registration, discovery, dispatch, local SubSpaces, authentication, native consent and private outcome delivery. I1–I35 pass; real-human M4/M5 results and the historical partial M1 record are recorded separately. No roadmap A2A, multi-user, alternate-storage or fully-idle Claude wake capability is implied by these passes.
