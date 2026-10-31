# @kfhfardin/claude-code-masp

The Claude Code hook adapter for [MASP](https://github.com/kfhfardin/masp). The server package bundles this hook, so the normal installation is:

The following commands describe released 0.8.0. In the unreleased LLD 08 checkout this workspace is a private build input to `@kfhfardin/masp-adapter`, which owns installation, the hook bundle and the opt-in recovery relay. Integration/native acceptance is pending.

```sh
masp setup --platform claude-code
masp doctor --platform claude-code
```

Use a selected published server version. The 0.8.0/schema-v5 consent/authentication release is published privately and installed locally with its matching seven-hook configuration. Existing Claude sessions may need configuration reload or a new session to pick up newly added hooks.

## What it installs

- `$MASP_DATA_DIR/claude-code/hook.js`, adapter state and `meta.json`.
- `auth.json`, bound to the configured MainSpace origin, after the local server has created its platform credential.
- A user-scoped HTTP MCP entry named `masp`, pointing at `<server>/mcp`.
- Seven hook events in Claude settings, preserving unrelated settings. `SessionStart`, `UserPromptSubmit`, `Stop` and `PreToolUse` are synchronous; `SubagentStart`, `SubagentStop` and `SessionEnd` are asynchronous.

The hooks register sessions and subagents, backfill retained transcripts, report activity and inject roster/dispatch context. `PreToolUse` binds MASP calls to the actual native session/subagent and injects its short-lived token; it does not approve participation.

## Confirmation and delivery

MCP tools use a native confirmation in the caller's thread. **Allow** is preselected; **Accept** submits it, while **Decline** refuses it. The agent handles internal IDs and can resume its latest pending confirmation without asking the user to copy one. Once joined, ordinary messages, fields and file references do not require repeated consent. Secrets and governance retain separate prompts.

Tool allowlists do not replace consent. Clients without a working native form remain pending. An entirely idle Claude session is not remotely awakened: pending messages and approval outcomes arrive at its next active hook. `Stop` can continue a finishing turn within the configured wake budget.

Transcript backfill reads metadata from files Claude still retains; it cannot recover transcripts already removed by Claude's own retention policy. MASP retains the records it has received.

See [DEPLOY.md](https://github.com/kfhfardin/masp/blob/main/DEPLOY.md) for credentials, upgrades and state backup; [TESTING.md](https://github.com/kfhfardin/masp/blob/main/TESTING.md) distinguishes the built-hook/MCP harness from real-human M5 checks.
