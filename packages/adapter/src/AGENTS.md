# Universal adapter entry points

## Purpose
- `cli.ts`: `setup`, `upgrade`, `reconcile`, `watch`, `enable`/`disable`, `doctor`, `dashboard` and `notify [on|off]`. An interactive `setup`/`upgrade` that succeeds opens the dashboard signed in (never with `--json`, `--plan`, a pipe or `CI`; `--no-open` skips it). `printInstall` is presentation only: interactive terminals get a short all-host receipt and one app-first next step; piped output and `--json` keep the machine-readable result. It never restarts a host, grants hook trust or implies native consent.
- `dashboard.ts`: `masp-adapter dashboard [--no-open]`: a one-time owner sign-in code from `POST /v1/auth/link` (owner.key from the data directory), opened in the system browser by absolute path (`rundll32`, `/usr/bin/open`, `xdg-open`), never a shell; `--no-open` prints the link. Covered by I53.
- `catalog.ts`: validates the immutable package catalog, including the pinned supported Codex runtime.
- `notify/`: local notices (invitations, LLD 10 §10; usage warnings, LLD 11; held room messages, LLD 12; common-tool shares, LLD 15), run by `watch` every five seconds and by `notify [on|off]`; see its AGENTS.md.
- `library/`: the folder watch (LLD 17 §4.4), run by `watch` twice a second and by `masp-adapter folders [--for <seconds>]`; see its AGENTS.md.
- `relay.ts`: the stdio relay entry (starts the relay shell, which follows the installed release; see `relay/AGENTS.md`), the default Claude Code transport for new installs. When the durable launcher selects the Codex relay (`MASP_RELAY_PLATFORM=codex`) it loads the bundled `adapters/codex/binding.js`; it never imports host-adapter source.
- `relay-engine.ts`: the entry of the `relay-engine.js` bundle, re-exporting `createEngine` and `RELAY_ENGINE_API` from `relay/engine.ts`; the relay shell loads it by file URL from its own release or a newer installed one.

## Core functions
None here; unit targets live in `install/`, `hosts/`, `relay/`, `notify/` and `library/`.

## Boundaries
Same as the package `AGENTS.md`: no MainSpace or host-adapter source imports, no tool-call replay.

## Testing
Typecheck/build, plus integration I36, I38, I39 (Claude Code and OpenCode paths) and I40/I41 (Codex). No test files under `src/`.
