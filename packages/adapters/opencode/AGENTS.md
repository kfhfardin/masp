# adapters/opencode (the OpenCode plugin)

## Purpose
The in-process OpenCode adapter: registration/backfill, activity, per-Agent context, the 25 tools, native participation confirmation and room/owner/approval-outcome delivery through `session.synthetic`. Shared mechanics come from `@masp/adapter-core`; host APIs stay here.

Private build input (workspace name `@masp/host-opencode`, never published): its bundle ships inside `@kfhfardin/masp-adapter`, which installs it and passes an explicit `dataDir` option so credentials bind to the selected local installation without changing the host process environment.

## Layout
- `src/index.ts` — `Plugin.define({ id: "masp", setup })`: wires everything; drain → backfill → subscribe. Not core.
- `src/options.ts` — parses `ctx.options` (`server`, optional absolute installer `dataDir`, `requestTimeoutMs`). Not core.
- `src/types.ts` — the slice of OpenCode's `Context`, `SessionInfo`, and events this plugin depends on. The only place OpenCode shapes are named.
- `src/watcher.ts` — `SessionWatcher`: one `ctx.event.subscribe` for `session.created`, `session.renamed`, `session.compaction.ended` and the activity events in `ACTIVITY_EVENTS`; routes each to `onCreated`, `onRenamed`, `onCompacted` or `onActivity`, and step and compaction ends also to `onUsage` (LLD 11). Not core; one `for await`.
- `src/filter.ts` — `SessionFilter.acceptsLive`. **Core.**
- `src/builder.ts` — `RegistrationBuilder.build`: `SessionInfo` → `RegisterRequest`. **Core.**
- `src/backfill.ts` — `Backfill.run`. **Core.** Uses `ctx.session.list` when the runtime has it, else the fallback lister.
- `src/lister.ts` — `httpSessionLister`: lists sessions through the service's own `GET /api/session` with the credentials from `~/.local/state/opencode/service.json`, for runtimes older than 2.2.0. Not core on its own; it is the fallback path of `Backfill.run` and is tested there with a fake fetch.
- `src/store.ts` — `PluginStore`: the `AdapterStore` over `ctx.storage` (throttle state in memory, the process is long-lived). Not core.
- `src/context.ts` — `repeatAnchor` puts the stored context block back on the user turn that first carried it, idempotently. OpenCode 2.2.0 builds its compaction request and a `session.generate` request **without the `context` hook** (observed 2026-11-19: the request was the conversation minus the MASP block, so the provider cache missed from the first user turn); `index.ts` therefore registers `repeatAnchor` on the `compaction` and `generate` session hooks, which render and store nothing. Box 2 D6: `buildSystemPart` decides whether a primary request (one with tools) carries the active table. `index.ts` adds the rendered text to the user turn the session is on (first primary request, again after a compaction) and puts the same text on that same turn in every later request, so a request only ever grows at the tail and the cache holds. Never the system prompt, which leads every request. `appendText` edits the request's own copy of the message. Nothing from user messages is reported. **Core.** Wired through `ctx.session.hook("context")`. After `session.compaction.ended` the plugin reports `compacted: true` and forces the next primary request's table refetch so it carries the recovery digest (I45, M10). The stored anchor is exactly the text sent, digest included, so later requests of that context repeat it byte for byte and the model keeps the digest, as on Claude Code and Codex. `maxLines` defaults to 10 and `renderContext` shows at most 25, the same cap as every host. Tool results are compact JSON, never indented.
- `src/tools.ts` — the 25 in-process tools (LLD 15 adds `masp_tool_find`, `masp_tool_call` and `masp_tool_share`, through `MainSpaceClient.connectorTool`; a share reads the variables MainSpace names from OpenCode's own process environment) plus `masp.tool` RPC. The calling session supplies identity; models do not select an arbitrary Agent. Thin HTTP forwarding delegates pending confirmations to `consent.ts`. `masp_approval_status {}` resolves the caller's latest pending proposal.
- `src/consent.ts` — `confirmParticipation`: forced-ask native permission with a readable preview; the private decision request collects its result and consumes the outcome notice. Automatic invitation handling and explicit acceptance share a pending ask keyed by host/session/Agent/approval; secret operations are never coalesced. An aborted delivery lifetime cannot report a decision. The user never needs to copy an approval ID.
- `src/deliver.ts` — Box 6 Part 1 D8: `SessionStatusMap` (idle / running from the activity events), `decideDelivery` (pure: status + mode + gone + what the dispatch is → synthetic / steer / hold, **core**; a `wake: false` dispatch other than an invitation (LLD 14 §4.1: an invitation reaches the Agent so it can join or decline), a spent `WakeBudget` (3 started turns per session per 10 minutes) and a room message for a session idle longer than `IDLE_HOLD_MS` are held and join the session's next turn, LLD 06 Cost rules; LLD 12: `IDLE_HOLD_MS` applies only when MainSpace sent no `cache` mark, and a `Coalescer` holds a room message that would start a turn for `dispatch.coalesceMs` (default 15 s) so a burst is one turn), `makeDeliverer` (claim then `session.synthetic({ delivery })`, the message the model sees as injected context; spike S8). Wired through `DispatchPoller` from `adapter-core`, long-polling `GET /v1/dispatches?state=pending&platform=opencode`. A continuous room's messages are not grouped by the 15-second coalescing: MainSpace collects them itself (LLD 14 §13.8 rule 3). A wake for a Port's work order (a notice whose `ref` starts `port_` and that may wake) is outside `WakeBudget`: MainSpace's loop guard alone bounds it (LLD 16 §19.6).

Invitations (I43, I46, I48): joining needs no confirmation (LLD 14 §4.8, owner 2026-11-23), so the plugin delivers an invitation like any dispatch, framed with its provenance, and the Agent joins or declines with its own call. The plugin no longer accepts an invitation by itself. The universal adapter's watcher still shows the same local desktop notice as on the other hosts (LLD 10 §10), which decides nothing. `confirmParticipation` now serves the secret tools only.

LLD 14 §13.4: in the `prompt` hook, a prompt that is exactly `approved` (`parseRoomApproval`) calls `continueRooms` for the session's Agent; the prompt stays as typed and, when rooms continued, the `[MASP]` line is added after it (I73).

## Token usage (LLD 11)
`src/usage.ts`: `usageFromEvent` (**core**, `test/usageFromEvent.test.ts`) turns `session.step.ended` and `session.compaction.ended` into a sample (OpenCode reports input without the cache and output without reasoning; its cost is ignored) with the event's durable sequence as cursor; `UsageSender` (not core) keeps each session's samples and sends them when the session goes idle or every 30 seconds, never from a request path. The watcher passes those events to it; nothing is added to any request. Plugin option `usage.enabled` (default true).

## Core functions (the only unit-test targets)
- `confirmParticipation` → `test/confirmParticipation.test.ts`: prompt through `permission.assert` in the exact calling session, with a forced-ask `masp.consent` evaluate hook. Only after it resolves does the private adapter report approval. No host prompt means pending; reject propagates. I34 verifies the real permission API, wildcard grants and independent children; M5 verifies the human UI.
- `SessionFilter.acceptsLive` → `test/acceptsLive.test.ts`
- `RegistrationBuilder.build` → `test/build.test.ts`
- `Backfill.run` → `test/backfillRun.test.ts` (including the HTTP fallback for runtimes without `session.list`)
- `usageFromEvent` (`src/usage.ts`) → `test/usageFromEvent.test.ts`
- `IdleController` (`src/idle.ts`, with `checkpointCode`) → `test/idleController.test.ts`: LLD 13 §6, runs `idlePlan` for a session whose turn ended (after its usage was reported): the keep-alive and the close-out through `session.synthetic`, the compaction through `session.compact` only after the Agent replied `saved` and its self-space shows `task`, `state` and `next` written during the checkpoint (read with `masp_subspace_read`), `session.interrupt` for a MASP turn the user overtakes or one that calls a tool it may not; a Code Mode `execute` in a checkpoint is allowed only when its code calls nothing but `tools.masp.masp_field_set` and `tools.masp.masp_subspace_say`. It sees the session's events through the watcher (`onEvent`, with `session.tool.input.started`, `session.tool.input.ended` and `session.text.ended`) and marks the requests of its turns `keepalive` or `closeout`. A plugin restart drops a pending plan (the next turn's end plans again); nothing is planned after a close-out until the user's next turn. Proved on the real host by I62–I64.
- `buildSystemPart` → `test/buildSystemPart.test.ts`
- `decideDelivery` (with `SessionStatusMap`, `makeDeliverer`, `makeBatchDeliverer`) → `test/decideDelivery.test.ts`: an invitation delivered once and no join started by the plugin, claim deduplication, exact recipient routing, location ownership and unload guards.

`RegistrationQueue.attempt` and `ActivityReporter.report` are core in `@masp/adapter-core` and tested there, once, for every adapter.

## Unique operations (for the TESTING.md coverage matrix)
Adapter duties D1–D5 (tested once per harness in `test-integration/adapters/`): live registration on `session.created`; subagent registered with parent present; subagent before parent, later linked; retry after outage with `pending/` surviving reload; backfill of all sessions across projects, oldest first; activity events reported so a working session stays online; `session.renamed` reported so a new thread gets its title. OpenCode only (`test-integration/opencode/`): live event for another location ignored; unload stops timers and stream.

## OpenCode host shapes (LLD 04 §7)

Observed on `@opencode/plugin`/CLI 2.2.0 and the desktop-bundled 2.0.28 CLI. Native confirmation is covered separately by I34/M5; do not infer every feature's compatibility from backfill support.
- `session.created` event: `event.data.sessionID`, `event.data.parentID?`, `event.data.location.directory`.
- `ctx.session.list({ limit, cursor, archived?, directory? })` → `{ data: SessionInfo[], cursor: { next?: string | null } }`. Omitting `directory` lists every project. **Absent on OpenCode < 2.2.0** (the desktop-bundled 2.0.28 CLI has no `session.list`). On those runtimes the plugin lists through the background service's HTTP API instead: `GET /api/session?limit&cursor&archived` with Basic `opencode:<password>`, both read from `$XDG_STATE_HOME/opencode/service.json` (default `~/.local/state/opencode/service.json`), same response shape. The fallback returns all projects, subagents with `parentID`, paginated.
- `SessionInfo`: `id`, `parentID?`, `projectID`, `model?`, `title?`, `time.{created,updated}`, `location.directory`.
- `ctx.storage`: `get`, `set`, `remove`, `scan({ prefix, after?, limit? })` → `{ entries, next? }`.
- A location's plugin runtime loads when the location is activated (opening a project in the TUI or desktop, or `GET /api/plugin?location[directory]=…`). Creating a session over the HTTP API alone does not activate it.
- OpenCode reloads the plugin when its entry file changes; an adapter upgrade needs no restart.
- `ctx.session.hook("context", cb)` fires per model request with `{ sessionID, system: SystemPart[], messages, tools }`; `SystemPart` is `{ type: "text", text }`; auxiliary requests (title, compaction) carry no `tools`. `ctx.tool.transform(editor => editor.add({ name, description, input, execute(input, { sessionID }) }))` registers in-process tools. Both work on the desktop-bundled 2.0.28.
- A turn ends with `session.execution.succeeded`, `.failed` or `.interrupted`; 2.2.0 sends no `session.idle` after it (LLD 13, I62). `session.tool.input.started` carries the tool's `id` and `name`, `session.tool.input.ended` its `id` and the complete input `text`. `ctx.session.compact({ sessionID })` returns once the compaction has started; `ctx.session.interrupt({ sessionID, resume? })` stops the running turn (`resume` lets a queued prompt run).
- Code Mode (2.2.0): plugin tools, MASP's 22 among them, are not offered to the model directly; it calls them through the `execute` tool with code such as `await tools.masp.masp_field_set({…})` (observed in I63). The plugin's handlers run unchanged; only what the model calls, and what tool events name, differ.
- `ctx.session.synthetic({ sessionID, text, description, delivery: "queue" | "steer", metadata })` (present on 2.0.28, spike S7) shows `text` to the model as injected context, typed `synthetic` in the transcript, and starts a turn on an idle session (S8). `ctx.tool.reload()` rebuilds the tool set of open sessions. `ctx.rpc.register(definition, handlers)` serves `POST /api/rpc/<id>/<method> { input }`.

## Build
`npm run build` runs `tsc -b` (types) then `build.mjs` (esbuild). `dist/index.js` is a single bundle with `@masp/adapter-core`, `@masp/shared` and `zod` inlined; only `@opencode/plugin` and `node:*` stay external. This matters: OpenCode resolves a local plugin's dependencies when loading it, and the `@masp/*` packages are not on npm, so an unbundled build silently fails to load and takes the location's whole plugin runtime with it. `packages/adapter/build.mjs` copies the bundle to `dist/adapters/opencode/` of `@kfhfardin/masp-adapter`, whose installer stages it in the durable runtime and references it from `opencode.jsonc`.

## Boundaries
- Depends on `@opencode/plugin`, `@masp/adapter-core`, `@masp/shared`, `zod`. Nothing else. Never imports from `packages/mainspace` or another adapter.
- Talks to MainSpace only through adapter-core's authenticated HTTP client, including SubSpace and approval routes.
- Never stores/logs the registration agent key or exposes the private platform credential in model inputs/results. The platform credential comes from the installed origin-bound `auth.json`.
- Keep host shapes in `types.ts`; retain strict typing and the repository's boundary rules.
- Does not subscribe to `session.deleted` or `session.archived`; domain records are never deleted.

## Testing
- Unit tests in `test/`, one per core function above, with fake `ctx`, fake client, fake clock. No approval needed; list each in `TESTING.md`.
- Anything that loads this plugin into a real OpenCode is an integration test, driven through `test-integration/harness/opencode.ts`: propose in `TESTING.md`, wait for approval. Adapter-facing features are proved by the shared `test-integration/adapters/` tests on all three harnesses; `test-integration/opencode/` only adds OpenCode-specific detail.

## Do not
- Inject unframed peer content or treat approval-result notices as fresh user instructions. Supported model-facing surfaces are roster context, the 22 tools and provenance-framed dispatches.
- Re-implement anything `@masp/adapter-core` provides.
- Add a core function without adding it here and to `TESTING.md`.

## LLD 16

- `index.ts`: inside a Port session (`MASP_PORT_SESSION`, started by the worker with `opencode run --standalone`) the plugin is in Port mode: no registration, no context, no dispatch, no reports; the MASP tools act as the thread named in `MASP_PORT_AGENT` under the key in `MASP_PORT_KEY`; the permission hook allows only MASP and read actions. A session titled `MASP port` is never registered. In the prompt hook, what its Port owes the thread and that starts no turn (the digest, a held work order) is appended after the user's words and claimed, so it reaches the thread at its own next prompt as on Claude Code and Codex, and stays in that message for every later request.
- `steps.ts`: `stepFrom` (**core**, `test/stepFrom.test.ts`) and `StepSender`: each tool call, the text the model writes, the turn's start and end, from the host's events, sent in batches. Under Code Mode every tool call is one `execute`: the step's target is the start of its code.
- `port.ts`: `portAllows` (**core**, `test/portAllows.test.ts`): what a Port session may do (LLD 16 §7.11): the MASP tools and reads inside the thread's directory. The plugin ends a Port session it cannot confine (no permission hook).
- `deliver.ts`: a dispatch its Agent's Port has (`port: true`) is held, also an invitation, and is not steered into a running turn.
- Host limit: OpenCode reports no session end to a plugin, so MainSpace never learns that an OpenCode session is closed. With OpenCode not running, a work order waits until it is opened again; the resume (`opencode run --session`) is exercised only by I99, where the test reports the end.
