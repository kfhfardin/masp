# @masp/adapter-core

## Purpose
What every platform adapter shares, so a duty is implemented once (LLD §1.2, §9.3): the durable registration queue, the activity reporter, the MainSpace client, handle generation, and the adapter store (interface plus the generic file-backed implementation). Private and bundled into each adapter; never published on its own.

## Layout
- `src/store.ts` — `AdapterStore` interface (`agents/`, `pending/`, activity throttle state) and `AgentRecord`. Not core.
- `src/file-store.ts` — `FileStore`: `AdapterStore` over one directory (`agents.json`, `pending/<id>.json`, `activity.json`, atomic writes), for adapters that run as a process per event. Parameterised by directory only; knows no platform. Not core: exercised through the Claude Code harness in every adapter duty test.
- `src/queue.ts` — `RegistrationQueue.attempt` (+ `enqueue`, `drain(budgetMs?)`, `idle`, `stop`). Retry mode `timers` (long-lived adapter) or `next-drain` (per-event adapter leaves the request pending). **Core.**
- `src/activity.ts` — `ActivityReporter.report`: at most one activity report per session per 30 s, only for registered sessions, titles never throttled, throttle state in the store. **Core.**
- `src/client.ts` — `MainSpaceClient.register` / `.activity`: one `fetch` each. Not core.
- `src/handle.ts` — `handleFor(platform, hostSessionID)`: `@<prefix>-` + four hex chars of a hash. Not core.
- `src/log.ts` — `Logger` interface, `consoleLogger(prefix)`, `silentLogger`. Not core.
- `src/roster.ts` — Box 2 (LLD 05): `renderContext(view, selfID)` renders the identity line, the active table (`now:` / `says:` / `seen`), the counts, the tools and the provenance rule, identically for every platform (**core**); `excerpt(text)` turns the work an agent was given into one bounded, secret-masked line (**core**, tested with `renderContext`); `RosterClient` fetches `GET /v1/roster` with an etag and a short cache and never throws. `MainSpaceClient` gains `describe`, `agents` (`GET /v1/directory`) and `whoami` for adapters that serve the tools in process.

- `src/dispatch.ts` — Box 6 Part 1 (LLD 06): `frameDispatch` renders the text the model sees (sender, id, time, verbatim body, provenance and the `masp_ack` instruction), identically on every platform (**core**); `DispatchPoller` is the long-poll loop for adapters with a long-lived process (`once` per round, backoff on a failed poll, `stop` aborts the parked request) (**core**); `claimAndDeliver` does report-then-deliver around a host channel (a `409` means someone else delivered it: put nothing). `MainSpaceClient` implements `DispatchClient` (`pending` with `wait=`, `delivered`) plus `inbox` / `ack` for in-process tools.

## Core functions (the only unit-test targets)
- `RegistrationQueue.attempt` → `test/attempt.test.ts` (both retry modes)
- `frameDispatch` (with `frameDispatches`) → `test/frameDispatch.test.ts`
- `frameMessage` → `test/frameMessage.test.ts`: subspace messages carry peer provenance and a room reply path, never owner authority. `RosterClient` isolates per-agent subspace data and caches; `renderContext.test.ts` covers that isolation.
- `DispatchPoller.once` (with the loop and `claimAndDeliver`) → `test/pollerOnce.test.ts`
- `ActivityReporter.report` → `test/report.test.ts` (titles and new work lines bypass the throttle; the last work line is remembered in the record's `meta`)
- `renderContext` (with `excerpt`) → `test/renderContext.test.ts`

## Boundaries
- Part 2 adds HTTP subspace tool forwarding and peer-message framing. Per-agent roster caches must never share subspace sections across sessions. Batch delivery groups room messages by recipient and room. I31 verifies both adapter paths using isolated hosts.
- Depends on `@masp/shared` only (and `node:crypto`, `node:fs`, `node:path`). Never imports a platform SDK or anything from `packages/mainspace` or `packages/adapters/*`.
- Talks to MainSpace only via `POST /v1/agents` and `POST /v1/agents/{id}/activity`.
- Never stores or logs the agent key.
- Nothing platform-specific lives here. If only one adapter needs it, it belongs in that adapter.

## Testing
- Unit tests in `test/`, one per core function, with an in-memory `AdapterStore`, fake client, fake clock. No approval needed; list each in `TESTING.md`.

## Do not
- Add a store implementation for a specific platform's storage API here (that is the adapter's).
- Add a core function without adding it here and to `TESTING.md`.

## Approval-result framing

System dispatches with an `apr_` reference have a private permission-result frame. They are status, not new owner work or a peer message, and never carry secret values. Existing frame tests cover this branch.
