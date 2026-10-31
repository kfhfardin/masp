# setup

## Purpose
The `masp setup`, `masp doctor` and `masp service` commands: everything that turns an installed `@kfhfardin/masp` into a running MainSpace plus a configured adapter on every detected platform (OpenCode, Claude Code), without hand-editing files. Touches the user's machine (config files, `~/.masp/<platform>/`, login service), so it is deliberately small and every write is idempotent. One section per platform; `--platform` limits to one.

## Layout

LLD 08: `compat.ts` delegates setup to an installed matching universal adapter, otherwise prints its command. `doctor.ts` accepts server-only diagnostics. Legacy helper functions below remain compatibility/unit targets; the migrated integration harness and production installation use `packages/adapter/src/hosts` and `install`. Do not import that package into MainSpace.
- Consent revision: setup copies the server-created platform credential to that adapter's `auth.json` (0600 on Unix) bound to the MainSpace origin, and adds a synchronous Claude PreToolUse hook. No setup path auto-approves participation. Owner sign-in is for existing private dashboard content, not agent approval.
- Part 2: `doctor.ts` reports whether the secret key is provided through the environment or stored locally, validates its length and Unix permission bits, and reports lazy creation when absent. Windows uses inherited directory ACLs; Unix mode is not an ACL guarantee there.
- `paths.ts` — home, data dir (`~/.masp`), OpenCode config path, `adapterInstallDir(platform)` (`~/.masp/<platform>/`), `bundledAdapterDir(platform)` (`dist/adapters/<platform>/`). Not core.
- `setup.ts`, `doctor.ts` — orchestration and reporting: MainSpace first, then `setupOpenCode` / `setupClaudeCode`, `doctorOpenCode` / `doctorClaudeCode`; `detectPlatforms`. Not core.
- OpenCode: `config.ts` — `upsertOpenCodeConfig` (**core**); `plugin.ts` — copies the bundled plugin to `~/.masp/opencode/`; `opencode.ts` — find the binary, version, restart, backfill support.
- Claude Code: `claude.ts` — `upsertClaudeSettings` (**core**), `maspHookEvents`, `findClaude`, `claudeVersion`, `installClaudeHook` (to `~/.masp/claude-code/hook.js`), `writeClaudeMeta` (`meta.json`: server, host version), `runClaudeBackfill` (`node hook.js --backfill`, detached unless `--wait`), pending count and last log error for doctor.
- `service.ts` — install / uninstall / status of the login service per OS (Startup folder, launchd, systemd user). Not core; integration-tested only.

## Core functions (the only unit-test targets)
- `upsertOpenCodeConfig(text, { pluginPath, server })` → `test/upsertOpenCodeConfig.test.ts`. Adds or replaces the one MASP entry in `plugins` (matched by package name or by the current or former install path), never touches anything else, round-trips comments and trailing commas, creates the document when the file is missing.
- `upsertClaudeSettings(text, { hookPath, nodePath })` → `test/upsertClaudeSettings.test.ts`. Maintains a MASP handler on seven hook events. `SessionStart`, `UserPromptSubmit`, `Stop` and `PreToolUse` are synchronous; the other three use `async: true`, all with a 20 s timeout. Replaces our matching handler or appends after foreign handlers, preserves unrelated settings, creates a missing document and refuses an unparsable one.

## Boundaries
- Production entry is `cli.ts`; nothing here imports `../db`, `../services` or `../routes`. Test/manual harnesses may exercise the setup helpers.
- Every write is idempotent: running `masp setup` twice yields the same files.
- Never deletes a user's existing settings. The only removal is `service uninstall`, which removes only the service MASP created.
- Health checks use the explicitly configured server URL; there is no telemetry. A remote URL does not provision remote credentials. Native local key files must exist before setup can copy them to adapter `auth.json`; an already healthy older service is not restarted/upgraded automatically.
- A platform's knowledge stays in its own file (`opencode.ts`/`config.ts`/`plugin.ts`; `claude.ts`). `setup.ts` and `doctor.ts` only sequence them.

## Testing
- Unit: `upsertOpenCodeConfig`, `upsertClaudeSettings`.
- Everything else writes to the machine: the setup duty test (`test-integration/adapters/I16-setup-doctor.test.ts`) runs the real CLI against a temp `HOME` once per harness.

## Do not
- Add OS-specific branches outside `service.ts`, `opencode.ts` and `claude.ts`.
- Run anything with elevated privileges.
