# adapters/claude-code (the Claude Code hook)

## Purpose
The Claude Code adapter (LLD 04 Part C, LLD 05 Part C). Claude Code has no in-process plugin API; it runs **hooks**, commands it spawns at lifecycle events with the event as JSON on stdin. This workspace builds one single-file script, `hook.js`, run once per event: it registers sessions (`SessionStart`) and subagents (`SubagentStart`), reports text-free activity (`UserPromptSubmit`, `Stop`, `SubagentStop`, `SessionEnd`), reads the title Claude Code wrote into the transcript, injects the MASP identity line and active table as `additionalContext` (Box 2), delivers owner dispatches, room frames and private approval outcomes as `additionalContext` on the sync hooks or by blocking `Stop` within a wake budget (Box 6 Part 1), binds MASP tool calls to the calling session in `PreToolUse`, and, with `--backfill`, registers every session found in `~/.claude/projects/**` transcripts. The 22 model tools reach Claude Code over MCP through the stdio relay (`packages/adapter/src/relay`, default for new installs) or the HTTP transport, not through this script. Shared duties come from `@masp/adapter-core`; only what is Claude Code-specific lives here.

Private build input (workspace name `@masp/host-claude-code`, never published): its bundle ships inside `@kfhfardin/masp-adapter`, whose durable launcher runs it with `MASP_DATA_DIR` and `MASP_SERVER` set.

Native consent: synchronous `PreToolUse` binds MASP MCP inputs to the hook's session/subagent and adds a short-lived session credential. It answers `permissionDecision: "allow"` only for the MASP tools whose command always ends in MASP's own native form (`CONFIRMED_TOOL_NAMES` in `@masp/shared`), so Claude Code's auto mode does not refuse the changed call before that form can appear (LLD 10 D3); it approves nothing in MASP. A tool with no MASP form (say, field_set, describe, ack, the reads) gets the bound input and no decision, so Claude Code's own allow/ask/deny rules apply to it (R2-1). MCP elicitation asks the human inside that thread; absent, cancelled or headless responses stay pending. Never print adapter or owner credentials into model context.

Invitations (I46, platform uniformity): delivered at the next hook with the shared frame; the agent's `masp_subspace_accept` opens the MCP elicitation form. A fully idle session receives it on its next turn (host limit, LLD 10 §9); meanwhile the universal adapter's watcher shows a local desktop notice (LLD 10 §10, I48) that decides nothing.

