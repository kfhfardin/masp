# adapters/claude-code (`@kfhfardin/claude-code-masp`, the Claude Code hook)

## Purpose
Part 2 requests the roster with the session's agent ID so room membership and invitations reach only that session. Existing context/Stop delivery uses shared room framing; the sixteen tools remain on MainSpace's MCP endpoint. I31 verifies the built hook and MCP flow; M4 verifies a real Claude session.
The Claude Code adapter (LLD 04 Part C, LLD 05 Part C). Claude Code has no in-process plugin API; it runs **hooks**, shell commands it spawns at lifecycle events with the event as JSON on stdin. This package is one single-file script, `hook.js`, that Claude Code spawns once per event: it registers sessions (`SessionStart`) and subagents (`SubagentStart`), reports activity and the work line (`UserPromptSubmit`, `Stop`, `SubagentStop`, `SessionEnd`), reads the title Claude Code wrote into the transcript, injects the MASP identity line and the active table as `additionalContext` (Box 2), delivers dispatches from the Principal as `additionalContext` on the sync hooks or by blocking `Stop` within a wake budget (Box 6 Part 1), and, with `--backfill`, registers every session in `~/.claude/projects/**` transcripts. The discovery tools reach Claude Code over MCP (`masp setup` runs `claude mcp add`), not through this script. The shared duties come from `@masp/adapter-core`; only what is Claude Code-specific lives here.

## Layout
- `src/hook.ts` — entry: read `meta.json`, drain pending, then dispatch stdin or run `--backfill`; always exit 0. The only stdout it ever writes is the documented `{"hookSpecificOutput":{"hookEventName","additionalContext"}}` JSON on `SessionStart` and `UserPromptSubmit`, and `{"decision":"block","reason"}` on `Stop` (the three hooks setup registers synchronously). Not core.
- `src/types.ts` — the slice of Claude Code's hook input and the `TranscriptSummary`. The only place Claude Code shapes are named.
- `src/dispatch.ts` — `HookDispatcher.handle`: event → register / activity / title discovery / context. An unknown session is registered first on any event. Box 2: `SessionStart` returns the active table (always); `UserPromptSubmit` reports the prompt's first line as `working_on` and returns the table only when its etag changed since the last injection (`meta.rosterEtag`); `source: compact` re-injects. Box 6 Part 1: pending dispatches for the session are claimed (`POST …/delivered`, once, `claude-code.context`) and appended to the context on both sync hooks; on `Stop`, `wake()` applies `stopDecision` and, when it blocks, claims them `claude-code.stop` and returns the framed text as the reason. **Core.**
- `src/wake.ts` — `stopDecision`: pure; never block when `stop_hook_active`, never over `wakeBudget` blocks per session per 10 min (`meta.wakes`), else block with `frameDispatches(pending)`. **Core.**
- `src/transcript.ts` — pure parsing of transcript records: `summarize`, `titleFrom`, `firstTimestampFrom`, `transcriptID`. **Core (`summarize`).**
- `src/scanner.ts` — `scanTranscripts`: walks `projects/`, reads only the head (256 KB) and tail (32 KB) of each file, sessions then subagents, oldest first, incremental by mtime. Not core (real I/O; exercised by the Claude Code harness in `adapters/` and by I19).
- `src/builder.ts` — `ClaudeRequestBuilder`: hook input or transcript summary → `RegisterRequest`. Not core (field mapping, exercised by `handle.test.ts`).
- `src/log.ts` — `fileLogger`: warnings and errors to `~/.masp/claude-code/hook.log`, capped. Not core.

## Core functions (the only unit-test targets)
- `HookDispatcher.handle` → `test/handle.test.ts` (in-memory `AdapterStore`, fake client, injected transcript heads)
- `transcript.summarize` → `test/summarize.test.ts` (plus `titleFrom`, `transcriptID`, pure)
- `stopDecision` → `test/stopDecision.test.ts`

