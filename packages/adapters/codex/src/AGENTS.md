# Codex host boundary

## Purpose
- `identity.ts`: validates concrete native identities and normalizes hook/API metadata (`normalizeThread`, `callerThread`).
- `state.ts`: validates installer-owned enrollment and isolates one `FileStore` per concrete thread; never mints an enrollment at runtime.
- `adapter.ts`: `CodexAdapter.handle`, lifecycle/context through adapter-core and the bounded Stop continuation, and the LLD 13 Stop checkpoint (`checkpointStep`).
- `discovery.ts`: calls only supported metadata APIs against the enrolled local store; never resumes or starts a turn.
- `hook.ts`: emits documented hook JSON.
- `usage.ts`: LLD 11, the token counts read from the thread's own rollout (`usageFromRollout`, `findRollout`, `meterEvent`, `sweepUsage`); see the parent `AGENTS.md`.
- `binding.ts`: bundled export loaded by the universal relay; discards model auth selectors and injects a session credential upstream.

## Core functions
`normalizeThread`, `callerThread`, `staleLock`, `usageFromRollout` (unit tests in `../test/`) and `CodexAdapter.handle` (integration-covered).

## Boundaries
No secrets in logs or context, no model-selected caller, no inherited consent. Per-thread local locking guards concurrent hook and relay updates; unrelated threads never share a mutable `FileStore`.

## Testing
See the parent `AGENTS.md`: unit tests in `../test/`, I40/I41 and the shared adapter duties on the Codex harness.
