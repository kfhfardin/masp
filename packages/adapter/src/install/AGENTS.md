# Installation

## Purpose
Durable runtime staging, exclusive operations, journals, backup, server CLI coordination, native service management and reconciliation.

## Core functions
- `planHost` → `test/planHost.test.ts` (pure input/output install policy).
- `verifyAdapterRelease` (`runtime.ts`) → `test/verifyAdapterRelease.test.ts`: a release's package and every shipped file against its own catalog, with optional exact-catalog, minimum-version and required-file expectations. The installer (`verifyRuntime`, `stageRuntime`) and the relay shell both use it before any code of a release runs.

## Boundaries
- Never use npx cache paths as runtime launch targets, silently downgrade a server, discard state after a migration, or overwrite a changed config preimage.
- `state.json` is data, never a code root. Anything that loads a release from it (the launcher source in `runtime.ts`, the relay shell, the watcher hand-off) confines `runtime` to a direct child of `<data>/runtime/releases` by real path (`withinReleases`) and verifies the release first; the watcher relaunches `process.execPath`, never `state.node`.
- `service.ts` quotes native service arguments independently of environment serialization, preserves the watcher's discovery environment, and verifies PID/port ownership with complete runtime paths. Linux reads NUL-delimited proc argv; macOS uses full-width `ps` output and known canonical runtime paths.

## Testing
Integration I36 (includes the former I37) and I38, with approved Linux/macOS parity extensions. Run strict POSIX lifecycle cases sequentially and only in a disposable user-manager domain; a temporary HOME alone is not isolation. Per-platform results are in `TESTING.md`.
