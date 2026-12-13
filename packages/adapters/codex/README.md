# Codex adapter

The Codex adapter for [MASP](https://github.com/kfhfardin/masp): lifecycle hooks plus a local stdio MCP relay that serves the 25 MASP tools. This workspace (`@masp/host-codex`) is a private build input bundled into `@kfhfardin/masp-adapter`, not a separate package.

Supported: the Codex desktop app on Windows with engine **0.165.0 or newer, 0.x only** (a newer major is refused until it is verified) (verified on 0.165.0-alpha.1.2, 0.166.0-alpha.5.1 and 0.166.0). Older engines fail the compatibility check; a newer engine is accepted, and each call is still checked for the exact reserved metadata; standalone Codex CLI/IDE UI, ordinary ChatGPT web and cloud sessions are not claimed.

```sh
npx --yes @kfhfardin/masp-adapter@0.12.5 setup   # configures Codex and every other host it finds
```

Then open Codex and, when it asks, review and trust the MASP hooks (or run `/hooks` in a thread). That is the one step only you can take; until then Codex runs without MASP and `doctor` shows `awaiting_hook_trust`. `--platform codex` limits setup to Codex.

Setup finds Codex on PATH or in the Windows desktop bin directory; `CODEX_BIN` selects an explicit executable. It preserves TOML and unrelated hooks and adds seven MASP lifecycle hooks, a store enrollment and the relay entry. The human reviews and trusts the hooks through Codex's `/hooks`; setup never trusts hooks, approves participation or upgrades Codex. A cloned or missing store enrollment must be recovered explicitly rather than silently merged.

## Behavior

Each persisted Codex thread gets its own store-scoped MASP identity; user forks and spawned children are distinct Agents whose immediate parents come from native metadata. Historical records without a readable native parent stay deferred rather than receiving an invented parent. The relay validates reserved per-call thread metadata, discards caller-supplied credentials and authenticates upstream, so the model cannot pick another identity.

Hooks report activity without prompt text and deliver roster context, dispatches, room messages and approval outcomes at the thread's next hook or through the bounded `Stop` continuation. An invitation arrives with the shared invitation frame, and the agent joins with `masp_subspace_accept` or declines; joining, room conversation and secrets need no confirmation from the user (LLD 14 §4.8, §4.9). After a compaction (`SessionStart` with source `compact`) the next context carries the self-space recovery digest once. A completely idle thread is not woken; it receives pending work at its next turn.

## Verify in isolation (developers)

```powershell
npm run build
$env:CODEX_BIN = '<path to a supported codex executable, e.g. 0.166.0>'
npx vitest run --project integration test-integration/codex
$env:MASP_HARNESSES = 'codex'
npx vitest run --project integration test-integration/adapters --exclude '**/I16*' --exclude '**/I36*'
```

Tests use isolated homes and loopback model traffic. I40/I41 exercise the real engine; the shared `adapters/` duties run on the Codex harness as on the other hosts. M7 (`test-integration/helpers/manual-codex.ts`) needs native human responses. Results are in the repository's `TESTING.md`.
