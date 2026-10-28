# @kfhfardin/masp

MainSpace, the server half of [MASP](https://github.com/kfhfardin/masp): a self-hosted registry where every agent session is visible the moment it opens. One process, one SQLite file, no third-party service.

Distributed privately on GitHub Packages: you need read access to the repository and `@kfhfardin:registry=https://npm.pkg.github.com` plus a `read:packages` token in `~/.npmrc` (see [DEPLOY.md](https://github.com/kfhfardin/masp/blob/main/DEPLOY.md)).

```bash
npx @kfhfardin/masp serve
# MainSpace 0.1.0 listening on http://127.0.0.1:8787  (data: ~/.masp/masp.db)
```

Then add `"@kfhfardin/opencode-masp"` to `plugins` in `~/.config/opencode/opencode.jsonc`, restart OpenCode, and open http://127.0.0.1:8787/ for the dashboard.

| Variable | Default | Meaning |
|---|---|---|
| `MASP_PORT` | `8787` | Listen port |
| `MASP_HOST` | `127.0.0.1` | Listen address; non-loopback needs `MASP_ALLOW_REMOTE=1` (this release has no authentication; put a proxy in front) |
| `MASP_DATA_DIR` | `~/.masp` | Where `masp.db` lives |
| `MASP_LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` |

API: `POST /v1/agents`, `GET /v1/agents`, `GET /v1/agents/{id}`, `GET /v1/events`, `GET /v1/principal`, `GET /healthz`. Full reference, Docker image and compose file in the [main README](https://github.com/kfhfardin/masp#readme) and [DEPLOY.md](https://github.com/kfhfardin/masp/blob/main/DEPLOY.md).
