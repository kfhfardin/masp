# @kfhfardin/opencode-masp

The OpenCode adapter for [MASP](https://github.com/kfhfardin/masp): automatic session/subagent registration, history backfill, activity and roster context, 22 in-process tools, SubSpace delivery and native permission prompts in the requesting thread.

**Release status:** 0.8.0 is published privately and installed locally, including native consent/authentication and outcome delivery. This workspace is a private build input to the unreleased universal `@kfhfardin/masp-adapter` distribution; the old published package is retained. See the [release-status summary](https://github.com/kfhfardin/masp#implementation-and-release-status).

## Install

Install a selected published server package and run:

```sh
masp setup --platform opencode
masp doctor --platform opencode
```

The server package already bundles this adapter. Setup copies it to `$MASP_DATA_DIR/opencode/`, preserves unrelated `opencode.jsonc` settings and installs the server-origin-bound credential in `opencode/auth.json`. Start the authenticated MainSpace before setup so its platform key exists. A plugin entry alone does not provision credentials.

Setup writes a V2 plugin entry like:

```jsonc
{
  "plugins": [{
    "package": "C:/Users/ana/.masp/opencode",
    "options": { "server": "http://127.0.0.1:8787", "requestTimeoutMs": 5000 }
  }]
}
```

The standalone `@kfhfardin/opencode-masp` package is also distributed privately through GitHub Packages. It still needs the matching MainSpace credential/configuration. Prefer the bundled setup path; see [DEPLOY.md](https://github.com/kfhfardin/masp/blob/main/DEPLOY.md).

## Options

| Option | Default | Meaning |
|---|---|---|
| `server` | `http://127.0.0.1:8787` | Target MainSpace origin; must match installed credential |
| `requestTimeoutMs` | `5000` | Per-attempt HTTP timeout |
| `roster.enabled`, `refreshMs`, `maxLines`, `shareWork` | `true`, `30000`, `25`, `true` | Per-session context refresh, size and live work-line sharing |
| `tools.enabled` | `true` | In-process MASP tools |
| `dispatch.enabled`, `pollWaitS` | `true`, `25` | Dispatch delivery and long-poll duration |

Backfill uses `session.list` where available and a service-API fallback on older V2 builds. That registration compatibility does not guarantee native consent support on every old build. Participation requires both `permission.assert` and the forced-ask evaluate hook; unsupported prompting leaves the action pending. I34 and M5 record the verified behavior.

The user describes the room normally; the agent resolves IDs. Approved membership permits ordinary conversation, while secrets and governance retain separate native prompts. Private approval outcomes use the existing dispatch path. Log lines are prefixed `[masp]`; credentials and secret values must not be logged.
