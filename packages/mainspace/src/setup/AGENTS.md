# setup

## Purpose
The server-side `masp setup`, `masp doctor` and `masp service` commands.

- `compat.ts`: `masp setup` delegates to the installed universal adapter of the same version (through its durable launcher) or prints `npx --yes @kfhfardin/masp-adapter@<version> setup`. Host installation lives in `packages/adapter`; never import it here.
- `doctor.ts`: `masp doctor` is server-only (health, data directory, secret key source/length/Unix mode bits, lazy key creation); host checks are `masp-adapter doctor`. Windows relies on inherited directory ACLs.
- `service.ts`: install / uninstall / status of the login service per OS (Startup folder, launchd, systemd user). Not core; integration-tested (I17). On Windows it refuses an invalid port or a path with quote, `%`, `&`, `|`, `<`, `>`, `^` or a line break before writing the startup script, and `uninstallService` kills the process named in `masp.pid` only after its command line is verified as `dist/cli.js serve`.
- `safe.ts`: `unsafeWindowsArg`, `safeBrowserUrl`, `isServeCommandLine`, `assertSafeWindowsCommand`, `windowsPowerShell`, the gates `service.ts`, `opencode.ts`, `claude.ts` and `setup.ts` use before text reaches a Windows shell or script. **Core:** `unsafeWindowsArg` (with `safeBrowserUrl`), `isServeCommandLine` and `windowsPowerShell` (the system's own `powershell.exe` by absolute path under `SystemRoot`, or undefined; never a bare name resolved through PATH or the current directory, R2-3).
- `paths.ts`: home, data dir (`~/.masp`), host config paths. Not core.
- Legacy host helpers kept as unit targets and for the manual-acceptance fixtures in `test-integration/helpers/`: `setup.ts` (`detectPlatforms` and the former per-host setup sequence), `config.ts`/`plugin.ts`/`opencode.ts` (OpenCode) and `claude.ts` (Claude Code: `upsertClaudeSettings`, `findClaude`, `claudeVersion`, hook install, `meta.json`, backfill). Production installation does not use them.

## Core functions (the only unit-test targets)
- `upsertOpenCodeConfig(text, { pluginPath, server })` → `test/upsertOpenCodeConfig.test.ts`. Adds or replaces the one MASP entry in `plugins` (matched by package name or current/former install path), touches nothing else, round-trips comments and trailing commas, creates the document when the file is missing.
- `windowsPowerShell(env, exists)` → `test/windowsPowerShell.test.ts`. `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe` when the root is set and the file exists, else undefined; `uninstallService` then reads no command line and kills nothing.
- `upsertClaudeSettings(text, { hookPath, nodePath })` → `test/upsertClaudeSettings.test.ts`. Maintains a MASP handler on seven hook events: `SessionStart`, `UserPromptSubmit`, `Stop` and `PreToolUse` synchronous, the other three `async: true`, all with a 20 s timeout. Replaces the matching handler or appends after foreign handlers, preserves unrelated settings, creates a missing document and refuses an unparsable one.

## Boundaries
- Production entry is `cli.ts`; nothing here imports `../db`, `../services` or `../routes`.
- Every write is idempotent. Never delete a user's existing settings; the only removal is `service uninstall`, which removes only the service MASP created.
- No setup path approves participation. Owner sign-in is for the private dashboard, not agent approval.
- Health checks use the explicitly configured server URL; there is no telemetry. A remote URL does not provision remote credentials.

## Testing
- Unit: `upsertOpenCodeConfig`, `upsertClaudeSettings`.
- Integration: I16 runs the real setup/doctor duty per harness; I17 the service lifecycle; I36 the universal installer.

## Do not
- Add OS-specific branches outside `service.ts`, `opencode.ts` and `claude.ts`.
- Run anything with elevated privileges.
