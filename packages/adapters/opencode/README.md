# @kfhfardin/opencode-masp

The OpenCode adapter for [MASP](https://github.com/kfhfardin/masp): automatic session/subagent registration, history backfill, activity and roster context, 22 in-process tools, SubSpace delivery and native permission prompts in the requesting thread.

**Release status:** this workspace is a private build input to released `@kfhfardin/masp-adapter@0.9.0`. The standalone `@kfhfardin/opencode-masp` package is retired (2026-11-03); install `@kfhfardin/masp-adapter` instead. See the [release-status summary](https://github.com/kfhfardin/masp#implementation-and-release-status).

## Install

Install through the paired universal package:

```sh
npx --yes @kfhfardin/masp-adapter@0.9.0 setup --platform opencode
npx --yes @kfhfardin/masp-adapter@0.9.0 doctor
```

The universal package bundles this adapter and stages a durable runtime. Setup preserves unrelated `opencode.jsonc` settings and installs the server-origin-bound credential in `$MASP_DATA_DIR/opencode/auth.json` after MainSpace starts. A plugin entry alone does not provision credentials.

Setup writes a V2 plugin entry like:

```jsonc
{
  "plugins": [{
    "package": "C:/Users/ana/.masp/runtime/releases/0.9.0/node_modules/@kfhfardin/masp-adapter/dist/adapters/opencode",
    "options": { "server": "http://127.0.0.1:8787", "dataDir": "C:/Users/ana/.masp", "requestTimeoutMs": 5000 }
  }]
}
```

The historical standalone `@kfhfardin/opencode-masp` package remains in GitHub Packages. New installations use the universal path; see [DEPLOY.md](https://github.com/kfhfardin/masp/blob/main/DEPLOY.md).

## Options

| Option | Default | Meaning |
|---|---|---|
| `server` | `http://127.0.0.1:8787` | Target MainSpace origin; must match installed credential |
| `requestTimeoutMs` | `5000` | Per-attempt HTTP timeout |
| `roster.enabled`, `refreshMs`, `maxLines` | `true`, `30000`, `25` | Per-session context refresh and size. `shareWork` is retired and ignored: prompts are never shared (LLD 09 §16) |
| `tools.enabled` | `true` | In-process MASP tools |
| `dispatch.enabled`, `pollWaitS` | `true`, `25` | Dispatch delivery and long-poll duration |

Backfill uses `session.list` where available and a service-API fallback on older V2 builds. That registration compatibility does not guarantee native consent support on every old build. Participation requires both `permission.assert` and the forced-ask evaluate hook; unsupported prompting leaves the action pending. I34 and M5 record the verified behavior.

The user describes the room normally; the agent resolves IDs. Approved membership permits ordinary conversation, while secrets and governance retain separate native prompts. Private approval outcomes use the existing dispatch path. Log lines are prefixed `[masp]`; credentials and secret values must not be logged.
