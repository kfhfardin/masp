# packages/adapter-core/src

## Purpose
What every host adapter shares: the durable registration queue (`queue.ts`), the authenticated MainSpace client (`client.ts`), activity reporting (`activity.ts`), the context block and roster (`roster.ts`), dispatch framing and polling (`dispatch.ts`), the stopped-session plan and checkpoint (`idle.ts`, `checkpoint.ts`), typed confirmations (`typed.ts`), usage (`usage.ts`), local files and paths (`local.ts`, `file-store.ts`, `store.ts`), notices (`notify.ts`), handles, auth, logging and safety helpers (`handle.ts`, `auth.ts`, `log.ts`, `safe.ts`). The package's `AGENTS.md` describes each file.

## Core functions
Listed with their test files in the package's `AGENTS.md` ("Core functions"): among them `RegistrationQueue.attempt`, `frameDispatch`, `frameMessage`, `DispatchPoller.once`, `ActivityReporter.report`, `nextContext`, `renderContext`, `idlePlan`, `checkpointStep`, `parseTypedConfirmation` and `FileStore.setAgent`.

## Boundaries
- Host-neutral: no OpenCode, Claude Code or Codex API here; each adapter maps its host onto these.
- Talks to MainSpace only over HTTP through `client.ts`; imports `@masp/shared` only.
- Adds context only at the end of a conversation and never changes bytes already in it (LLD 05 §6.1).

## Testing
`npm test` runs the files named in the package's `AGENTS.md`.
