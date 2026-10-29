# opencode-masp (OpenCode plugin)

## Purpose
Runs inside OpenCode. Registers every session, subagents included, with MainSpace the moment it is created, and backfills every pre-existing session on start. Nothing else in Box 1: no tools, no prompts, no presence, no key use.

## Layout
- `src/index.ts` — `Plugin.define({ id: "masp", setup })`: wires everything; drain → backfill → subscribe. Not core.
- `src/options.ts` — parses `ctx.options` (`server`, `requestTimeoutMs`). Not core.
- `src/types.ts` — the slice of OpenCode's `Context`, `SessionInfo`, and `session.created` event this plugin depends on. The only place OpenCode shapes are named.
- `src/watcher.ts` — `SessionWatcher`: one `ctx.event.subscribe` for `session.created`, `session.renamed` and the activity events in `ACTIVITY_EVENTS`; routes each to `onCreated`, `onRenamed` or `onActivity`. Not core; one `for await`.
- `src/activity.ts` — `ActivityReporter.report`: at most one `POST /v1/agents/{id}/activity` per session per 30 s, only for sessions already in `agents/`; a report carrying a title (`session.renamed`) is never throttled. **Core.**
- `src/filter.ts` — `SessionFilter.acceptsLive`. **Core.**
- `src/builder.ts` — `RegistrationBuilder.build` + `handleFor`. **Core.**
- `src/backfill.ts` — `Backfill.run`. **Core.** Uses `ctx.session.list` when the runtime has it, else the fallback lister.
- `src/lister.ts` — `httpSessionLister`: lists sessions through the service's own `GET /api/session` with the credentials from `~/.local/state/opencode/service.json`, for runtimes older than 2.2.0. Not core on its own; it is the fallback path of `Backfill.run` and is tested there with a fake fetch.
- `src/queue.ts` — `RegistrationQueue.attempt` (+ `enqueue`, `drain`, `stop`). **Core.**
- `src/client.ts` — `MainSpaceClient.register`: one `fetch`. Not core.
- `src/store.ts` — `PluginStore` over `ctx.storage`. Not core.
- `src/log.ts` — `[masp]`-prefixed logger. Not core.

## Core functions (the only unit-test targets)
- `SessionFilter.acceptsLive` → `test/acceptsLive.test.ts`
- `RegistrationBuilder.build` → `test/build.test.ts`
- `RegistrationQueue.attempt` → `test/attempt.test.ts`
- `Backfill.run` → `test/backfillRun.test.ts` (including the HTTP fallback for runtimes without `session.list`)
- `ActivityReporter.report` → `test/report.test.ts`

## Unique operations (for the TESTING.md coverage matrix)
live registration on `session.created`; subagent registered with parent present; subagent before parent, later linked; retry after outage with `pending/` surviving reload; backfill of all sessions across projects, oldest first; live event for another location ignored; unload stops timers and stream; activity events reported so a working session stays online; `session.renamed` reported so a new thread gets its title once OpenCode names it.

## OpenCode shapes confirmed against `@opencode/plugin` 2.2.0 and a live `@opencode/cli` 2.2.0 (spike, LLD §12 step 0c)
- `session.created` event: `event.data.sessionID`, `event.data.parentID?`, `event.data.location.directory`.
- `ctx.session.list({ limit, cursor, archived?, directory? })` → `{ data: SessionInfo[], cursor: { next?: string | null } }`. Omitting `directory` lists every project. **Absent on OpenCode < 2.2.0** (the desktop-bundled 2.0.28 CLI has no `session.list`). On those runtimes the plugin lists through the background service's HTTP API instead: `GET /api/session?limit&cursor&archived` with Basic `opencode:<password>`, both read from `$XDG_STATE_HOME/opencode/service.json` (default `~/.local/state/opencode/service.json`), same response shape. Verified on 2.0.28: all projects, subagents with `parentID`, paginated.
- `SessionInfo`: `id`, `parentID?`, `projectID`, `model?`, `title?`, `time.{created,updated}`, `location.directory`.
- `ctx.storage`: `get`, `set`, `remove`, `scan({ prefix, after?, limit? })` → `{ entries, next? }`.
- A location's plugin runtime loads when the location is activated (opening a project in the TUI or desktop, or `GET /api/plugin?location[directory]=…`). Creating a session over the HTTP API alone does not activate it.

## Build
`npm run build` runs `tsc -b` (types) then `build.mjs` (esbuild). `dist/index.js` is a single bundle with `@masp/shared` and `zod` inlined; only `@opencode/plugin` and `node:*` stay external. This matters: OpenCode resolves a local plugin's dependencies when loading it, and `@masp/shared` is not on npm, so an unbundled build silently fails to load and takes the location's whole plugin runtime with it.

## Boundaries
- Depends on `@opencode/plugin`, `@masp/shared`, `zod`. Nothing else. Never imports from `packages/mainspace`.
- Talks to MainSpace only via `POST /v1/agents`. Only `127.0.0.1` in Box 1.
- Never stores or logs the agent key (Box 2 adds the key store).
- The only `any` is in `types.ts` at the OpenCode boundary; everything else is typed.
- Does not register for `session.deleted`, `session.idle`, or `session.archived` (later boxes).

## Testing
- Unit tests in `test/`, one per core function, with fake `ctx`, fake client, fake clock. No approval needed; list each in `TESTING.md`.
- Anything that loads this plugin into a real OpenCode is an integration test: propose in `TESTING.md`, wait for approval.

## Do not
- Add tools, prompts, or anything the model sees.
- Add a core function without adding it here and to `TESTING.md`.
