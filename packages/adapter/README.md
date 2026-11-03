# @kfhfardin/masp-adapter

The universal MASP installer: one distribution with OpenCode, Claude Code and Codex adapters.

**0.11.0:** bundles the LLD 09 adapters (compaction signal, recovery digest, uniform invitations, no prompt text) for OpenCode, Claude Code and Codex. **0.10.0 implementation of [LLD 08](../../docs/08-lld-unified-installation.md).** Codex Windows desktop with engine `0.165.0-alpha.1.2` passed native human acceptance. CLI/IDE UI and other Codex engine versions are not claimed supported. Current release/publication/deployment evidence is recorded in the repository's TESTING.md.

After a paired release is published and GitHub Packages credentials are configured:

```sh
npx --yes @kfhfardin/masp-adapter@<release> setup
```

Use `setup --plan` to inspect, `upgrade` for an explicit paired upgrade, `doctor --json` for diagnostics, and `enable`/`disable <platform>` for managed-host policy. The default installation stages durable runtimes and configures compatible detected hosts. `--no-watch` disables future-host reconciliation. `--no-service` attaches without starting a server. Host applications are never silently restarted.

Interactive setup/upgrade shows a compact all-host receipt and guides you back to your app. No per-host setup commands are required. Piped output and `--json` remain machine-readable.

New installations use the Claude recovery relay by default. `--claude-transport http` selects direct HTTP; existing managed installations retain their selected transport unless explicitly changed. Changing transport requires one reconnect in an existing Claude session. Once the relay is active, MainSpace outages reconnect automatically while that relay and the host remain alive.

Codex uses an enrolled local stdio relay with reserved per-call concrete-thread metadata. Setup preserves TOML and unrelated hooks, but the human must review the seven MASP hook definitions in Codex. Hook trust and native SubSpace participation are separate. Normal profiles keep their own model/provider settings; scripted local models exist only in the isolated test fixtures.
