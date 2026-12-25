# Universal adapter (`masp-adapter`)

## Purpose
LLD 08 installation for every supported host (OpenCode, Claude Code, Codex desktop (engine 0.165.0 or newer (0.x))), all-host reconciliation and the stdio MCP relay used by Claude Code and Codex. Published as `@masp-ai/adapter` (command `masp-adapter`), always at the server's version. The host implementations under `packages/adapters` are private build inputs whose built bundles ship inside this package.

The watcher also shows local desktop notices (`src/notify/`): a subspace invitation that reached one of this machine's sessions (LLD 10 §10), a token-usage warning (LLD 11), room messages held for a session (LLD 12) and a common tool one of its Agents shared (LLD 15). A notice decides nothing.

## Core functions (the only unit-test targets)
- `planHost` (install policy, `src/install/policy.ts`) → `test/planHost.test.ts`
- `patchHostConfig` (host-owned config edits, `src/hosts/config.ts`) → `test/patchHostConfig.test.ts`
- `classifyFailure` (relay recovery, `src/relay/policy.ts`) → `test/classifyFailure.test.ts`
- `planUpgrade` (relay self-upgrade decision, `src/relay/upgrade.ts`) → `test/planUpgrade.test.ts`
- `pruneReleases` (old release folders after an upgrade, `src/install/runtime.ts`) → `test/pruneReleases.test.ts`
- `keepLegacyAdapterName` (the installed adapter keeps the name older relays accept, `src/install/runtime.ts`) → `test/keepLegacyAdapterName.test.ts`
- `verifyAdapterRelease` (release check before any of its code runs, `src/install/runtime.ts`) → `test/verifyAdapterRelease.test.ts`
- `windowsPowerShell` (the system's own `powershell.exe` by absolute path, `src/install/process.ts`) → `test/windowsPowerShell.test.ts`
- `planUsageHealth` (doctor's token-usage report, `src/install/usage-health.ts`) → `test/planUsageHealth.test.ts`
- `planUsageNotices` (usage-warning notices, `src/notify/usage.ts`) → `test/planUsageNotices.test.ts`
- `planHeldNotices` (held room-message notices, `src/notify/held.ts`) → `test/planHeldNotices.test.ts`
- `planShareNotices` (common-tool share notices, `src/notify/shares.ts`) → `test/planShareNotices.test.ts`
- `codexOthersOff` (the Codex Port's switches for the user's other MCP servers and plugins, `src/port/worker.ts`) → `test/codexOthersOff.test.ts`
- `openCodeBinary` (the OpenCode command line for setup and the Port worker, `src/hosts/opencode.ts`) → `test/openCodeBinary.test.ts`
- `newestCodexEngine` (the Codex engine setup records, `src/hosts/codex.ts`) → `test/planHost.test.ts`: by version, never file date; the Windows Store app's engine is found through the registry's package roots

## Boundaries
- Never import MainSpace or host-adapter source. Server operations go through the `masp` CLI and HTTP API; host bundles are loaded by dynamic import of catalog-verified built artifacts only.
- Preserve native consent, exact session binding, domain state and unrelated host configuration.
- Never replay a tool call after an uncertain transport outcome.
- New installs default to the relay transport; existing managed installs keep their selected transport.

## Testing
Unit tests in `test/`, listed in `TESTING.md`. Integration: I36 (includes the former I37), I38, I39 for install, upgrade/rollback and relay recovery; I40/I41 for Codex installation and the Codex relay binding; M6/M7 are human acceptance. No test files under `src/`.

## LLD 16: the Port worker

`src/library/` (its own `AGENTS.md`): the folder watch of LLD 17 §4.4, `masp-adapter folders` and the round `watch` runs twice a second.

`src/port/` (its own `AGENTS.md`): the launchers that start a Port session and resume a closed thread on each host, `masp-adapter port`, and the round `watch` runs every two seconds. `src/relay/engine.ts`: in a Port session (`MASP_PORT_KEY_FILE`) the relay presents the Port's key, binds nothing to a thread and waits for its connection before the first call. `src/hosts/claude.ts`: `PostToolUse` is registered, in the background, for the trail.
