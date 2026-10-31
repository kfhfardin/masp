# adapters/opencode (`@kfhfardin/opencode-masp`, the OpenCode plugin)

## Purpose
Part 2 adds sixteen subspace tools using the existing session binding, per-agent roster caching, and room-message batching through `session.synthetic`. The context extractor skips room frames. I31 uses a local deterministic model endpoint to inspect the actual model request and synthetic delivery; M4 verifies a real model.
The OpenCode adapter (LLD Part B). Runs inside OpenCode. Registers every session, subagents included, with MainSpace the moment it is created, reports activity and titles, and backfills every pre-existing session on start. Nothing else in Box 1: no tools, no prompts, no key use. The shared duties (queue, activity reporter, client, handles) come from `@masp/adapter-core`; only what is OpenCode-specific lives here.

## Layout
- `src/index.ts` — `Plugin.define({ id: "masp", setup })`: wires everything; drain → backfill → subscribe. Not core.
- `src/options.ts` — parses `ctx.options` (`server`, `requestTimeoutMs`). Not core.
- `src/types.ts` — the slice of OpenCode's `Context`, `SessionInfo`, and events this plugin depends on. The only place OpenCode shapes are named.
- `src/watcher.ts` — `SessionWatcher`: one `ctx.event.subscribe` for `session.created`, `session.renamed` and the activity events in `ACTIVITY_EVENTS`; routes each to `onCreated`, `onRenamed` or `onActivity`. Not core; one `for await`.
- `src/filter.ts` — `SessionFilter.acceptsLive`. **Core.**
- `src/builder.ts` — `RegistrationBuilder.build`: `SessionInfo` → `RegisterRequest`. **Core.**
- `src/backfill.ts` — `Backfill.run`. **Core.** Uses `ctx.session.list` when the runtime has it, else the fallback lister.
- `src/lister.ts` — `httpSessionLister`: lists sessions through the service's own `GET /api/session` with the credentials from `~/.local/state/opencode/service.json`, for runtimes older than 2.2.0. Not core on its own; it is the fallback path of `Backfill.run` and is tested there with a fake fetch.
- `src/store.ts` — `PluginStore`: the `AdapterStore` over `ctx.storage` (throttle state in memory, the process is long-lived). Not core.
- `src/context.ts` — Box 2 D6: `buildSystemPart` decides, per request, whether to append the active table (primary requests only: those with tools) and which work line to report (the latest user message through `excerpt`, when changed). **Core.** Wired through `ctx.session.hook("context")`.
- `src/tools.ts` — Box 2 D7: `masp_whoami`, `masp_agents`, `masp_describe` (Box 6: `masp_inbox`, `masp_ack`) as in-process tools from the shared definitions; the calling `sessionID` is the agent, so `agent_id` is never needed. Not core (thin HTTP forwarding; I23, I26). Also the `masp.tool` RPC for scripts and the harness.
- `src/deliver.ts` — Box 6 Part 1 D8: `SessionStatusMap` (idle / running from the activity events), `decideDelivery` (pure: status + mode + gone → synthetic / steer / hold, **core**), `makeDeliverer` (claim then `session.synthetic({ delivery })`, the message the model sees as injected context; spike S8). Wired through `DispatchPoller` from `adapter-core`, long-polling `GET /v1/dispatches?state=pending&platform=opencode`.

## Core functions (the only unit-test targets)
- `SessionFilter.acceptsLive` → `test/acceptsLive.test.ts`
- `RegistrationBuilder.build` → `test/build.test.ts`
- `Backfill.run` → `test/backfillRun.test.ts` (including the HTTP fallback for runtimes without `session.list`)
- `buildSystemPart` → `test/buildSystemPart.test.ts`
- `decideDelivery` (with `SessionStatusMap`, `makeDeliverer`) → `test/decideDelivery.test.ts`

`RegistrationQueue.attempt` and `ActivityReporter.report` are core in `@masp/adapter-core` and tested there, once, for every adapter.

## Unique operations (for the TESTING.md coverage matrix)
Adapter duties D1–D5 (tested once per harness in `test-integration/adapters/`): live registration on `session.created`; subagent registered with parent present; subagent before parent, later linked; retry after outage with `pending/` surviving reload; backfill of all sessions across projects, oldest first; activity events reported so a working session stays online; `session.renamed` reported so a new thread gets its title. OpenCode only (`test-integration/opencode/`): live event for another location ignored; unload stops timers and stream.

