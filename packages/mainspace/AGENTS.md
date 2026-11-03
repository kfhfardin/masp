# masp (MainSpace server)

## Purpose
The MainSpace server: authenticated adapter registration/activity, discovery, owner dispatch, SubSpaces, native-consent enforcement, private outcome notifications and the dashboard. Released/local 0.9.0 uses SQLite/schema v5; loopback by default. Domain/host acceptance and the backup-backed 0.8.0 → 0.9.0 rollout are recorded in TESTING.md and DEPLOY.md.

## Layout

LLD 08 / 0.9.0: the server artifact no longer bundles host adapters. `masp setup` delegates to an installed matching universal adapter or prints its command; `masp doctor` is server-only. `verify-state` uses `db/verify.ts` for read-only integrity/baseline checks. Legacy helper functions remain for compatibility/unit targets; new installation lives in `packages/adapter`, never imported by this server. I36/I38/I39, M6 and migrated host fixtures passed in the documented scope. Historical bundling statements below describe released 0.8.0.
- `src/services/subspace.ts`, `src/services/secret.ts`, `src/routes/subspaces.ts`: room state and encrypted secrets. `src/services/auth.ts`, `src/services/approval.ts`, `src/routes/approvals.ts`: local identities, guarded actions and outcome collection. Schema v4 introduced SubSpaces; v5 adds approval/consent records. Complete service core targets are in `src/services/AGENTS.md` and TESTING.md.
- `src/cli.ts` — `masp serve | setup | doctor | service | send | dispatches`; env parsing, bind guard, wiring. Not core.
- `src/protect.ts` — `masp protect-rooms --backup-dir`: LLD 09 §15.6 one-time migration (service must be stopped; verified backup with keys; `sealExistingRooms`; `verify-state` against the backup). Not core.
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
- SubSpace, shared-file, authentication and approval core functions: the complete list and file mapping are maintained in `src/services/AGENTS.md`.

## Boundaries
- Depends on `@masp/shared`, `hono`, `@hono/node-server`, `better-sqlite3`, `zod`, `jsonc-parser`, `@modelcontextprotocol/sdk`. Everything but `better-sqlite3` is bundled; the published package has one runtime dependency.
- Ships every adapter inside `dist/adapters/<platform>/` (copied from `packages/adapters/*/dist` at build time, never imported).
- Never imports from an adapter package.
- No SQL `DELETE`. Allowed conditional state updates are enumerated in `src/db/AGENTS.md`; every domain transition commits its ledger event in the same transaction.
- Presence is derived at read time from `last_seen` and the active window (`RegistryService`); the `presence` column is a write-time snapshot only and must not be read as truth.
- Every state change and its ledger event commit in one transaction.
- The agent key is returned once from `register` and exists nowhere else: not in events, logs, or list output.
- Defaults to `127.0.0.1`; a configured non-loopback `MASP_HOST` also requires `MASP_ALLOW_REMOTE=1`. This does not implement multi-user/remote credential provisioning.

## Testing
- Unit tests in `test/`, one file per core function above, against a temp SQLite file (`:memory:` is fine). No approval needed; list each in `TESTING.md`.
- Routes, CLI, UI, and migrations are covered by approved integration tests only (`TESTING.md` coverage matrix).

## Run
`npm run -w packages/mainspace dev` uses `MASP_*` environment/defaults. Use an isolated data directory and unused port alongside the installed service. Runtime state includes credentials and encryption keys as well as `masp.db`.

## Do not
- Add fixtures or test helpers under `src/`.
- Add unapproved future features: capability-key delegation/OAuth, artifacts, project-workspace tables, idle-Claude wake-up, federation or alternative databases.
