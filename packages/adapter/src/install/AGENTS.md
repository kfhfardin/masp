# Installation

## Purpose
Durable runtime staging, exclusive operations, journals, backup, server CLI coordination, native service management and reconciliation.

## Core functions
- `planHost` → `test/planHost.test.ts` (pure input/output install policy).

## Boundaries
- Never use npx cache paths as runtime launch targets, silently downgrade a server, discard state after a migration, or overwrite a changed config preimage.
- `service.ts` quotes native service arguments independently of environment serialization, preserves the watcher's discovery environment, and verifies PID/port ownership with complete runtime paths. Linux reads NUL-delimited proc argv; macOS uses full-width `ps` output and known canonical runtime paths.

## Testing
Integration I36 (includes the former I37) and I38, with approved Linux/macOS parity extensions. Run strict POSIX lifecycle cases sequentially and only in a disposable user-manager domain; a temporary HOME alone is not isolation. Per-platform results are in `TESTING.md`.
