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

## Core functions (the only unit-test targets)
- `RegistrationQueue.attempt` → `test/attempt.test.ts` (both retry modes)
- `ActivityReporter.report` → `test/report.test.ts`

## Boundaries
- Depends on `@masp/shared` only (and `node:crypto`, `node:fs`, `node:path`). Never imports a platform SDK or anything from `packages/mainspace` or `packages/adapters/*`.
- Talks to MainSpace only via `POST /v1/agents` and `POST /v1/agents/{id}/activity`.
- Never stores or logs the agent key.
- Nothing platform-specific lives here. If only one adapter needs it, it belongs in that adapter.

## Testing
- Unit tests in `test/`, one per core function, with an in-memory `AdapterStore`, fake client, fake clock. No approval needed; list each in `TESTING.md`.

## Do not
- Add a store implementation for a specific platform's storage API here (that is the adapter's).
- Add a core function without adding it here and to `TESTING.md`.
