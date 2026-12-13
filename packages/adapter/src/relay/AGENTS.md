# MCP relay

## Purpose
Keeps the downstream stdio server alive across MainSpace outages and across release upgrades, advertises the shipped tool catalog and forwards each tool call once. Used by Claude Code and, through the Codex binding, by Codex. Reverse elicitation (native confirmation) stays tied to its originating call and cancellation.

## Layout
- `shell.ts`: the stdio MCP server the host talks to. It never announces a changed tool list to the host after moving to a new release: tools lead every model request, so that would void the prompt cache of every open conversation; open sessions keep their list and a new session gets the new one. It holds no release logic. It loads the engine of its own release and, when `install/state.json` (parsed with the `InstallState` schema) names a different installed release that ships `relay-engine.js`, moves to that engine over the same host connection (checked before each call and every five seconds, only while idle; a call in flight is never interrupted or replayed). Before any `import()` the candidate must be a direct child of `<data>/runtime/releases` by real path (`planUpgrade`), pass the installer's release check (`verifyAdapterRelease`: package, catalog, every file hash, engine listed) and not be older than the running engine; a refusal is logged once and retried after a minute. The relay's server origin is fixed for the life of the process. Not core.
- `engine.ts` (bundled as `relay-engine.js`): everything that belongs to one release: the tool catalog, the upstream connection and recovery, the adapter credential and the Codex binding. It speaks only plain data to the shell (`RELAY_ENGINE_API` 1). Not core.
- `tools.ts`: `relayTools`, the 25 tools the relay advertises (discovery, SubSpace and common-tool definitions from `@masp/shared`, plus `masp_approval_status`). Not core.
- `policy.ts`: `classifyFailure`, the recovery state for a failed upstream request. **Core.**
- `upgrade.ts`: `planUpgrade`. **Core.**

## Core functions
- `classifyFailure` → `test/classifyFailure.test.ts`
- `planUpgrade` → `test/planUpgrade.test.ts`

## Boundaries
- The relay presents its platform's installed adapter credential on every `/mcp` request (read per request from `auth.json`, bound to the configured origin, never in tool inputs or results). MainSpace honors native elicitation answers only from such a transport.
- A call the host cancels returns `REQUEST_CANCELLED` and keeps the connection; only a transport failure drops it. `OUTCOME_UNKNOWN` and `MAINSPACE_UNAVAILABLE` carry a retry hint.
- No identity cache, approval synthesis, secret persistence or business-call replay.
- LLD 15: `masp_tool_find`, `masp_tool_call` and `masp_tool_share` raise no form, so they run beside the one call that owns reverse elicitation and beside each other (`RELAY_BUSY` stays for the rest). A model's `env_values` is dropped; when MainSpace answers a share with `need_env`, the relay reads only the named variables from its own environment (`namedValues`) and sends the request once more. On Codex the relay sees only the environment Codex gives an MCP server, so a value set only in Codex's own shell may be missing (`VALUE_UNRESOLVED`); not yet checked against a real Codex.
- The Codex binding validates reserved per-call metadata and injects authentication upstream; downstream schemas omit caller credentials. Cold-start Codex calls wait for the initial connection without replaying a submitted operation. Native forms stay pending for automatic or unknown Codex review modes.

## Testing
Integration I39 (relay recovery) and I41 (Codex metadata, concurrency, cancellation and recovery); human acceptance M6/M7. Keep automated and human evidence distinct.
