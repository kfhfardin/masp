# db

## Purpose
Persistence. `schema.sql` contains the initial schema; `sqlite.ts` applies the forward migrations through v5 and implements `repository.ts` with `better-sqlite3`. SQLite is the only implementation. Alternative storage backends remain roadmap work (HLD §15.4).

LLD 09 adds schema v6: `subspace.kind`/`self_agent_id` (one self-space per Agent), retained/retired vault rows (`subspace_secret.retained`, `retired_at`, `retired_by`; the live-secret unique index excludes retired rows), `membership_consent.basis` (`native` or `self`) and `agent_compaction` markers. Migration clears the retired `agent.working_on` line once and provisions no rooms. The repository seals room content at rest through an injected `ContentCipher` (message text, field values, dispatch text, invitation/request notes, close notes, idempotency receipts) and opens it on read; values without the `enc1:` prefix are legacy plaintext until `masp protect-rooms` seals them. `listSubspaces` never returns self-spaces.

Consent revision adds schema v5: encrypted `action_approval` payload/results, conditional pending→decided transitions and once-only secret-result retrieval; `membership_consent` is append-only and keyed by Agent and membership generation. Existing memberships are preserved without invented consent.

## Core functions (the only unit-test targets)

`verify.ts` is a non-core read-only maintenance operation: native-runtime smoke check, SQLite quick-check and retained primary-key/history comparisons against a backup. It does not construct the migrating repository or write domain data. I38 passed its targeted real-file Windows run; POSIX native-manager variants remain deferred.
- `SqliteRepository.linkWaitingChildren` → `test/linkWaitingChildren.test.ts` — touches exactly the waiting rows for one parent and returns them.

Other repository methods are exercised through the registry, discovery, dispatch, SubSpace and approval service tests. Real file-backed migration/restart behavior is covered by integrations.

## Boundaries
- Services use the Repository contract; CLI bootstrap constructs the SQLite implementation. Routes do not query the database (they may map a repository-contract error such as `InvalidCursor`).
- No SQL `DELETE`. Allowed updates: parent backfill, monotonic activity, self-description, conditional dispatch transitions, typed field upsert, monotonic read cursor, one-time membership end/join-flow answer/secret take/room close, conditional approval decisions/result storage/result consumption, and (LLD 09, approved 2026-11-02) one-time vault retirement, one-time recovery-digest delivery and the one-time `sealPlaintext` confidentiality rewrite of legacy room content. Each domain transition has its ledger event in the same transaction.
- Schema v4 adds subspaces, membership generations (rejoin appends; ended rows remain), messages, fields, encrypted secrets, invitations, requests and idempotency receipts. `readCiphertext` is the only secret read returning ciphertext; discovery queries select metadata columns explicitly.
- Migrations are forward-only and idempotent (`CREATE ... IF NOT EXISTS`); `schema_version` records the applied version.
- `agent_key_hash` is internal persistence data and never serialized in public responses or logs. Local transport credentials are separate from that registration key.
- Busy timeout 5 s; WAL mode; foreign keys on.

## Testing
Use `:memory:` through service unit tests, or directly for `linkWaitingChildren`. I28 verifies v3 upgrade/restart; I29 verifies secret persistence; I33 verifies legacy membership review and v5 consent persistence; I35 verifies durable uncollected outcome delivery.

## Do not
- Add columns or tables from later boxes.
- Put SQL in services.