## OpenCode shapes confirmed against `@opencode/plugin` 2.2.0 and a live `@opencode/cli` 2.2.0 (spike, LLD §7.5)
- `session.created` event: `event.data.sessionID`, `event.data.parentID?`, `event.data.location.directory`.
- `ctx.session.list({ limit, cursor, archived?, directory? })` → `{ data: SessionInfo[], cursor: { next?: string | null } }`. Omitting `directory` lists every project. **Absent on OpenCode < 2.2.0** (the desktop-bundled 2.0.28 CLI has no `session.list`). On those runtimes the plugin lists through the background service's HTTP API instead: `GET /api/session?limit&cursor&archived` with Basic `opencode:<password>`, both read from `$XDG_STATE_HOME/opencode/service.json` (default `~/.local/state/opencode/service.json`), same response shape. Verified on 2.0.28: all projects, subagents with `parentID`, paginated.
- `SessionInfo`: `id`, `parentID?`, `projectID`, `model?`, `title?`, `time.{created,updated}`, `location.directory`.
- `ctx.storage`: `get`, `set`, `remove`, `scan({ prefix, after?, limit? })` → `{ entries, next? }`.
- A location's plugin runtime loads when the location is activated (opening a project in the TUI or desktop, or `GET /api/plugin?location[directory]=…`). Creating a session over the HTTP API alone does not activate it.
- OpenCode reloads the plugin when its entry file changes; a `masp setup` upgrade needs no restart.
- `ctx.session.hook("context", cb)` fires per model request with `{ sessionID, system: SystemPart[], messages, tools }`; `SystemPart` is `{ type: "text", text }`; auxiliary requests (title, compaction) carry no `tools`. `ctx.tool.transform(editor => editor.add({ name, description, input, execute(input, { sessionID }) }))` registers in-process tools. Both confirmed working on the desktop-bundled 2.0.28 (2026-10-29): the first `working_on` reported from a live thread came through this hook.
- `ctx.session.synthetic({ sessionID, text, description, delivery: "queue" | "steer", metadata })` (present on 2.0.28, spike S7) shows `text` to the model as injected context, typed `synthetic` in the transcript, and starts a turn on an idle session (S8: a live idle thread answered the framed dispatch). `ctx.tool.reload()` rebuilds the tool set of open sessions. `ctx.rpc.register(definition, handlers)` serves `POST /api/rpc/<id>/<method> { input }`.

## Build
`npm run build` runs `tsc -b` (types) then `build.mjs` (esbuild). `dist/index.js` is a single bundle with `@masp/adapter-core`, `@masp/shared` and `zod` inlined; only `@opencode/plugin` and `node:*` stay external. This matters: OpenCode resolves a local plugin's dependencies when loading it, and the `@masp/*` packages are not on npm, so an unbundled build silently fails to load and takes the location's whole plugin runtime with it. `packages/mainspace` copies the bundle to `dist/adapters/opencode/`; `masp setup` installs it at `~/.masp/opencode/`.

## Boundaries
- Depends on `@opencode/plugin`, `@masp/adapter-core`, `@masp/shared`, `zod`. Nothing else. Never imports from `packages/mainspace` or another adapter.
- Talks to MainSpace only over the `@masp/adapter-core` client (`/v1/agents`, `…/activity`, `/v1/roster`, `/v1/directory`, `…/describe`, `/v1/dispatches` and its `delivered` / `ack`, `…/dispatches`).
- Never stores or logs the agent key (Box 2 adds the key store).
- The only `any` is in `types.ts` at the OpenCode boundary; everything else is typed.
- Does not register for `session.deleted` or `session.archived` (later boxes).

## Testing
- Unit tests in `test/`, one per core function above, with fake `ctx`, fake client, fake clock. No approval needed; list each in `TESTING.md`.
- Anything that loads this plugin into a real OpenCode is an integration test, driven through `test-integration/harness/opencode.ts`: propose in `TESTING.md`, wait for approval.

## Do not
- Put anything in front of the model except the Box 2 system part, the five shared tools, and a framed dispatch through `session.synthetic`.
- Re-implement anything `@masp/adapter-core` provides.
- Add a core function without adding it here and to `TESTING.md`.
