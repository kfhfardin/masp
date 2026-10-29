# masp (MainSpace server)

## Purpose
The registry. Receives registrations from plugins over HTTP, stores Agents in SQLite with an append-only ledger, and shows them on `GET /` and `GET /v1/agents`. Box 1 scope only (LLD §1): registration, no auth, loopback only.

## Layout
- `src/cli.ts` — `masp serve | setup | doctor | service`; env parsing, bind guard, wiring. Not core.
- `src/setup/` — `masp setup`, `doctor`, `service`: plugin install to `~/.masp/plugin`, `opencode.jsonc` editing, login service per OS; see its AGENTS.md. **One core function:** `upsertOpenCodeConfig`.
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

## Boundaries
- Depends on `@masp/shared`, `hono`, `@hono/node-server`, `better-sqlite3`, `zod`, `jsonc-parser`. Everything but `better-sqlite3` is bundled; the published package has one runtime dependency.
- Ships the OpenCode plugin inside `dist/plugin/` (copied from `packages/opencode-masp/dist` at build time, never imported).
- Never imports from `packages/opencode-masp`.
- No `DELETE` statement anywhere. The only `UPDATE`s are `linkWaitingChildren` and `touchAgent`.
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
- Add routes, columns, or events from later boxes.
