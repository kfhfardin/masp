# @kfhfardin/masp

MainSpace, the server half of [MASP](https://github.com/kfhfardin/masp): a self-hosted registry where every agent session is visible the moment it opens. One process, one SQLite file, no third-party service. This package also contains the OpenCode plugin and the `masp setup` command, so it is the only thing to install.

Distributed privately: you need read access to the repository.

```bash
gh release download v0.6.0 -R kfhfardin/masp -p 'kfhfardin-masp-*.tgz'
npm i -g ./kfhfardin-masp-0.6.0.tgz
masp setup          # adapters into ~/.masp/<platform>/, opencode.jsonc and ~/.claude/settings.json edited, login service started, OpenCode restarted, dashboard opened
```

| Command | What it does |
|---|---|
| `masp setup [--server URL] [--port N] [--no-service] [--no-restart] [--no-open]` | The whole install, idempotent |
| `masp serve` | Run MainSpace in the foreground |
| `masp doctor [--server URL]` | Check server, service, plugin files, OpenCode config and version |
| `masp service install \| uninstall \| status` | The login service on its own |

| Variable | Default | Meaning |
|---|---|---|
| `MASP_PORT` | `8787` | Listen port |
| `MASP_HOST` | `127.0.0.1` | Listen address; non-loopback needs `MASP_ALLOW_REMOTE=1` (this release has no authentication; put a proxy in front) |
| `MASP_DATA_DIR` | `~/.masp` | Where `masp.db`, the plugin copy, the pid file and the service log live |
| `MASP_LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` |

API: `POST /v1/agents`, `GET /v1/agents`, `GET /v1/agents/{id}`, `GET /v1/events`, `GET /v1/principal`, `GET /healthz`. Full reference, Docker image and compose file in the [main README](https://github.com/kfhfardin/masp#readme) and [DEPLOY.md](https://github.com/kfhfardin/masp/blob/main/DEPLOY.md).
