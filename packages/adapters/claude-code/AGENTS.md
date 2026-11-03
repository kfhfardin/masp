# adapters/claude-code (`@kfhfardin/claude-code-masp`, the Claude Code hook)

## Purpose

LLD 08 makes this a private build input to `@kfhfardin/masp-adapter`. Its durable launcher supplies MASP_DATA_DIR and MASP_SERVER. The default new-install stdio relay lives in `packages/adapter/src/relay` and cannot manufacture native consent. I39 and separate M6 human acceptance passed; migrated legacy tool scenarios also use the relay.
Requests per-Agent roster context and delivers owner work, room frames and private approval outcomes through the host's active hooks. MainSpace exposes 22 MCP tools. I31/I34/I35 verify the built hook/MCP harness; M4/M5 verify real Claude interaction.
The Claude Code adapter (LLD 04 Part C, LLD 05 Part C). Claude Code has no in-process plugin API; it runs **hooks**, shell commands it spawns at lifecycle events with the event as JSON on stdin. This package is one single-file script, `hook.js`, that Claude Code spawns once per event: it registers sessions (`SessionStart`) and subagents (`SubagentStart`), reports activity and the work line (`UserPromptSubmit`, `Stop`, `SubagentStop`, `SessionEnd`), reads the title Claude Code wrote into the transcript, injects the MASP identity line and the active table as `additionalContext` (Box 2), delivers dispatches from the Principal as `additionalContext` on the sync hooks or by blocking `Stop` within a wake budget (Box 6 Part 1), and, with `--backfill`, registers every session in `~/.claude/projects/**` transcripts. The discovery tools reach Claude Code over MCP (`masp setup` runs `claude mcp add`), not through this script. The shared duties come from `@masp/adapter-core`; only what is Claude Code-specific lives here.

## Layout
- Consent revision: synchronous `PreToolUse` binds MASP MCP inputs to the hook's session/subagent and adds a short-lived session credential. It does not approve anything. MCP elicitation asks the human inside that thread; absent/cancelled/headless responses remain pending. Never print adapter or owner credentials into model context. I34 covers the built hook and MCP client harness; M5 separately checks the real interactive Claude UI.
- `src/hook.ts` — read configuration/credentials, drain pending and dispatch stdin or run `--backfill`; exit 0. Outputs context on `SessionStart`/`UserPromptSubmit`, a bounded continuation on `Stop`, or `PreToolUse` identity replacement/denial when binding fails. Four events are synchronous. Not core.
- `src/types.ts` — the slice of Claude Code's hook input and the `TranscriptSummary`. The only place Claude Code shapes are named.
- `src/dispatch.ts` — `HookDispatcher.handle`: event → register / activity / title discovery / context. An unknown session is registered first on any event. Box 2: `SessionStart` returns the active table (always); `UserPromptSubmit` reports activity only, never the prompt (LLD 09 §16), and returns the table only when its etag changed since the last injection (`meta.rosterEtag`); `source: compact` reports `compacted: true` before re-injecting, so the context carries the recovery digest. Box 6 Part 1: pending dispatches for the session are claimed (`POST …/delivered`, once, `claude-code.context`) and appended to the context on both sync hooks; on `Stop`, `wake()` applies `stopDecision` and, when it blocks, claims them `claude-code.stop` and returns the framed text as the reason. **Core.**
- `src/wake.ts` — `stopDecision`: pure; never block when `stop_hook_active`, never over `wakeBudget` blocks per session per 10 min (`meta.wakes`), else block with `frameDispatches(pending)`. **Core.**
- `src/transcript.ts` — pure parsing of transcript records: `summarize`, `titleFrom`, `firstTimestampFrom`, `transcriptID`. **Core (`summarize`).**
- `src/scanner.ts` — `scanTranscripts`: walks `projects/`, reads only the head (256 KB) and tail (32 KB) of each file, sessions then subagents, oldest first, incremental by mtime. Not core (real I/O; exercised by the Claude Code harness in `adapters/` and by I19).
- `src/builder.ts` — `ClaudeRequestBuilder`: hook input or transcript summary → `RegisterRequest`. Not core (field mapping, exercised by `handle.test.ts`).
- `src/log.ts` — `fileLogger`: warnings and errors to `~/.masp/claude-code/hook.log`, capped. Not core.

Invitations (I46, platform uniformity): delivered at the next hook with the shared frame; the agent's `masp_subspace_accept` opens the MCP elicitation form. A fully idle session receives it on its next turn (host limit).

## Core functions (the only unit-test targets)
- `HookDispatcher.handle` → `test/handle.test.ts` (in-memory `AdapterStore`, fake client, injected transcript heads)
- `transcript.summarize` → `test/summarize.test.ts` (plus `titleFrom`, `transcriptID`, pure)
- `stopDecision` → `test/stopDecision.test.ts`

