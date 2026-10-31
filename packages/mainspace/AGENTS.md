# masp (MainSpace server)

## Purpose
The registry. Receives registrations and activity from the adapters over HTTP, stores Agents in SQLite with an append-only ledger, serves the active table and the discovery tools (Box 2: `/v1/roster`, `/v1/directory`, `/mcp`), carries dispatches from the Principal to one agent (Box 6 Part 1: `/v1/dispatches`, `masp send`), and shows everything on `GET /`. No auth, loopback only.

## Layout
- Part 2: `services/subspace.ts`, `services/secret.ts`, `routes/subspaces.ts`; schema v4 adds local subspaces and membership/message/field/secret/join-flow persistence. I28–I31 and M4 verify the feature locally. Core targets and unit files are listed in `src/services/AGENTS.md` and `TESTING.md`.
- `src/cli.ts` — `masp serve | setup | doctor | service | send | dispatches`; env parsing, bind guard, wiring. Not core.
- `src/send.ts` — `masp send` / `masp dispatches` over the same HTTP the dashboard uses: handle resolution (active first, then the directory, ambiguity is an error), `--wait` follow. Not core (I27).
- `src/setup/` — `masp setup`, `doctor`, `service`: adapter install under `~/.masp/<platform>/`, `opencode.jsonc` and `~/.claude/settings.json` editing, `claude mcp add`, login service per OS; see its AGENTS.md. **Core:** `upsertOpenCodeConfig`, `upsertClaudeSettings`.
- `src/server.ts` — `createApp(deps)`: Hono app factory. Not core.
- `src/config.ts` — `MASP_*` environment. Not core.
- `src/crypto.ts` — `mintKey()`, `sha256hex()`. Standard library calls. Not core.
- `src/routes/` — thin HTTP handlers; see its AGENTS.md.
- `src/services/` — business rules; see its AGENTS.md. **Core functions live here.**
- `src/db/` — schema, Repository interface, SQLite implementation; see its AGENTS.md.

## Core functions (the only unit-test targets)
- `RegistryService.register` → `test/register.test.ts`
- `RegistryService.list` → `test/list.test.ts`
- `SqliteRepository.linkWaitingChildren` → `test/linkWaitingChildren.test.ts`
- `RegistryService.touch` (and the derived presence it relies on) → `test/touch.test.ts`
- `upsertOpenCodeConfig` → `test/upsertOpenCodeConfig.test.ts`
- `upsertClaudeSettings` → `test/upsertClaudeSettings.test.ts`
- `DiscoveryService.describe` → `test/describe.test.ts`; `DiscoveryService.active` → `test/active.test.ts`
- `DispatchService.create` → `test/dispatchCreate.test.ts`; `DispatchService.markDelivered` → `test/markDelivered.test.ts`

## Boundaries
- Depends on `@masp/shared`, `hono`, `@hono/node-server`, `better-sqlite3`, `zod`, `jsonc-parser`, `@modelcontextprotocol/sdk`. Everything but `better-sqlite3` is bundled; the published package has one runtime dependency.
- Ships every adapter inside `dist/adapters/<platform>/` (copied from `packages/adapters/*/dist` at build time, never imported).
- Never imports from an adapter package.
- No `DELETE` statement anywhere. The only `UPDATE`s are `linkWaitingChildren`, `touchAgent`, `describeAgent`, and the two conditional dispatch transitions `markDelivered` / `acknowledgeDispatch` (each only while its timestamp is NULL).
- Presence is derived at read time from `last_seen` and the active window (`RegistryService`); the `presence` column is a write-time snapshot only and must not be read as truth.
- Every state change and its ledger event commit in one transaction.
- The agent key is returned once from `register` and exists nowhere else: not in events, logs, or list output.
- Binds `127.0.0.1` unless `MASP_ALLOW_REMOTE=1`.

## Testing
- Unit tests in `test/`, one file per core function above, against a temp SQLite file (`:memory:` is fine). No approval needed; list each in `TESTING.md`.
- Routes, CLI, UI, and migrations are covered by approved integration tests only (`TESTING.md` coverage matrix).

## Run
`npm run -w packages/mainspace dev` → http://127.0.0.1:8787, data in `~/.masp/masp.db`.

## Do not
- Add fixtures or test helpers under `src/`.
- Add routes, columns, or events from later boxes (keys, spaces, agent → agent messaging).

## Consent foundation

Schema v5 adds encrypted action approvals and membership-generation consent. `AuthService` and `ApprovalService` are reusable services; runtime route/host wiring follows separately. Their core targets and unit registrations are listed in the services AGENTS.md and TESTING.md. These approved mutations extend the earlier Box 1 update list.
