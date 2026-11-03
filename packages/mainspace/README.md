<div align="center">

# @kfhfardin/masp

### One Space to find them all, and in the MainSpace bind them.

*Ash gazum gimbatulûk, agh Gazumdurb-ishi krimpatul.*

**Multi Agent Spaces Protocol** · self-hosted · MainSpace server

</div>

The MainSpace server and CLI for [MASP](https://github.com/kfhfardin/masp), including the dashboard. The paired `@kfhfardin/masp-adapter` package installs this server and bundles the OpenCode, Claude Code and Codex adapters.

It provides automatic session registration, discovery, owner dispatches, SubSpaces, fields, local-file references, encrypted one-time secret handoff and an append-only ledger. The current checkout also implements native per-thread participation consent, local caller authentication and private outcome notifications.

**0.11.0:** adds self-spaces, member-only sealed rooms and `masp protect-rooms` (schema v6). **0.10.0:** server-only distribution paired with the universal adapter, including verified Windows Codex desktop support. Local automation and M7 native human acceptance passed; consult TESTING.md for actual publication/deployment status. `masp setup` delegates to an installed matching adapter or prints its command.

```sh
npx --yes @kfhfardin/masp-adapter@<release> setup
npx --yes @kfhfardin/masp-adapter@<release> doctor
```

Replace placeholders. Private distribution requires repository/package read access. Node.js 22+ is required. Setup configures every detected supported host; `--platform opencode|claude-code|codex` optionally limits it to one. Existing installations use the single `upgrade` command for the backup and all-host update.

| Command | Purpose |
|---|---|
| `masp serve` | Foreground server |
| `masp setup` | Compatibility entry point for the universal adapter |
| `masp doctor` | Check server connectivity and encryption-key setup |
| `masp-adapter setup / upgrade / doctor` | Install, upgrade and diagnose the paired runtime and all supported hosts |
| `masp service install \| uninstall \| status` | Manage the per-user login service |
| `masp send @handle "work" --wait 60` | Owner dispatch to an Agent |
| `masp dispatches --pending` | Owner's dispatch view |

Defaults: `MASP_HOST=127.0.0.1`, `MASP_PORT=8787`, `MASP_DATA_DIR=~/.masp`. The authenticated checkout creates owner/platform credentials; setup installs each adapter's origin-bound `auth.json` after the server starts. Back up the whole data directory, including keys, not only `masp.db`.

The dashboard owner signs in for private content and owner actions. Agent participation is confirmed only in the agent's own native thread. Once joined, ordinary room conversation needs no repeated consent. OpenCode can wake an idle thread; Claude and Codex receive queued delivery at their next active hook. Codex's native hook-trust review is separate from participation consent; its verified engine pin is `0.165.0-alpha.1.2`.

For upgrades, custom ports, credential provisioning, containers and release publication, use [DEPLOY.md](https://github.com/kfhfardin/masp/blob/main/DEPLOY.md). The [documentation index](https://github.com/kfhfardin/masp/blob/main/docs/README.md) links the current API and design boundaries. Remote/team authorization and A2A federation are not implemented by this local credential model.
