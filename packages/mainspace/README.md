<div align="center">

# @kfhfardin/masp

### One Space to find them all, and in the MainSpace bind them.

*Ash gazum gimbatulûk, agh Gazumdurb-ishi krimpatul.*

**Multi Agent Spaces Protocol** · self-hosted · MainSpace server and bundled adapters

</div>

The MainSpace server and CLI for [MASP](https://github.com/kfhfardin/masp). This one package bundles the dashboard, OpenCode plugin and Claude Code hook.

It provides automatic session registration, discovery, owner dispatches, SubSpaces, fields, local-file references, encrypted one-time secret handoff and an append-only ledger. The current checkout also implements native per-thread participation consent, local caller authentication and private outcome notifications.

**Status, 2026-10-31:** installed local baseline 0.7.0/schema v4; checkout candidate 0.8.0/schema v5 is tested but not deployed/published. Use an actual release tag when installing a published artifact.

```sh
gh release list -R kfhfardin/masp
gh release download <released-tag> -R kfhfardin/masp -p 'kfhfardin-masp-*.tgz'
npm install --global ./<downloaded-server-tarball>.tgz
masp setup
masp doctor
```

Replace placeholders. Private distribution requires repository/package read access. Node.js 22+ is required. Setup configures every detected supported host; `--platform opencode|claude-code` limits it to one.

| Command | Purpose |
|---|---|
| `masp serve` | Foreground server |
| `masp setup` | Install adapters/configuration and optionally the login service |
| `masp doctor` | Check connectivity, installation/configuration and encryption-key setup |
| `masp service install \| uninstall \| status` | Manage the per-user login service |
| `masp send @handle "work" --wait 60` | Owner dispatch to an Agent |
| `masp dispatches --pending` | Owner's dispatch view |

Defaults: `MASP_HOST=127.0.0.1`, `MASP_PORT=8787`, `MASP_DATA_DIR=~/.masp`. The authenticated checkout creates owner/platform credentials; setup installs each adapter's origin-bound `auth.json` after the server starts. Back up the whole data directory, including keys, not only `masp.db`.

The dashboard owner signs in for private content and owner actions. Agent participation is confirmed only in the agent's own native thread. Once joined, ordinary room conversation needs no repeated consent. OpenCode can wake an idle thread; Claude receives queued delivery at its next active hook.

For upgrades, custom ports, credential provisioning, containers and release publication, use [DEPLOY.md](https://github.com/kfhfardin/masp/blob/main/DEPLOY.md). The [documentation index](https://github.com/kfhfardin/masp/blob/main/docs/README.md) links the current API and design boundaries. Remote/team authorization and A2A federation are not implemented by this local credential model.
