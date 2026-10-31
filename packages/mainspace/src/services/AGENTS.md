# services

## Purpose
Business rules plus local identity, key and file-location helpers. Routes call services; persistence uses the Repository interface. No SQL or outbound HTTP here. `AuthService` inspects Request headers at the caller-identity boundary.

## Core functions (the only unit-test targets)
- `ApprovalService.command` → `test/approvalCommand.test.ts`: consent is per Agent/membership generation; approved participation permits ordinary conversation, not secrets or new membership grants.
- `ApprovalService.decide` → `test/approvalDecide.test.ts`: immutable encrypted proposals, stale-context checks, expiry, denial, transactionally executed native-host decisions and one private outcome dispatch in the same transaction. Status/result retrieval consumes the notice through `tool.approval`. There is no human-dashboard decision path.
- `AuthService.identify` → `test/identify.test.ts`: local platform adapter credentials, session-bound call tokens and separate observer identity. These are local trust-boundary credentials, not full Box 3 delegation.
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

- `DispatchService.create` → `test/dispatchCreate.test.ts` (with `list`, `pending`, `waitForPending`). Owner work, room fan-out and private approval outcomes share this path. Idempotent on `(sender, idempotency_key)`; `dispatch.created` records the acting sender, text hash/length rather than text. The in-process notifier wakes matching long-polls after commit.
- `DispatchService.markDelivered` → `test/markDelivered.test.ts` (with `acknowledge`, `inbox`). Once only: the repository's conditional `UPDATE … WHERE delivered_at IS NULL` is the guarantee, `AlreadyDelivered` carries the first channel; `DispatchNotYours` for another agent; `acknowledge` delivers first (`tool.ack`) when still pending, cleans the note, `AlreadyAcknowledged` the second time; `inbox` delivers what it shows (`tool.inbox`). Every transition writes its event with the Agent as actor.

`Ledger.append` is not core (one INSERT plus a hash; exercised by every register test). `RegistryService.touch` also mirrors `working_on` (with `working_on_at` when it changes), covered by `touch.test.ts`.

## Boundaries
- Use the `../db` Repository contract (never `sqlite.ts`), sibling services, shared schemas and Node primitives needed for local credentials, encryption and file-location operations.
- Never import `hono`, `better-sqlite3`, or anything from `../routes`.
- Every state change writes its ledger event inside the same `repo.transaction`.
- Subspaces separate public existence from member-only content. Inactivity never ends membership. Ended members read only their historical message range, without current field, secret or join-flow metadata. A read acknowledges only messages actually returned in its page.
- `secret.ts` uses AES-256-GCM with room/name AAD for secrets and approval-id/payload-or-result AAD for encrypted approval state. Secret plaintext reaches only the bound, once-only result path, never lists/context/ledger. `AuthService` supplies local owner/adapter/session identities; full multi-user capability delegation remains future work.
- No SQL deletion. Conditional mutations follow the list in `../db/AGENTS.md`; membership generations and consent records append rather than replacing ended history.
- Domain services remain host-neutral. Authentication recognizes platform credentials and native decision-source labels; SDK calls and host behavior stay in adapters/transports. Discovery and SubSpace tools share definitions in `@masp/shared`.
- Codex development adds its platform credential and `codex.elicitation`. `AuthService.mcpDecisionSource` derives the label from the authenticated stored Agent, never caller input. Existing schema-v5 storage already accepts the platform/label; no destructive migration or nonce table is introduced.
- Event payloads never contain the key or its hash.
- Approved Part 2 adds field upsert, monotonic read cursor and one-time close/end/answer/take updates. Rejoining inserts a new membership generation rather than rewriting the ended one.
- Schema v5 adds proposal decisions/results and append-only membership consents. `auth.ts` provisions local credentials; `approval.ts` guards HTTP/MCP commands, renders human-readable previews, supports no-ID pending lookup and queues private outcome notices. `SubspaceService.open` validates the member cap even when initial collaborators are invitees. I33–I35/M5 are approved and passing; deployment is separate.

## Testing
- Unit tests in `../../test/`, one file per core function, against a migrated `SqliteRepository` on `:memory:`. No approval needed; list each in `TESTING.md`.
- Anything needing a real process, file on disk, or network is an integration test: propose in `TESTING.md`, wait for approval.

## Do not
- Add test helpers or fixtures here.
- Add a core function without adding it to this list and to `TESTING.md`.
