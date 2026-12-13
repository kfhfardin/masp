# Claude Code host implementation

## Purpose
The Claude Code hook boundary: one process per hook event registers sessions and subagents, reports text-free activity and compaction, injects the `[MASP]` context and delivers dispatches. The parent `AGENTS.md` holds the file layout and the hook facts this adapter relies on.

## Core functions
`HookDispatcher.handle` (`dispatch.ts`), `stopDecision` (`wake.ts`), `transcript.summarize` and `usageFromTranscript` (`transcript.ts`), `preToolUseDecision` (`pretooluse.ts`) and `rewakeWait` (`rewake.ts`). Their unit tests live in `../test/` (`handle.test.ts`, `stopDecision.test.ts`, which also covers `rewakeWait`, `summarize.test.ts`, `usageFromTranscript.test.ts`, `preToolUseDecision.test.ts`) and are registered in `TESTING.md`.

## Boundaries
Hook input shapes belong in `types.ts`. Reuse adapter-core for authenticated HTTP, registration/activity, roster rendering, framing and dispatch claims. No MainSpace imports, no prompt text in any report, and no consent decisions: `PreToolUse` binds identity only, and the human answers native MCP forms. `permissionDecision: "allow"` goes to every bound MASP tool under standing permission (LLD 14 §4.2); with `ask`, only to a tool in `CONFIRMED_TOOL_NAMES` (`@masp/shared`), and every other MASP tool gets the bound input and no decision, so Claude Code's own permission rules stay in force (R2-1). Only documented hook JSON reaches stdout; the exit code is 0, except the `--rewake` hook's 2, which wakes an idle session. `Stop` continuation stays within `stopDecision`'s budget.

## Testing
Unit tests in `../test/`; the built hook is exercised through the shared `test-integration/adapters/` harness and `test-integration/claude-code/`, which require owner approval in `TESTING.md`.
