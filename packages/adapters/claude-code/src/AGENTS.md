# Claude Code host implementation

## Purpose
The Claude Code hook boundary: one process per hook event registers sessions and subagents, reports text-free activity and compaction, injects the `[MASP]` context and delivers dispatches. The parent `AGENTS.md` holds the file layout and the hook facts this adapter relies on.

## Core functions
`HookDispatcher.handle` (`dispatch.ts`), `stopDecision` (`wake.ts`) and `transcript.summarize` (`transcript.ts`). Their unit tests live in `../test/` (`handle.test.ts`, `stopDecision.test.ts`, `summarize.test.ts`) and are registered in `TESTING.md`.

## Boundaries
Hook input shapes belong in `types.ts`. Reuse adapter-core for authenticated HTTP, registration/activity, roster rendering, framing and dispatch claims. No MainSpace imports, no prompt text in any report, and no consent decisions: `PreToolUse` binds identity only, and the human answers native MCP forms. Only documented hook JSON reaches stdout; the exit code is always 0. `Stop` continuation stays within `stopDecision`'s budget.

## Testing
Unit tests in `../test/`; the built hook is exercised through the shared `test-integration/adapters/` harness and `test-integration/claude-code/`, which require owner approval in `TESTING.md`.
