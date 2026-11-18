# @masp/adapter-core

## Purpose
Reusable adapter mechanics shared by every host: durable registration queue, activity reporter, authenticated MainSpace client, roster rendering/cache, dispatch and message frames, the dispatch poller, handle generation and adapter stores. See LLD 04 §1.2 and §9. Private and bundled into `@kfhfardin/masp-adapter`; never published on its own.

## Layout
- `src/auth.ts`: `adapterHeaders` reads the platform adapter credential installed for one configured MainSpace origin and supplies authenticated session headers, never exposing the credential in tool inputs or results. Credentials are local adapter trust, not user-consent decisions.
- `src/store.ts`: `AdapterStore` interface (`agents/`, `pending/`, activity throttle state) and `AgentRecord`. Not core.
- `src/file-store.ts`: `FileStore`, an `AdapterStore` over one directory (`agents/<id>.json`, `pending/<id>.json`, `activity.json`, atomic writes) for adapters that run as a process per event. One file per session's record, so two hook processes writing at once never lose each other's context marks; records from the old shared `agents.json` are still read and never written. Knows no platform. **Core** (`setAgent`).
- `src/queue.ts`: `RegistrationQueue.attempt` (+ `enqueue`, `drain(budgetMs?)`, `idle`, `stop`). Retry mode `timers` (long-lived adapter) or `next-drain` (per-event adapter leaves the request pending). **Core.**
- `src/activity.ts`: `ActivityReporter.report`, at most one activity report per session per 30 s, only for registered sessions; titles and `compacted` signals bypass the throttle; throttle state lives in the store. A new user turn forces a text-free report. **Core.**
- `src/client.ts`: `MainSpaceClient`, one `fetch` per call: register, activity, usage (LLD 11; the answer carries only the cursor), describe, directory (`GET /v1/directory`), whoami, roster, dispatch `pending`/`delivered`, `inbox`/`ack`, SubSpace tool forwarding and approval transport. Not core.
- `src/safe.ts`: `defang` and `oneLine`. Peer-written text shown to a model (peer messages and fields, invitation prose, purposes, titles, summaries, space names) is made one line where it is a label and has `[MASP` / `[End of` openers turned into `(` (invisible format characters removed first), so it cannot forge or close a MASP frame. Owner dispatches stay verbatim. Used by `frameMessage` and `renderContext`; covered by `frameMessage.test.ts` and `renderContext.test.ts`. Not core.
- `src/handle.ts`: `handleFor(platform, hostSessionID)`, `@<prefix>-` plus four hex chars of a hash. Not core.
- `src/log.ts`: `Logger`, `consoleLogger(prefix)`, `silentLogger`. Not core.
- `src/roster.ts`: `renderContext(view, selfID)` renders the identity line, the active table (`says:` from the agent's own `masp_describe` summary, `seen`), counts, tools, summary guidance, the caller's private-memory (self-space) line, the one-time recovery digest after compaction and the provenance rule, identically for every platform (**core**). There is no prompt excerpt or `now:` line. `RosterClient` fetches `GET /v1/roster` with an etag and a short per-Agent cache and never throws. When it hands out a recovery digest it confirms it with `POST /v1/agents/{id}/recovery`; if that fails it drops its etag so the next fetch offers the digest again.
- `src/dispatch.ts`: `frameDispatch`/`frameDispatches` render owner dispatches (sender, id, time, verbatim body, provenance and the `masp_ack` instruction); `frameMessage` renders room messages, invitations and approval outcomes (**core**). `DispatchPoller` is the long-poll loop for long-lived adapters (`once` per round, backoff on a failed poll, `stop` aborts the parked request) (**core**). `claimAndDeliver` claims before delivering through a host channel; a `409` means someone else delivered it.

- `src/local.ts`: the files the universal installer writes and the host adapters read, defined once: `home`, `maspDataDir` (absolute), `claudeConfigDir`, `codexHomeDir`, `canonicalPath`, the `ClaudeMeta` schema (`<data>/claude-code/meta.json`) and the `CodexEnrollment` schema with `codexStoreFile` (`<data>/codex/stores/<id>.json`). The installer validates what it writes against the same schema the host parses. Not core (schemas and path helpers, exercised by I36, I40 and every host suite).
- `src/usage.ts` (LLD 11): `readAppended` (the complete lines appended to a host file since a byte offset, read-only, at most 2 MB a pass), `usagePass` (one pass: holds back the last request when the pass may not have seen all of it; a byte-limit cut never stalls), `reportFile` (reads and reports, follows MainSpace's cursor when the local hint is wrong, never throws), `UsageCursors` (the local cursor hint, one small file per session, apart from the Agent record; it also notes a record the host replaced with a shorter file, after MainSpace confirmed its cursor, for `masp-adapter doctor`). Nothing here prints, writes a host file or touches the Agent record. Not core: exercised through the host parsers' tests (`usageFromTranscript.test.ts`) and I50/I51; the package is at its unit-test ratio.
- `src/notify.ts`: `planInviteNotices` (**core**) and `inviteNotice`, LLD 10 §10: which pending invitations to announce locally (waiting ones become the baseline on the first check; each new one once; memory pruned to what is still pending) and the one-line metadata notice, identical for every host. The universal adapter's worker shows it.

## Core functions (the only unit-test targets)
- `RegistrationQueue.attempt` → `test/attempt.test.ts` (both retry modes)
- `frameDispatch` (with `frameDispatches`) → `test/frameDispatch.test.ts`
- `frameMessage` → `test/frameMessage.test.ts`: room messages carry peer provenance and a room reply path, never owner authority. Invitations get one frame on every host: open the user's native confirmation now with `masp_subspace_accept`, never decide for the user, never retry a refusal (I46).
- `DispatchPoller.once` (with the loop and `claimAndDeliver`) → `test/pollerOnce.test.ts`
- `ActivityReporter.report` → `test/report.test.ts` (throttle bypasses; no prompt text is ever sent)
- Cost rules every adapter follows (LLD 05 §6.1, LLD 06 Cost rules): add context only at the end of a conversation, never change bytes already in it, and never start a turn for a dispatch with `wake: false`.
- `nextContext` (with `rebuildsContext`, `src/roster.ts`) → `test/nextContext.test.ts`: the whole block once per context and nothing afterwards; the cost rule behind it is in LLD 05 §6.1
- `renderContext` → `test/renderContext.test.ts` (also per-Agent `RosterClient` isolation of SubSpace sections; LLD 12 `WORKING_RULES` once, when the roster section says `working_rules`). `frameDispatch` frames an LLD 12 optimization notice (`system`, ref `opt_`) as MASP's own words; `ActivityReporter.report` sends `prompt` on a user prompt, unthrottled, so MainSpace resets the waiting bound; `subspaceCall` extends its timeout by `wait_s` and passes the host's abort signal.
- `planInviteNotices` (with `inviteNotice`) → `test/planInviteNotices.test.ts`
- `idlePlan` (with `returnShare` and `withinBudget`, `src/idle.ts`) → `test/idlePlan.test.ts`: LLD 13 §5, when a stopped session gets a keep-alive and a close-out, identical for every host; the cost check (§5.1) and the 1% added-token budget (§5.2). `src/idle.ts` also holds the fixed wording of both turns, the `PreCompact` keep-instructions and the cold-resume line. `MainSpaceClient.idle` and `idleAction` read the plan's inputs and record an action under the adapter credential with no Agent.
- `FileStore.setAgent` (with `getAgent`) → `test/setAgent.test.ts`: one file per session, so concurrent hooks never drop another session's record; the old shared file is still read

## Boundaries
- Per-Agent roster caches never share SubSpace sections across sessions. Batch delivery groups room messages by recipient and room.
- Approval outcomes reuse `system` dispatches with an `apr_` reference and no room content. They get a private status frame, not owner or peer instructions, and never carry secret values.
- Codex reuses these mechanics with one `FileStore` per concrete thread and local serialization in its own adapter. All native protocol interpretation stays outside adapter-core.
- Depends on `@masp/shared`, `zod` and Node primitives. Never imports a platform SDK, MainSpace internals or another adapter.
- Talks to MainSpace only through authenticated HTTP routes. Native decisions use the private adapter channel; credentials are never model tool arguments.
- Never stores or logs the agent key.
- Nothing platform-specific lives here. If only one adapter needs it, it belongs in that adapter; if every host needs it, it belongs here (platform-uniformity rule).

## Testing
Unit tests in `test/`, one per core function, with an in-memory `AdapterStore`, fake client and fake clock. List each in `TESTING.md`. Shared adapter behavior is proved by `test-integration/adapters/` on all three harnesses.

## Do not
- Add a store implementation for a specific platform's storage API here (that is the adapter's).
- Add a core function without adding it here and to `TESTING.md`.
