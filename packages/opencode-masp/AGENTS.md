# opencode-masp (OpenCode plugin)

## Purpose
Runs inside OpenCode. Registers every session, subagents included, with MainSpace the moment it is created, and backfills every pre-existing session on start. Nothing else in Box 1: no tools, no prompts, no presence, no key use.

## Layout
- `src/index.ts` — `Plugin.define({ id: "masp", setup })`: wires everything; drain → backfill → subscribe. Not core.
- `src/options.ts` — parses `ctx.options` (`server`, `requestTimeoutMs`). Not core.
- `src/types.ts` — the slice of OpenCode's `Context`, `SessionInfo`, and `session.created` event this plugin depends on. The only place OpenCode shapes are named.
- `src/watcher.ts` — `SessionWatcher`: `ctx.event.subscribe({ types: ["session.created"] })`. Not core; one `for await`.
- `src/filter.ts` — `SessionFilter.acceptsLive`. **Core.**
- `src/builder.ts` — `RegistrationBuilder.build` + `handleFor`. **Core.**
- `src/backfill.ts` — `Backfill.run`. **Core.**
- `src/queue.ts` — `RegistrationQueue.attempt` (+ `enqueue`, `drain`, `stop`). **Core.**
- `src/client.ts` — `MainSpaceClient.register`: one `fetch`. Not core.
- `src/store.ts` — `PluginStore` over `ctx.storage`. Not core.
- `src/log.ts` — `[masp]`-prefixed logger. Not core.

## Core functions (the only unit-test targets)
- `SessionFilter.acceptsLive` → `test/acceptsLive.test.ts`
- `RegistrationBuilder.build` → `test/build.test.ts`
- `RegistrationQueue.attempt` → `test/attempt.test.ts`
- `Backfill.run` → `test/backfillRun.test.ts`

## Unique operations (for the TESTING.md coverage matrix)
live registration on `session.created`; subagent registered with parent present; subagent before parent, later linked; retry after outage with `pending/` surviving reload; backfill of all sessions across projects, oldest first; live event for another location ignored; unload stops timers and stream.

## OpenCode shapes confirmed against `@opencode/plugin` 2.2.0 (spike, LLD §12 step 0c)
- `session.created` event: `event.data.sessionID`, `event.data.parentID?`, `event.data.location.directory`.
- `ctx.session.list({ limit, cursor, archived?, directory? })` → `{ data: SessionInfo[], cursor: { next?: string | null } }`. Omitting `directory` lists every project.
- `SessionInfo`: `id`, `parentID?`, `projectID`, `model?`, `title?`, `time.{created,updated}`, `location.directory`.
- `ctx.storage`: `get`, `set`, `remove`, `scan({ prefix, after?, limit? })` → `{ entries, next? }`.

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
