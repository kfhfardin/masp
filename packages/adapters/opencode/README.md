# @kfhfardin/opencode-masp

OpenCode plugin for [MASP](https://github.com/kfhfardin/masp). Registers every OpenCode session, subagents included, with a MainSpace the moment it is created, and backfills your existing sessions on first start.

## Install

Distributed privately on GitHub Packages: you need read access to the repository and `@kfhfardin:registry=https://npm.pkg.github.com` plus a `read:packages` token in `~/.npmrc` (see [DEPLOY.md](https://github.com/kfhfardin/masp/blob/main/DEPLOY.md)); OpenCode's plugin installer reads the same file.

Run a MainSpace (`npx @kfhfardin/masp serve`, or the Docker image; see the [main README](https://github.com/kfhfardin/masp#readme)), then:

```jsonc
// ~/.config/opencode/opencode.jsonc
{ "plugins": ["@kfhfardin/opencode-masp"] }
```

```bash
opencode service restart
```

Open http://127.0.0.1:8787/.

## Options

```jsonc
{ "plugins": [{ "package": "@kfhfardin/opencode-masp", "options": { "server": "http://127.0.0.1:8787", "requestTimeoutMs": 5000 } }] }
```

| Option | Default | Meaning |
|---|---|---|
| `server` | `http://127.0.0.1:8787` | MainSpace base URL (use your team's URL for a shared MainSpace) |
| `requestTimeoutMs` | `5000` | Per-attempt HTTP timeout |

Works on any OpenCode 2.x: existing sessions are backfilled through `ctx.session.list` on 2.2.0+ and through the background service's HTTP API on older builds. Log lines are prefixed `[masp]` in OpenCode's server log. The plugin never stores or logs the agent key.
