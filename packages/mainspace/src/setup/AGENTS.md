# setup

## Purpose
The `masp setup`, `masp doctor` and `masp service` commands: everything that turns an installed `@kfhfardin/masp` into a running MainSpace plus a configured OpenCode, without hand-editing files. Touches the user's machine (config file, plugin directory, login service), so it is deliberately small and every write is idempotent.

## Layout
- `paths.ts` — home, data dir (`~/.masp`), OpenCode config path, plugin install dir. Not core.
- `config.ts` — `upsertOpenCodeConfig`. **Core.** Edits `opencode.jsonc` text, preserving comments, formatting and every unrelated setting.
- `plugin.ts` — copies the bundled plugin (`dist/plugin/`) to `~/.masp/plugin/`. Not core.
- `service.ts` — install / uninstall / status of the login service per OS (Scheduled Task, launchd, systemd user). Not core; integration-tested only.
- `opencode.ts` — find the `opencode` binary, read its version, restart its service. Not core.
- `setup.ts`, `doctor.ts` — orchestration and reporting. Not core.

## Core functions (the only unit-test targets)
- `upsertOpenCodeConfig(text, { pluginPath, server })` → `test/upsertOpenCodeConfig.test.ts`. Adds or replaces the one MASP entry in `plugins` (matched by package path or by the `masp` package names), never touches anything else, round-trips comments and trailing commas, and creates the document from scratch when the file is missing.

## Boundaries
- Only `cli.ts` imports from here. Nothing here imports `../db`, `../services` or `../routes`.
- Every write is idempotent: running `masp setup` twice yields the same files.
- Never deletes a user's existing settings. The only removal is `service uninstall`, which removes only the service MASP created.
- No network beyond `127.0.0.1` (health polling) and no telemetry.

## Testing
- Unit: `upsertOpenCodeConfig` only.
- Everything else writes to the machine: integration tests under `test-integration/` with an approved `TESTING.md` row, run against a temp `HOME`.

## Do not
- Add OS-specific branches outside `service.ts` and `opencode.ts`.
- Run anything with elevated privileges.
