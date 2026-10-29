# db

## Purpose
Persistence. `schema.sql` is the schema; `repository.ts` is the interface the services use; `sqlite.ts` implements it with `better-sqlite3`. A later box adds a Postgres implementation of the same interface (HLD §15.4) without touching services.

## Core functions (the only unit-test targets)
- `SqliteRepository.linkWaitingChildren` → `test/linkWaitingChildren.test.ts` — the only `UPDATE` in the codebase; must touch exactly the waiting rows for one parent and return them.

Everything else here is a prepared statement or a one-line mapping and is exercised by the `register` and `list` tests.

## Boundaries
- Only `services/` may import from here. `routes/` never touches the database.
- No `DELETE`. Ever. No `UPDATE` other than `linkWaitingChildren` and `touchAgent` (monotonic: `MAX(last_seen, ?)`; `title = COALESCE(?, title)`).
- Migrations are forward-only and idempotent (`CREATE ... IF NOT EXISTS`); `schema_version` records the applied version.
- `agent_key_hash` is written once and never read back out of the repository in Box 1.
- Busy timeout 5 s; WAL mode; foreign keys on.

## Testing
Open a temp file or `:memory:`, call `migrate()`, exercise through `RegistryService` or directly for `linkWaitingChildren`.

## Do not
- Add columns or tables from later boxes.
- Put SQL in services.
