# @kfhfardin/claude-code-masp

The Claude Code hook adapter for [MASP](https://github.com/kfhfardin/masp). This workspace is a private build input; the standalone `@kfhfardin/claude-code-masp` package is retired (2026-11-03). It ships inside released `@kfhfardin/masp-adapter@0.9.0`, which bundles the hook and default recovery relay.

```sh
npx --yes @kfhfardin/masp-adapter@0.9.0 setup --platform claude-code
npx --yes @kfhfardin/masp-adapter@0.9.0 doctor
```

Use a published paired release. Version 0.9.0/schema v5 is published privately and locally deployed with seven hooks and the stdio relay. Existing Claude sessions may need one configuration reload/reconnect to adopt the new transport.

## What it installs

- A durable versioned hook/relay runtime and stable launcher, with retained adapter state and `meta.json` under `$MASP_DATA_DIR/claude-code/`.
- `auth.json`, bound to the configured MainSpace origin, after the local server has created its platform credential.
- A user-scoped stdio MCP entry named `masp`; its local relay reconnects upstream to `<server>/mcp`. Direct HTTP remains an explicit option.
- Seven hook events in Claude settings, preserving unrelated settings. `SessionStart`, `UserPromptSubmit`, `Stop` and `PreToolUse` are synchronous; `SubagentStart`, `SubagentStop` and `SessionEnd` are asynchronous.

The hooks register sessions and subagents, backfill retained transcripts, report activity and inject roster/dispatch context. `PreToolUse` binds MASP calls to the actual native session/subagent and injects its short-lived token; it does not approve participation.

## Confirmation and delivery

MCP tools use a native confirmation in the caller's thread. **Allow** is preselected; **Accept** submits it, while **Decline** refuses it. The agent handles internal IDs and can resume its latest pending confirmation without asking the user to copy one. Once joined, ordinary messages, fields and file references do not require repeated consent. Secrets and governance retain separate prompts.

Tool allowlists do not replace consent. Clients without a working native form remain pending. An entirely idle Claude session is not remotely awakened: pending messages and approval outcomes arrive at its next active hook. `Stop` can continue a finishing turn within the configured wake budget.

Transcript backfill reads metadata from files Claude still retains; it cannot recover transcripts already removed by Claude's own retention policy. MASP retains the records it has received.

See [DEPLOY.md](https://github.com/kfhfardin/masp/blob/main/DEPLOY.md) for credentials, upgrades and state backup; [TESTING.md](https://github.com/kfhfardin/masp/blob/main/TESTING.md) distinguishes the built-hook/MCP harness from real-human M5 checks.
