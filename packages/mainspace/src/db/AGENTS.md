# db

## Purpose
Persistence. `schema.sql` holds the initial schema; `sqlite.ts` applies the forward migrations to the current **schema v10** and implements `repository.ts` with `better-sqlite3`. SQLite is the only implementation; alternative storage backends are roadmap work (HLD §15.4). `verify.ts` is a read-only maintenance check (`masp verify-state`): native-runtime smoke check, SQLite quick-check and retained primary-key/history comparison against a backup; it never constructs the migrating repository or writes domain data.

Schema history, briefly: v2 Box 2 discovery columns; v3 dispatches; v4 SubSpaces (membership generations, messages, fields, encrypted secrets, invitations, requests, idempotency receipts); v5 encrypted `action_approval` payloads/results and append-only `membership_consent` keyed by Agent and membership generation (existing memberships were kept without invented consent); v6 (LLD 09) self-spaces (`subspace.kind`, `self_agent_id`), retained/retired vault rows (`subspace_secret.retained`, `retired_at`, `retired_by`; the live-secret unique index excludes retired rows), `membership_consent.basis` (`native` or `self`) and `agent_compaction` markers. The v6 migration cleared the retired `agent.working_on` columns once; they remain in the table, never written. v7 adds `agent.agent_title`, the Agent's own title (masp_describe), written only by `describeAgent` as part of self-description. v8 (LLD 11) adds `agent_usage` (tokens per Agent, provider, model and 10-minute bucket), `agent_usage_state` (the read cursor, recent requests and when each rule last fired, per Agent) and `usage_warning`; new tables only. v9 (LLD 12) adds `agent_usage_state.cache_ttl_s`, `context_window`, `model` and `opt` (the optimization state, JSON), the additive `usage_condition` counters and `subspace_wait` (the unattended bound of waiting in turn); new columns and tables only. v10 (LLD 14 §4.6) adds `typed_code`, the typed-confirmation codes (bound to one approval and its Agent; `used_at` and `notified_at` each set once; never deleted).

Room content is sealed at rest through an injected `ContentCipher` (message text, field values, dispatch text, invitation/request notes, close notes, idempotency receipts) and opened on read. A value without the `enc1:` prefix is legacy plaintext until `masp protect-rooms` seals it. `listSubspaces` never returns self-spaces. `readCiphertext` is the only secret read returning ciphertext; discovery queries select metadata columns explicitly.

## Core functions (the only unit-test targets)
- `SqliteRepository.linkWaitingChildren` → `test/linkWaitingChildren.test.ts`: touches exactly the waiting rows for one parent and returns them.

Other repository methods are exercised through the registry, discovery, dispatch, SubSpace and approval service tests. Real file-backed migration and restart behavior is covered by integrations.

## Boundaries
- Services use the Repository contract; CLI bootstrap constructs the SQLite implementation. Routes do not query the database (they may map a repository-contract error such as `InvalidCursor`).
- No SQL `DELETE`. Allowed updates: parent backfill, monotonic activity, self-description, conditional dispatch transitions, typed field upsert, monotonic read cursor, one-time membership end/join-flow answer/secret take/room close, conditional approval decisions/result storage/result consumption, and (LLD 09) one-time vault retirement, one-time recovery-digest delivery and the one-time `sealPlaintext` confidentiality rewrite of legacy room content; and (LLD 11) additive usage counters (`addUsage`), the forward-moving usage state row (`putUsageState`) and the one-time `usage_warning.notified_at`; and (LLD 12) the additive `usage_condition` counters (`addUsageCondition`), the `subspace_wait` counters, which grow and are reset by the Agent's next user prompt (`putWait`, `resetWaits`: a reset of a bound, not deletion of history), and the four new `agent_usage_state` columns written with its row. Accepting usage writes no ledger event (like activity); a warning writes `usage.warning`. Each domain transition has its ledger event in the same transaction. Rejoining appends a membership generation; ended rows remain.
- Migrations are forward-only and idempotent (`CREATE ... IF NOT EXISTS`); `schema_version` records the applied version.
- `agent_key_hash` is internal and never serialized in public responses or logs. Local transport credentials are separate from the registration key.
- Busy timeout 5 s; WAL mode; foreign keys on.

## Testing
Use `:memory:` through service unit tests, or directly for `linkWaitingChildren`. Integrations: I28 (upgrade/restart), I29 (secret persistence), I33 (legacy membership review and consent persistence), I35 (durable uncollected outcome delivery), I38 (`verify-state` against a real file), I44 (v5→v6 migration on a copied real database, self-spaces, vault), I52 (usage persisted across a restart, schema v9), I56 and I58 (the LLD 12 state and counters).

## Do not
- Add columns or tables for roadmap features.
- Put SQL in services.
