# Universal adapter entry points

## Purpose
- `cli.ts`: `setup`, `upgrade`, `reconcile`, `watch`, `enable`/`disable` and `doctor`. `printInstall` is presentation only: interactive terminals get a short all-host receipt and one app-first next step; piped output and `--json` keep the machine-readable result. It never restarts a host, grants hook trust or implies native consent.
- `catalog.ts`: validates the immutable package catalog, including the pinned supported Codex runtime.
- `notify/`: LLD 10 §10 local invitation notices, run by `watch` every five seconds and by `notify [on|off]`; see its AGENTS.md.
- `relay.ts`: the stdio relay entry (starts the relay shell, which follows the installed release; see `relay/AGENTS.md`), the default Claude Code transport for new installs. When the durable launcher selects the Codex relay (`MASP_RELAY_PLATFORM=codex`) it loads the bundled `adapters/codex/binding.js`; it never imports host-adapter source.

## Core functions
None here; unit targets live in `install/`, `hosts/` and `relay/`.

## Boundaries
Same as the package `AGENTS.md`: no MainSpace or host-adapter source imports, no tool-call replay.

## Testing
Typecheck/build, plus integration I36, I38, I39 (Claude Code and OpenCode paths) and I40/I41 (Codex). No test files under `src/`.
