# adapters/claude-code (`@kfhfardin/claude-code-masp`, the Claude Code hook)

## Purpose
The Claude Code adapter (LLD Part C). Claude Code has no in-process plugin API; it runs **hooks**, shell commands it spawns at lifecycle events with the event as JSON on stdin. This package is one single-file script, `hook.js`, that Claude Code spawns once per event: it registers sessions (`SessionStart`) and subagents (`SubagentStart`), reports activity (`UserPromptSubmit`, `Stop`, `SubagentStop`, `SessionEnd`), reads the title Claude Code wrote into the transcript, and, with `--backfill`, registers every session in `~/.claude/projects/**` transcripts. The shared duties (queue, activity reporter, client, handles, the file-backed store) come from `@masp/adapter-core`; only what is Claude Code-specific lives here.

## Layout
- `src/hook.ts` — entry: read `meta.json`, drain pending, then dispatch stdin or run `--backfill`; always exit 0, never stdout. Not core.
- `src/types.ts` — the slice of Claude Code's hook input and the `TranscriptSummary`. The only place Claude Code shapes are named.
- `src/dispatch.ts` — `HookDispatcher.handle`: event → register / activity / title discovery; an unknown session is registered first on any event. **Core.**
- `src/transcript.ts` — pure parsing of transcript records: `summarize`, `titleFrom`, `firstTimestampFrom`, `transcriptID`. **Core (`summarize`).**
- `src/scanner.ts` — `scanTranscripts`: walks `projects/`, reads only the head (256 KB) and tail (32 KB) of each file, sessions then subagents, oldest first, incremental by mtime. Not core (real I/O; exercised by the Claude Code harness in `adapters/` and by I19).
- `src/builder.ts` — `ClaudeRequestBuilder`: hook input or transcript summary → `RegisterRequest`. Not core (field mapping, exercised by `handle.test.ts`).
- `src/log.ts` — `fileLogger`: warnings and errors to `~/.masp/claude-code/hook.log`, capped. Not core.

## Core functions (the only unit-test targets)
- `HookDispatcher.handle` → `test/handle.test.ts` (in-memory `AdapterStore`, fake client, injected transcript heads)
- `transcript.summarize` → `test/summarize.test.ts` (plus `titleFrom`, `transcriptID`, pure)

## Claude Code facts this adapter relies on (verified 2026-10-29 on Claude Code 2.1.308 and the official hooks reference; LLD §8.4–8.5)
- Common hook input: `session_id`, `transcript_path`, `cwd`, `hook_event_name`. `SessionStart` adds `source` (`startup|resume|clear|compact|fork`) and optionally `model`, `session_title`. `SubagentStart`/`SubagentStop` add `agent_id`, `agent_type`. No event carries Claude Code's version: `masp setup` records `claude --version` in `meta.json`.
- Transcripts: `$CLAUDE_CONFIG_DIR/projects/<cwd-encoded>/<session_id>.jsonl`; subagents at `<session_id>/subagents/agent-<agent_id>.jsonl`; `*.orphaned-*` and `*.superseded-*` are set-aside copies. First `user` record carries `cwd`, `timestamp`, `version`; `assistant.message.model`; `{"type":"ai-title","aiTitle"}` and `{"type":"custom-title","customTitle"}` (a rename wins).
- Claude Code deletes transcripts after `cleanupPeriodDays` (default 30); MASP keeps what it registered.
- Hooks are configured in `~/.claude/settings.json` by `masp setup` (exec form `node <hook.js>`, `async: true`, six events, no matcher).

## State (all under `~/.masp/claude-code/`, or `$MASP_DATA_DIR/claude-code/`)
`FileStore` files (`agents.json`, `pending/*.json`, `activity.json`) plus `meta.json` (written by setup: `server`, `hostVersion`), `backfill.json`, `hook.log`. `MASP_SERVER` overrides `meta.server`.

## Build
`npm run build` runs `tsc -b` then `build.mjs` (esbuild): `dist/hook.js`, one file, no dependencies, `node:*` external. `packages/mainspace` copies it to `dist/adapters/claude-code/hook.js`; `masp setup` installs it at `~/.masp/claude-code/hook.js`.

## Boundaries
- Depends on `@masp/adapter-core`, `@masp/shared`, `zod`, node builtins. Nothing else. Never imports from `packages/mainspace` or another adapter.
- Talks to MainSpace only via `POST /v1/agents` and `POST /v1/agents/{id}/activity`.
- Reads transcripts only for `cwd`, timestamps, version, model and title records; never sends message content.
- Never writes to stdout; exit code is always 0 (a MASP problem must never block Claude).
- Never stores or logs the agent key.

## Testing
- Unit tests in `test/`, one per core function above. No approval needed; list each in `TESTING.md`.
- Anything that runs the built `hook.js` is an integration test, driven through `test-integration/harness/claude-code.ts` (documented payloads, synthetic transcripts, no Anthropic account): propose in `TESTING.md`, wait for approval.

## Do not
- Print anything to stdout or return a hook decision.
- Re-implement anything `@masp/adapter-core` provides.
- Add a core function without adding it here and to `TESTING.md`.
