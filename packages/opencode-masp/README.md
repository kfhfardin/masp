# opencode-masp

OpenCode plugin for [MASP](https://github.com/kfhfardin/masp). Registers every OpenCode session, subagents included, with a MainSpace the moment it is created, and backfills your existing sessions on first start.

## Install

Run a MainSpace (`npx masp serve`, or Docker; see the [main README](https://github.com/kfhfardin/masp#readme)), then:

```jsonc
// ~/.config/opencode/opencode.jsonc
{ "plugins": ["opencode-masp"] }
```

```bash
opencode service restart
```

Open http://127.0.0.1:8787/.

## Options

```jsonc
{ "plugins": [{ "package": "opencode-masp", "options": { "server": "http://127.0.0.1:8787", "requestTimeoutMs": 5000 } }] }
```

| Option | Default | Meaning |
|---|---|---|
| `server` | `http://127.0.0.1:8787` | MainSpace base URL (use your team's URL for a shared MainSpace) |
| `requestTimeoutMs` | `5000` | Per-attempt HTTP timeout |

Requires OpenCode 2.2.0 or newer for backfill of existing sessions; older builds register new sessions live and log one warning. Log lines are prefixed `[masp]` in OpenCode's server log. The plugin never stores or logs the agent key.
