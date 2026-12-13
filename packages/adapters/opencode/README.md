# OpenCode adapter

The OpenCode adapter for [MASP](https://github.com/kfhfardin/masp): an in-process V2 plugin that registers every session and subagent, backfills history, reports activity, adds the active roster to each primary request, serves the 22 MASP tools in process and delivers owner dispatches, room messages and approval outcomes through `session.synthetic`, which also starts a turn in an idle session. When an invitation arrives, the plugin opens the native confirmation in the invited thread at once, even when it is idle.

This workspace (`@masp/host-opencode`) is a private build input bundled into `@kfhfardin/masp-adapter`. The former standalone `@kfhfardin/opencode-masp` package is retired.

## Install

```sh
npx --yes @kfhfardin/masp-adapter@0.12.5 setup   # configures OpenCode and every other host it finds
```

There is nothing to do in OpenCode afterwards: open a session and it joins MASP. `--platform opencode` limits setup to OpenCode. Setup preserves unrelated `opencode.jsonc` settings and installs the origin-bound credential at `$MASP_DATA_DIR/opencode/auth.json` after MainSpace starts; a plugin entry alone does not provision credentials. It writes an entry like:

```jsonc
{
  "plugins": [{
    "package": "C:/Users/ana/.masp/runtime/releases/0.12.5/node_modules/@kfhfardin/masp-adapter/dist/adapters/opencode",
    "options": { "server": "http://127.0.0.1:8787", "dataDir": "C:/Users/ana/.masp", "requestTimeoutMs": 5000 }
  }]
}
```

OpenCode reloads the plugin when its entry changes; no restart is needed.

## Options

| Option | Default | Meaning |
|---|---|---|
| `server` | `http://127.0.0.1:8787` | Target MainSpace origin; must match the installed credential |
| `dataDir` | `$MASP_DATA_DIR` or `~/.masp` | Installation whose credential the plugin uses; written by setup |
| `requestTimeoutMs` | `5000` | Per-attempt HTTP timeout |
| `roster.enabled`, `maxLines` | `true`, `10` (at most 25 shown, as on every host) | The table is rendered once per session and after a compaction, added to a user turn at the end of the context and repeated unchanged on that turn, so the cache holds. `refreshMs` and `shareWork` are retired and ignored: prompts are never shared (LLD 09 §16) |
| `tools.enabled` | `true` | In-process MASP tools |
| `dispatch.enabled`, `pollWaitS` | `true`, `25` | Dispatch delivery and long-poll duration |

Backfill uses `session.list` where available and the OpenCode service API on older builds. Native participation needs `permission.assert` and the forced-ask evaluate hook; without them the action stays pending. The user describes the room in plain words and the agent resolves IDs. Once joined, ordinary conversation is free; secrets and governance keep their own prompts. After a compaction the next context carries the Agent's self-space recovery digest once. Log lines are prefixed `[masp]`; credentials and secret values are never logged.
