# db

## Purpose
Persistence. `schema.sql` is the schema; `repository.ts` is the interface the services use; `sqlite.ts` implements it with `better-sqlite3`. A later box adds a Postgres implementation of the same interface (HLD §15.4) without touching services.

## Core functions (the only unit-test targets)
- `SqliteRepository.linkWaitingChildren` → `test/linkWaitingChildren.test.ts` — touches exactly the waiting rows for one parent and returns them.

Everything else here is a prepared statement or a one-line mapping and is exercised by the `register` and `list` tests.

## Boundaries
- Only `services/` may import from here. `routes/` never touches the database.
- No `DELETE`. Allowed updates: parent backfill, monotonic activity, self-description, conditional dispatch transitions, typed field upsert, monotonic read cursor, and one-time membership end, invitation/request answer, secret take and subspace close. Each domain transition has a ledger event in the same transaction.
- Schema v4 adds subspaces, membership generations (rejoin appends; ended rows remain), messages, fields, encrypted secrets, invitations, requests and idempotency receipts. `readCiphertext` is the only secret read returning ciphertext; discovery queries select metadata columns explicitly.
- Migrations are forward-only and idempotent (`CREATE ... IF NOT EXISTS`); `schema_version` records the applied version.
- `agent_key_hash` is written once and never read back out of the repository in Box 1.
- Busy timeout 5 s; WAL mode; foreign keys on.

## Testing
Use `:memory:` and exercise through the registry, dispatch and subspace service unit tests, or directly for `linkWaitingChildren`. I28 verifies file-backed v3 upgrade and idempotent restart; I29 verifies secret persistence across restart.

## Do not
- Add columns or tables from later boxes.
- Put SQL in services.

## Approved schema-v5 addition

`action_approval` retains encrypted immutable payloads, snapshots, conditional terminal decisions/results and once-only result consumption. `membership_consent` appends per-Agent/per-generation consent. No existing membership is assigned invented consent. Approval decisions/results are additional allowed conditional updates; their domain events commit in the same transaction. The migration assertion in I28 expects v5.
