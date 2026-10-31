# services

## Purpose
Business rules for MainSpace. No HTTP, no SQL here: routes call us, we call the Repository.

## Core functions (the only unit-test targets)
- `ApprovalService.command` → `test/approvalCommand.test.ts`: participation consent, free ordinary conversation, legacy review and membership generations.
- `ApprovalService.decide` → `test/approvalDecide.test.ts`: atomic native decisions, stale/expired/replayed proposals, encrypted once-only results and private outcome notices.
- `AuthService.identify` → `test/identify.test.ts`: local platform/session credentials and separate owner authority.
- `fileReferences` → `test/fileReferences.test.ts`: explicit `Label: absolute-path` messages are indexed verbatim; no file contents are read.
- `revealFileLocation` → `test/revealFileLocation.test.ts`: validate local absolute paths and spawn the file manager without a shell. The dashboard route resolves paths against the room's shared-file index before invoking it.
- `SubspaceService.open` → `test/subspaceOpen.test.ts`: room creation, public existence, atomic rollback.
- `SubspaceService.say` → `test/subspaceSay.test.ts`: membership-scoped messaging, fan-out to offline members, paginated reads.
- `SubspaceService.fieldSet` → `test/fieldSet.test.ts`: typed shared fields and thread history.
- `SubspaceService.secretTake` → `test/secretTake.test.ts`: encrypted put/take, once-only consumption, no plaintext in metadata. Cryptographic operations are isolated in `secret.ts`.
- `SubspaceService.leave` → `test/membershipEnd.test.ts`: self-leave, owner removal for a recorded reason, history cutoff, rejoining via a new membership generation.
- `SubspaceService.invite` → `test/subspaceJoin.test.ts`: owner-only invitations, access requests, single answers and closure.
- `RegistryService.register` → `test/register.test.ts`. Idempotency by `(platform, host_session_id)`; mints the agent key (returned once, stored hashed); resolves `parent_agent_id` from `host_parent_session_id`; sets `presence`, `last_seen`, `first_online_at` from `origin`; writes `agent.registered` always and `agent.online` for live; links children waiting for this parent and writes `agent.parent_linked` for each.
- `RegistryService.list` → `test/list.test.ts`. Ordering `last_seen DESC, id DESC` (last used first; `touch` moves an Agent up), filters, cursor, never exposes `agent_key_hash`.
- `RegistryService.touch` → `test/touch.test.ts`. Activity report: `last_seen` forward only; `agent.online` (actor = the Agent, `via: activity`) only on the offline → online transition; an optional `title` is mirrored from the host (metadata, no event). Presence everywhere is `last_seen >= now - activeWindow`, including list filters and principal counts.

- `DiscoveryService.describe` → `test/describe.test.ts`. Box 2: the agent's own handle and summary; the handle must not be held by another *active* agent (`HandleTaken`); summary cleaned to one line, empty clears; `agent.described` (actor = the Agent) in the same transaction; a no-op writes nothing; never touches `last_seen`.
- `DiscoveryService.active` → `test/active.test.ts` (with `directory` and `whoami`). Box 2: the active table (window slice, newest first, space derived from the directory, parent handle, `working_on` with its own age, `seen_ago_s`) and an etag that changes only when something visible changes; `directory` is `RegistryService.list` in roster shape with `active_only`, `space`, `query`, and `self` marked.

- `DispatchService.create` → `test/dispatchCreate.test.ts` (with `list`, `pending`, `waitForPending`). Box 6 Part 1: one message from the Principal to one Agent; idempotent on `(sender, idempotency_key)`; `dispatch.created` (actor the Principal, payload hash and length, never the text); the in-process notifier wakes `waitForPending` long-polls that match (agent, platform).
- `DispatchService.markDelivered` → `test/markDelivered.test.ts` (with `acknowledge`, `inbox`). Once only: the repository's conditional `UPDATE … WHERE delivered_at IS NULL` is the guarantee, `AlreadyDelivered` carries the first channel; `DispatchNotYours` for another agent; `acknowledge` delivers first (`tool.ack`) when still pending, cleans the note, `AlreadyAcknowledged` the second time; `inbox` delivers what it shows (`tool.inbox`). Every transition writes its event with the Agent as actor.

`Ledger.append` is not core (one INSERT plus a hash; exercised by every register test). `RegistryService.touch` also mirrors `working_on` (with `working_on_at` when it changes), covered by `touch.test.ts`.

## Boundaries
- Import only from `../db` (the `Repository` interface, never `sqlite.ts`), `../crypto`, `@masp/shared`.
- Never import `hono`, `better-sqlite3`, or anything from `../routes`.
- Every state change writes its ledger event inside the same `repo.transaction`.
- Subspaces separate public existence from member-only content. Inactivity never ends membership. Ended members read only their historical message range, without current field, secret or join-flow metadata. A read acknowledges only messages actually returned in its page.
- `secret.ts` uses AES-256-GCM with room/name AAD and a lazily loaded key. Only explicit secret take returns plaintext; put/read/list/context/ledger never return it. Local caller IDs are not authentication; authenticated Principals and administrator visibility remain Box 3.
- No `DELETE`. The only `UPDATE`s are `repo.linkWaitingChildren` (from `register`), `repo.touchAgent` (from `touch`), `repo.describeAgent` (from `describe`), and the two conditional ones on `dispatch`: `markDelivered` and `acknowledgeDispatch`, each only while its timestamp is NULL.
- Nothing here knows a platform. The discovery tools are defined in `@masp/shared` (`tools.ts`) and served by `routes/mcp.ts` and the OpenCode plugin alike; both call this service.
- Event payloads never contain the key or its hash.
- Approved Part 2 adds field upsert, monotonic read cursor and one-time close/end/answer/take updates. Rejoining inserts a new membership generation rather than rewriting the ended one.

## Testing
- Unit tests in `../../test/`, one file per core function, against a migrated `SqliteRepository` on `:memory:`. No approval needed; list each in `TESTING.md`.
- Anything needing a real process, file on disk, or network is an integration test: propose in `TESTING.md`, wait for approval.

## Do not
- Add test helpers or fixtures here.
- Add a core function without adding it to this list and to `TESTING.md`.

## Approved consent foundation

The new auth/approval services and consent hooks are introduced before their external route wiring. Authentication uses local Node crypto/filesystem helpers. Approval records/results are encrypted and session-bound; decisions append private outcome dispatches, and result retrieval consumes notices through tool.approval. Ordinary messages and fields need no repeated approval after participation consent. Conditional approval mutations and append-only membership consents extend the allowed persistence operations.
