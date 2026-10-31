# setup

## Purpose
The `masp setup`, `masp doctor` and `masp service` commands: everything that turns an installed `@kfhfardin/masp` into a running MainSpace plus a configured adapter on every detected platform (OpenCode, Claude Code), without hand-editing files. Touches the user's machine (config files, `~/.masp/<platform>/`, login service), so it is deliberately small and every write is idempotent. One section per platform; `--platform` limits to one.

## Layout
- Part 2: `doctor.ts` reports whether the secret key is provided through the environment or stored locally, validates its length and Unix permission bits, and reports lazy creation when absent. Windows uses inherited directory ACLs; Unix mode is not an ACL guarantee there.
- `paths.ts` — home, data dir (`~/.masp`), OpenCode config path, `adapterInstallDir(platform)` (`~/.masp/<platform>/`), `bundledAdapterDir(platform)` (`dist/adapters/<platform>/`). Not core.
- `setup.ts`, `doctor.ts` — orchestration and reporting: MainSpace first, then `setupOpenCode` / `setupClaudeCode`, `doctorOpenCode` / `doctorClaudeCode`; `detectPlatforms`. Not core.
- OpenCode: `config.ts` — `upsertOpenCodeConfig` (**core**); `plugin.ts` — copies the bundled plugin to `~/.masp/opencode/`; `opencode.ts` — find the binary, version, restart, backfill support.
- Claude Code: `claude.ts` — `upsertClaudeSettings` (**core**), `maspHookEvents`, `findClaude`, `claudeVersion`, `installClaudeHook` (to `~/.masp/claude-code/hook.js`), `writeClaudeMeta` (`meta.json`: server, host version), `runClaudeBackfill` (`node hook.js --backfill`, detached unless `--wait`), pending count and last log error for doctor.
- `service.ts` — install / uninstall / status of the login service per OS (Startup folder, launchd, systemd user). Not core; integration-tested only.

## Core functions (the only unit-test targets)
- `upsertOpenCodeConfig(text, { pluginPath, server })` → `test/upsertOpenCodeConfig.test.ts`. Adds or replaces the one MASP entry in `plugins` (matched by package name or by the current or former install path), never touches anything else, round-trips comments and trailing commas, creates the document when the file is missing.
- `upsertClaudeSettings(text, { hookPath, nodePath })` → `test/upsertClaudeSettings.test.ts`. Puts exactly one MASP handler (exec form: absolute node + hook path, `async`, 20 s) on each of the six hook events in `settings.json`, replacing ours in place where present (matched by the hook path in `args[0]` or `command`, any slash style), appending after foreign handlers otherwise, never touching other hooks or keys; creates the document when the file is missing; refuses an unparsable file.

## Boundaries
- Only `cli.ts` imports from here. Nothing here imports `../db`, `../services` or `../routes`.
- Every write is idempotent: running `masp setup` twice yields the same files.
- Never deletes a user's existing settings. The only removal is `service uninstall`, which removes only the service MASP created.
- No network beyond `127.0.0.1` (health polling) and no telemetry.
- A platform's knowledge stays in its own file (`opencode.ts`/`config.ts`/`plugin.ts`; `claude.ts`). `setup.ts` and `doctor.ts` only sequence them.

## Testing
- Unit: `upsertOpenCodeConfig`, `upsertClaudeSettings`.
- Everything else writes to the machine: the setup duty test (`test-integration/adapters/I16-setup-doctor.test.ts`) runs the real CLI against a temp `HOME` once per harness.

## Do not
- Add OS-specific branches outside `service.ts`, `opencode.ts` and `claude.ts`.
- Run anything with elevated privileges.
