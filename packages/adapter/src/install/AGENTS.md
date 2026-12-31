# Installation

## Purpose
Durable runtime staging, exclusive operations, journals, backup, server CLI coordination, native service management and reconciliation.

## Core functions
- `planHost` → `test/planHost.test.ts` (pure input/output install policy).
- `pruneReleases` (`runtime.ts`) → `test/pruneReleases.test.ts`: after an upgrade commits, keeps the committed and the previous release and removes the other release folders (best effort); nothing outside `runtime/releases` is touched.
- `verifyAdapterRelease` (`runtime.ts`) → `test/verifyAdapterRelease.test.ts`: a release's package and every shipped file against its own catalog, with optional exact-catalog, minimum-version and required-file expectations. The installer (`verifyRuntime`, `stageRuntime`) and the relay shell both use it before any code of a release runs.

- `planUsageHealth` (`usage-health.ts`) → `test/planUsageHealth.test.ts`: LLD 11, the `usage` section of `doctor` per host (`reporting`, `idle`, `silent`, `unavailable`) from `GET /v1/usage/status` and the records the host replaced (`replacedRecords` reads the Claude Code and Codex adapters' usage cursor files; data only). Report only: it never changes `ok`.

- `windowsPowerShell` (`process.ts`) → `test/windowsPowerShell.test.ts`: `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe` when present, else undefined. `service.ts` throws on undefined (process identification before a kill trusts only the system's PowerShell); `notify/desktop.ts` skips the notice. Never a bare `powershell.exe` resolved through PATH or the current directory (R2-3).
- `findExecutable` (`process.ts`) → `test/findExecutable.test.ts`: an explicit path that exists, else the first file on PATH the platform can start by name. On Windows only `.exe`, `.cmd` and `.bat`, tried in that order in each directory: an extensionless file (a POSIX shell script) cannot be spawned there, so it is passed over for the next directory's, as cmd.exe and PowerShell resolve it. Elsewhere the bare name.

## Boundaries
- Never use npx cache paths as runtime launch targets, silently downgrade a server, discard state after a migration, or overwrite a changed config preimage.
- `state.json` is data, never a code root. Anything that loads a release from it (the launcher source in `runtime.ts`, the relay shell, the watcher hand-off) confines `runtime` to a direct child of `<data>/runtime/releases` by real path (`withinReleases`) and verifies the release first; the watcher relaunches `process.execPath`, never `state.node`.
- `service.ts` quotes native service arguments independently of environment serialization, preserves the watcher's discovery environment, and verifies PID/port ownership with complete runtime paths. Linux reads NUL-delimited proc argv; macOS uses full-width `ps` output and known canonical runtime paths.

## Testing
Integration I36 (includes the former I37) and I38, with approved Linux/macOS parity extensions. Run strict POSIX lifecycle cases sequentially and only in a disposable user-manager domain; a temporary HOME alone is not isolation. Per-platform results are in `TESTING.md`.
