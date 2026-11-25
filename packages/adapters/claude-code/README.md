# Claude Code adapter

The Claude Code hook adapter for [MASP](https://github.com/kfhfardin/masp). Claude Code has no in-process plugin API, so this adapter is a single hook script that Claude Code runs at lifecycle events, plus the local stdio MCP relay that serves the 22 MASP tools.

This workspace (`@masp/host-claude-code`) is a private build input bundled into `@kfhfardin/masp-adapter`. The former standalone `@kfhfardin/claude-code-masp` package is retired.

```sh
npx --yes @kfhfardin/masp-adapter@0.12.2 setup   # configures Claude Code and every other host it finds
```

New sessions use MASP at once. In a session that was already open during setup, run `/mcp` and reconnect `masp` once; later upgrades need nothing. `--platform claude-code` limits setup to Claude Code.

**Auto mode.** Claude Code's auto mode cannot review MASP tool calls, because the `PreToolUse` hook binds each call to its session after auto mode has checked it, so those calls are refused while it is on (observed on 2.1.325). Switch auto mode off (Shift+Tab) to use MASP tools in that session; registration, context, delivery and token usage keep working either way.

## What it installs

- A durable versioned hook/relay runtime and stable launcher, with adapter state and `meta.json` under `$MASP_DATA_DIR/claude-code/`.
- `auth.json`, bound to the configured MainSpace origin, once the local server has created its platform credential.
- A user-scoped MCP entry named `masp`. New installs use the local stdio relay, which reconnects to `<server>/mcp` after a MainSpace outage without a manual reconnect; `--claude-transport http` selects direct HTTP.
- Seven hook events in Claude Code settings, preserving unrelated settings. `SessionStart`, `UserPromptSubmit`, `Stop` and `PreToolUse` are synchronous; `SubagentStart`, `SubagentStop` and `SessionEnd` are asynchronous.

The hooks register sessions and subagents, backfill retained transcripts (metadata only), report activity without prompt text, and inject the identity line, roster and pending dispatches as context. After a compaction (`SessionStart` with source `compact`) the next context carries the Agent's self-space recovery digest once. `PreToolUse` binds MASP tool calls to the actual session or subagent and adds a short-lived token; it does not approve anything.

## Confirmation and delivery

MASP actions that need consent show a native confirmation form in the caller's thread. **Allow** is preselected; **Accept** submits it and **Decline** refuses it. The agent handles internal IDs and can resume its latest pending confirmation. Once joined, ordinary messages and fields need no repeated consent; secrets and governance keep separate prompts. A tool allowlist is not consent, and a client without a working native form leaves the action pending.

Delivery happens at the session's next hook: context on `SessionStart` and `UserPromptSubmit`, or a bounded `Stop` continuation within the wake budget. An invitation arrives with the shared invitation frame, and the agent's `masp_subspace_accept` opens the confirmation. A completely idle session is not woken; it receives pending work at its next turn.

Transcript backfill reads only files Claude Code still retains; MASP keeps the records it has received. See [DEPLOY.md](https://github.com/kfhfardin/masp/blob/main/DEPLOY.md) for credentials, upgrades and backup.
