# setup

## Purpose
The server-side `masp setup`, `masp doctor` and `masp service` commands.

- `compat.ts`: `masp setup` delegates to the installed universal adapter of the same version (through its durable launcher) or prints `npx --yes @masp-ai/adapter@<version> setup`. Host installation lives in `packages/adapter`; never import it here.
- `doctor.ts`: `masp doctor` is server-only (health, with one line saying that rules and skills are searched by words only while no embedding is installed (LLD 17 §8.5, I106), data directory, secret key source/length/Unix mode bits, lazy key creation); host checks are `masp-adapter doctor`. Windows relies on inherited directory ACLs.
- `service.ts`: install / uninstall / status of the login service per OS (Startup folder, launchd, systemd user). Not core; integration-tested (I17). On Windows it refuses an invalid port or a path with quote, `%`, `&`, `|`, `<`, `>`, `^` or a line break before writing the startup script, and `uninstallService` kills the process named in `masp.pid` only after its command line is verified as `dist/cli.js serve`.
- `safe.ts`: `unsafeWindowsArg`, `safeBrowserUrl`, `isServeCommandLine`, `assertSafeWindowsCommand`, `windowsPowerShell`, the gates `service.ts` and `cli.ts` use before text reaches a Windows shell or script. **Core:** `unsafeWindowsArg` (with `safeBrowserUrl`), `isServeCommandLine` and `windowsPowerShell` (the system's own `powershell.exe` by absolute path under `SystemRoot`, or undefined; never a bare name resolved through PATH or the current directory, R2-3).
- `paths.ts`: home, data dir (`~/.masp`) and the server CLI path. Not core.

## Core functions (the only unit-test targets)
- `windowsPowerShell(env, exists)` → `test/windowsPowerShell.test.ts`. `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe` when the root is set and the file exists, else undefined; `uninstallService` then reads no command line and kills nothing.

## Boundaries
- Production entry is `cli.ts`; nothing here imports `../db`, `../services` or `../routes`.
- Every write is idempotent. Never delete a user's existing settings; the only removal is `service uninstall`, which removes only the service MASP created.
- No setup path approves participation. Owner sign-in is for the private dashboard, not agent approval.
- Health checks use the explicitly configured server URL; there is no telemetry. A remote URL does not provision remote credentials.

## Testing
- Unit: `unsafeWindowsArg`, `isServeCommandLine`, `windowsPowerShell`.
- Integration: I16 runs the server `doctor` per harness; I17 the service lifecycle; I36 the universal installer (which owns host setup).

## Do not
- Add OS-specific branches outside `service.ts`.
- Add host-configuration code here; it belongs to `packages/adapter` (`hosts/`).
- Run anything with elevated privileges.