## Claude Code facts this adapter relies on (verified 2026-10-29 on Claude Code 2.1.308 and the official hooks reference; LLD §8.4–8.5)

- The official SubagentStop reference also covers Claude Code's internal agents, including prompt suggestions/side questions. Such events can have an empty agent_type and no saved child transcript. A registered child relation means the host reported that parent, not necessarily that the conversational model explicitly called its Agent tool. M6 observed this on 2.1.316; preserve these records under the normal retention contract.
- Common hook input: `session_id`, `transcript_path`, `cwd`, `hook_event_name`. `SessionStart` adds `source` (`startup|resume|clear|compact|fork`) and optionally `model`, `session_title`. `SubagentStart`/`SubagentStop` add `agent_id`, `agent_type`. No event carries Claude Code's version: `masp setup` records `claude --version` in `meta.json`.
- Transcripts: `$CLAUDE_CONFIG_DIR/projects/<cwd-encoded>/<session_id>.jsonl`; subagents at `<session_id>/subagents/agent-<agent_id>.jsonl`; `*.orphaned-*` and `*.superseded-*` are set-aside copies. First `user` record carries `cwd`, `timestamp`, `version`; `assistant.message.model`; `{"type":"ai-title","aiTitle"}` and `{"type":"custom-title","customTitle"}` (a rename wins).
- Claude Code deletes transcripts after `cleanupPeriodDays` (default 30); MASP keeps what it registered.
- Setup configures seven events: synchronous `SessionStart`, `UserPromptSubmit`, `Stop`, `PreToolUse`; asynchronous `SubagentStart`, `SubagentStop`, `SessionEnd`. PreToolUse ignores non-MASP tools and binds the host's session/subagent, not an identity proposed by the model.
- `UserPromptSubmit` carries `prompt`; only a synchronous hook's `additionalContext` reaches the model. Verified on 2.1.312 (2026-10-29): `SessionStart` injection in ~150 ms including the roster fetch.
- The MCP entry: `claude mcp add --transport http --scope user masp <server>/mcp`; `claude mcp get masp` reports it.
- `Stop` (verified 2.1.312, spike S9): input carries `stop_hook_active`, `last_assistant_message`, `permission_mode`, `prompt_id`; printing `{"decision":"block","reason":…}` makes Claude continue the turn with the reason verbatim as its input; the follow-up `Stop` has `stop_hook_active: true`.

## State (all under `~/.masp/claude-code/`, or `$MASP_DATA_DIR/claude-code/`)
`FileStore` files (`agents.json` with per-session metadata, `pending/*.json`, `activity.json`) plus `meta.json`, origin-bound `auth.json`, `backfill.json` and `hook.log`. `MASP_SERVER` overrides `meta.server`; the credential origin must match. Session tokens are short-lived call credentials, not native approval decisions.

## Build
`npm run build` runs `tsc -b` then `build.mjs` (esbuild): `dist/hook.js`, one file, no dependencies, `node:*` external. `packages/mainspace` copies it to `dist/adapters/claude-code/hook.js`; `masp setup` installs it at `~/.masp/claude-code/hook.js`.

## Boundaries
- Depends on `@masp/adapter-core`, `@masp/shared`, `zod`, node builtins. Nothing else. Never imports from `packages/mainspace` or another adapter.
- The hook uses registration/activity, roster, dispatch delivery and `/v1/auth/session` through adapter-core. The host's MCP client executes model tools separately against `/mcp`.
- Reads transcripts only for `cwd`, timestamps, version, model and title records; never sends message content or prompt text. The retired `roster.shareWork` setting is ignored.
- Exit code is always 0. Only documented hook JSON reaches stdout. `Stop` continuation is bounded; an identity-binding failure denies the affected MASP tool through PreToolUse rather than impersonating a thread. No stdin human prompting, no adapter/owner credential in model context, and no idle-session wake process.
- Never stores or logs the agent key.

## Testing
- Unit tests in `test/`, one per core function above. No approval needed; list each in `TESTING.md`.
- Anything that runs the built `hook.js` is an integration test, driven through `test-integration/harness/claude-code.ts` (documented payloads, synthetic transcripts, no Anthropic account): propose in `TESTING.md`, wait for approval.

## Do not
- Print anything to stdout beyond documented hook output: context on `SessionStart` / `UserPromptSubmit`, the bounded `Stop` decision, and the approved consent revision's `PreToolUse` identity replacement or denial when identity cannot be bound. PreToolUse does not approve participation. Never block `Stop` outside `stopDecision`.
- Re-implement anything `@masp/adapter-core` provides.
- Add a core function without adding it here and to `TESTING.md`.
