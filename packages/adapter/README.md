# @masp-ai/adapter

The universal MASP installer and the only adapter package. It bundles the OpenCode, Claude Code and Codex adapters, stages the matching `@masp-ai/server`, and provides the Claude Code and Codex stdio MCP relays. Design: [LLD 08](../../docs/08-lld-unified-installation.md).

On the public npm registry as `@masp-ai/adapter` (command `masp-adapter`); no account needed:

```sh
npx --yes @masp-ai/adapter setup
npx --yes @masp-ai/adapter doctor
npx --yes @masp-ai/adapter dashboard   # opens the dashboard signed in
```

Setup stages a durable runtime under `$MASP_DATA_DIR/runtime/releases/<version>`, starts the local MainSpace service, installs origin-bound credentials and configures every compatible detected host, preserving unrelated settings. It never restarts a host, trusts Codex hooks or approves participation for you.

| Command | Purpose |
|---|---|
| `setup` | Install or reconcile; `--plan` shows changes without writing, `--platform` limits it to one host |
| `upgrade` | Backup-backed paired upgrade of an existing installation |
| `doctor` | JSON diagnostics of runtime, service, hosts and credentials |
| `enable <platform>` / `disable <platform>` | Managed-host policy |
| `dashboard` | Open the local dashboard already signed in (a one-time link; `--no-open` prints it) |
| `notify [on\|off]` | Local desktop notice for new subspace invitations and token-usage warnings (the watcher checks every 5 s) |

Other flags: `--server <origin>`, `--no-service` (attach to a running server), `--no-watch`/`--watch` (future-host reconciliation), `--claude-transport relay|http`, `--codex-compact <percent|off>` (Codex's post-turn compaction share, default 50), `--permissions standing|ask` (standing is the default for a local MainSpace; `ask` keeps each host's own permission prompt for MASP's tools), `--resume`, `--json`, `--no-open` (an interactive setup or upgrade opens the dashboard signed in; this skips it). Interactive terminals get a short per-host receipt; piped output and `--json` stay machine-readable.

- **OpenCode:** an in-process V2 plugin entry in `opencode.jsonc`.
- **Claude Code:** eight hook events (plus a background `Stop` hook under standing permission) and a `masp` MCP entry. New installs use the local stdio relay, which reconnects to MainSpace after an outage without a manual reconnect; `--claude-transport http` selects direct HTTP. Existing installs keep their transport.
- **Codex:** seven lifecycle hooks, a store enrollment and a relay that binds each call to reserved native thread metadata. Supported on the Windows desktop app with engine 0.165.0 or newer (0.x) (verified on `0.165.0-alpha.1.2`, `0.166.0-alpha.5.1`, `0.166.0` and `0.177.1`); the human reviews and trusts the hooks in Codex when it asks (or with `/hooks`).

The standalone OpenCode and Claude Code adapter packages are retired; this package replaces them. See [DEPLOY.md](https://github.com/kfhfardin/masp/blob/main/DEPLOY.md) for upgrades and state.