## Claude Code facts this adapter relies on (verified 2026-10-29 on Claude Code 2.1.308 and the official hooks reference; LLD §8.4–8.5)
- Common hook input: `session_id`, `transcript_path`, `cwd`, `hook_event_name`. `SessionStart` adds `source` (`startup|resume|clear|compact|fork`) and optionally `model`, `session_title`. `SubagentStart`/`SubagentStop` add `agent_id`, `agent_type`. No event carries Claude Code's version: `masp setup` records `claude --version` in `meta.json`.
- Transcripts: `$CLAUDE_CONFIG_DIR/projects/<cwd-encoded>/<session_id>.jsonl`; subagents at `<session_id>/subagents/agent-<agent_id>.jsonl`; `*.orphaned-*` and `*.superseded-*` are set-aside copies. First `user` record carries `cwd`, `timestamp`, `version`; `assistant.message.model`; `{"type":"ai-title","aiTitle"}` and `{"type":"custom-title","customTitle"}` (a rename wins).
- Claude Code deletes transcripts after `cleanupPeriodDays` (default 30); MASP keeps what it registered.
- Hooks are configured in `~/.claude/settings.json` by `masp setup` (exec form `node <hook.js>`, six events, no matcher): `SessionStart`, `UserPromptSubmit` and `Stop` synchronous (their stdout reaches the model / Claude Code), the other three `async: true`.
- `UserPromptSubmit` carries `prompt`; only a synchronous hook's `additionalContext` reaches the model. Verified on 2.1.312 (2026-10-29): `SessionStart` injection in ~150 ms including the roster fetch.
- The MCP entry: `claude mcp add --transport http --scope user masp <server>/mcp`; `claude mcp get masp` reports it.
- `Stop` (verified 2.1.312, spike S9): input carries `stop_hook_active`, `last_assistant_message`, `permission_mode`, `prompt_id`; printing `{"decision":"block","reason":…}` makes Claude continue the turn with the reason verbatim as its input; the follow-up `Stop` has `stop_hook_active: true`.

## State (all under `~/.masp/claude-code/`, or `$MASP_DATA_DIR/claude-code/`)
`FileStore` files (`agents.json` with per-session `meta` {`title`, `workingOn`, `rosterEtag`, `wakes`}, `pending/*.json`, `activity.json`) plus `meta.json` (written by setup: `server`, `hostVersion`, `roster` {`enabled`, `maxLines`, `shareWork`}, `dispatch` {`enabled`, `wakeBudget`}), `backfill.json`, `hook.log`. `MASP_SERVER` overrides `meta.server`.

## Build
`npm run build` runs `tsc -b` then `build.mjs` (esbuild): `dist/hook.js`, one file, no dependencies, `node:*` external. `packages/mainspace` copies it to `dist/adapters/claude-code/hook.js`; `masp setup` installs it at `~/.masp/claude-code/hook.js`.

## Boundaries
- Depends on `@masp/adapter-core`, `@masp/shared`, `zod`, node builtins. Nothing else. Never imports from `packages/mainspace` or another adapter.
- Talks to MainSpace only via `POST /v1/agents`, `POST /v1/agents/{id}/activity`, `GET /v1/roster`, `GET /v1/dispatches?state=pending&agent_id=` and `POST /v1/dispatches/{id}/delivered`.
- Reads transcripts only for `cwd`, timestamps, version, model and title records; never sends message content. The work line is the first prose line of the prompt, through `excerpt` (secrets masked), and only when `roster.shareWork` is on.
- Writes to stdout only the documented hook JSON on the three synchronous events; exit code is always 0 (a MASP problem must never block Claude). The one hook decision this adapter returns is `Stop` → `block`, bounded by the wake budget and `stop_hook_active` (LLD 06 §6.5, §8.2); a dispatch body is printed verbatim inside its frame and never interpreted.
- Never stores or logs the agent key.

## Testing
- Unit tests in `test/`, one per core function above. No approval needed; list each in `TESTING.md`.
- Anything that runs the built `hook.js` is an integration test, driven through `test-integration/harness/claude-code.ts` (documented payloads, synthetic transcripts, no Anthropic account): propose in `TESTING.md`, wait for approval.

## Do not
- Print anything to stdout beyond `additionalContext` on `SessionStart` / `UserPromptSubmit` and the `Stop` block decision; never return any other hook decision, and never block `Stop` outside `stopDecision`.
- Re-implement anything `@masp/adapter-core` provides.
- Add a core function without adding it here and to `TESTING.md`.