## Layout
- `src/hook.ts` — read configuration/credentials, drain pending and dispatch stdin or run `--backfill`; exit 0. Outputs context on `SessionStart`/`UserPromptSubmit`, a bounded continuation on `Stop`, or `PreToolUse` identity replacement/denial when binding fails. LLD 13 §7.2: on `PreCompact` it prints the keep-instructions (plain stdout, the summary's instructions) for a MASP Agent, and on a `SessionStart` resume the host reports as cold at or above the Agent's floor it adds one `systemMessage` line for the user, never for the model. Five events are synchronous. Not core.
- `src/types.ts` — the slice of Claude Code's hook input and the `TranscriptSummary`. The only place Claude Code shapes are named.
- `src/dispatch.ts` — `HookDispatcher.handle`: event → register / activity / title discovery / context. An unknown session is registered first on any event. Box 2: the active table is added once per context, on `SessionStart` unless it is a `resume` (`rebuildsContext`), and never again on `UserPromptSubmit` (which reports activity only, never the prompt); after that nothing is added (`nextContext`, `meta.contextMark`), because each copy stays in the conversation, and invitations and waiting secrets arrive as their own dispatch frames; `source: compact` reports `compacted: true` before re-injecting, so the context carries the recovery digest. Box 6 Part 1: pending dispatches for the session are claimed (`POST …/delivered`, once, `claude-code.context`) and appended to the context on both sync hooks; on `Stop`, `wake()` applies `stopDecision` only when a pending dispatch may wake (`wake` not false; LLD 06 Cost rules) and, when it blocks, claims them `claude-code.stop` and returns the framed text as the reason. **Core.**
- `src/wake.ts` — `stopDecision`: pure; never block when `stop_hook_active`, never over `wakeBudget` blocks per session per 10 min (`meta.wakes`), else block with `frameDispatches(pending)`. **Core.**
- `src/pretooluse.ts` — `preToolUseDecision`: pure; the `PreToolUse` answer for a `mcp__masp__*` call given the hook's binding: deny when unbound, `allow` plus the bound input for a tool in `CONFIRMED_TOOL_NAMES`, the bound input and no decision for every other MASP tool, in every permission mode. **Core.**
- `src/transcript.ts` — pure parsing of transcript records: `summarize`, `titleFrom`, `firstTimestampFrom`, `transcriptID`. **Core (`summarize`).**
- `src/scanner.ts` — `scanTranscripts`: walks `projects/`, reads only the head (256 KB) and tail (32 KB) of each file, sessions then subagents, oldest first, incremental by mtime. Not core (real I/O; exercised by the Claude Code harness in `adapters/` and by I19).
- `src/builder.ts` — `ClaudeRequestBuilder`: hook input or transcript summary → `RegisterRequest`. Not core (field mapping, exercised by `handle.test.ts`).
- `src/usage.ts` — LLD 11: `meterEvent` reads the turn's token counts from the session's transcript (a subagent's own file on `SubagentStop`) after the hook's answer has been written, within 3 seconds, printing nothing; `sweepUsage` (`hook --usage-sweep`, run by the watcher every 30 seconds) reads transcripts changed in the last 10 minutes during long turns. Neither writes the Agent record. Not core (real I/O).
- `src/log.ts` — `fileLogger`: warnings and errors to `<data>/claude-code/hook.log`, capped. Not core.

## Core functions (the only unit-test targets)
- `HookDispatcher.handle` → `test/handle.test.ts` (in-memory `AdapterStore`, fake client, injected transcript heads)
- `transcript.summarize` → `test/summarize.test.ts` (plus `titleFrom`, `transcriptID`, pure)
- `usageFromTranscript` (`transcript.ts`, pure) → `test/usageFromTranscript.test.ts`: one sample per request by `message.id`, with `cache_ttl_s` from the request's 5-minute and 1-hour cache writes (LLD 12 §11.1) (Claude Code writes one record per content block with the same usage), `<synthetic>` skipped; with adapter-core's reader over a real file
- `stopDecision` → `test/stopDecision.test.ts`
- `preToolUseDecision` → `test/preToolUseDecision.test.ts`

## Claude Code facts this adapter relies on (official hooks reference and Claude Code 2.1.3xx observations; LLD §8.4–8.5)

- The official SubagentStop reference also covers Claude Code's internal agents, including prompt suggestions/side questions. Such events can have an empty agent_type and no saved child transcript. A registered child relation means the host reported that parent, not necessarily that the conversational model explicitly called its Agent tool. Preserve these records under the normal retention contract.
- Common hook input: `session_id`, `transcript_path`, `cwd`, `hook_event_name`. `SessionStart` adds `source` (`startup|resume|clear|compact|fork`) and optionally `model`, `session_title`. `SubagentStart`/`SubagentStop` add `agent_id`, `agent_type`. No event carries Claude Code's version; the installer detects it from `claude --version`.
- Transcripts: `$CLAUDE_CONFIG_DIR/projects/<cwd-encoded>/<session_id>.jsonl`; subagents at `<session_id>/subagents/agent-<agent_id>.jsonl`; `*.orphaned-*` and `*.superseded-*` are set-aside copies. First `user` record carries `cwd`, `timestamp`, `version`; `assistant.message.model`; `{"type":"ai-title","aiTitle"}` and `{"type":"custom-title","customTitle"}` (a rename wins).
- Claude Code deletes transcripts after `cleanupPeriodDays` (default 30); MASP keeps what it registered.
- The installer configures seven events in `settings.json`, each running the durable launcher's `hook` command: synchronous `SessionStart`, `UserPromptSubmit`, `Stop`, `PreToolUse`; asynchronous `SubagentStart`, `SubagentStop`, `SessionEnd`. PreToolUse ignores non-MASP tools and binds the host's session/subagent, not an identity proposed by the model.
- `UserPromptSubmit` carries `prompt`; only a synchronous hook's `additionalContext` reaches the model. `SessionStart` injection including the roster fetch takes about 150 ms.
- The MCP entry is `mcpServers.masp` in `~/.claude.json` (or `$CLAUDE_CONFIG_DIR/.claude.json`): a stdio entry running the launcher's `relay` command, or `{ type: "http", url: <server>/mcp }` for the HTTP transport. `claude mcp get masp` reports it. Only the relay authenticates its `/mcp` transport, so only the relay can carry native confirmations; a direct HTTP entry can call tools but its confirmations stay pending (Issue #1 hardening, 2026-11-03).
- `Stop` (spike S9): input carries `stop_hook_active`, `last_assistant_message`, `permission_mode`, `prompt_id`; printing `{"decision":"block","reason":…}` makes Claude continue the turn with the reason verbatim as its input; the follow-up `Stop` has `stop_hook_active: true`.

## State (under `$MASP_DATA_DIR/claude-code/`, default `~/.masp/claude-code/`)
`FileStore` files (`agents/<id>.json` with per-session metadata, the old shared `agents.json` still read, `pending/*.json`, `activity.json`), `usage/<id>.json` (the local usage cursor hint) plus `meta.json`, origin-bound `auth.json`, `backfill.json` and `hook.log`. `MASP_SERVER` overrides `meta.server`; the credential origin must match. Session tokens are short-lived call credentials, not native approval decisions.

## Build
`npm run build` runs `tsc -b` then `build.mjs` (esbuild): `dist/hook.js`, one file, no dependencies, `node:*` external. `packages/adapter/build.mjs` copies it to `dist/adapters/claude-code/` of `@kfhfardin/masp-adapter`; the installer stages it in the durable runtime.

## Boundaries
- Depends on `@masp/adapter-core`, `@masp/shared`, `zod`, node builtins. Nothing else. Never imports from `packages/mainspace` or another adapter.
- The hook uses registration/activity, roster, dispatch delivery and `/v1/auth/session` through adapter-core. The host's MCP client executes model tools separately against `/mcp`.
- Reads transcripts only for `cwd`, timestamps, version, model, title records and (LLD 11) the token counts of assistant records; never sends message content or prompt text. Usage is read only after the hook's answer is written and on no event whose output reaches the model; `meta.usage.enabled: false` turns it off. A leftover `roster.shareWork` setting in `meta.json` is ignored.
- Exit code is always 0. Only documented hook JSON reaches stdout. `Stop` continuation is bounded; an identity-binding failure denies the affected MASP tool through PreToolUse rather than impersonating a thread. No stdin human prompting, no adapter/owner credential in model context, and no idle-session wake process.
- Never stores or logs the agent key.

## Testing
- Unit tests in `test/`, one per core function above. No approval needed; list each in `TESTING.md`.
- Anything that runs the built `hook.js` is an integration test, driven through `test-integration/harness/claude-code.ts` (documented payloads, synthetic transcripts, no Anthropic account): propose in `TESTING.md`, wait for approval. Adapter-facing features are proved by the shared `test-integration/adapters/` tests on all three harnesses; `test-integration/claude-code/` only adds Claude-specific detail.

## Do not
- Print anything to stdout beyond documented hook output: context on `SessionStart` / `UserPromptSubmit`, the bounded `Stop` decision, and the `PreToolUse` identity replacement or denial when identity cannot be bound. PreToolUse does not approve participation. Never block `Stop` outside `stopDecision`.
- Re-implement anything `@masp/adapter-core` provides.
- Add a core function without adding it here and to `TESTING.md`.
