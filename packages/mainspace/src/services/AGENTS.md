# services

## Purpose
Business rules plus local identity, key, content-encryption and file-reference helpers. Routes call services; persistence uses the Repository interface. No SQL or outbound HTTP here. `AuthService` inspects Request headers at the caller-identity boundary.

## Core functions (the only unit-test targets)
- `ApprovalService.command` → `test/approvalCommand.test.ts`: consent is per Agent/membership generation; approved participation permits ordinary conversation, not secrets or new membership grants.
- `ApprovalService.decide` → `test/approvalDecide.test.ts`: immutable encrypted proposals, stale-context checks (including the current @handle of every agent the action names and a vault secret's retirement), expiry, denial, transactionally executed native-host decisions and one private outcome dispatch in the same transaction. Status/result retrieval consumes the notice through `tool.approval`. There is no human-dashboard decision path.
- `AuthService.identify` → `test/identify.test.ts`: the human owner (`prn_local`), local platform adapter credentials and session-bound Agent call tokens. These are local trust-boundary credentials, not full Box 3 delegation.
- `fileReferences` → `test/fileReferences.test.ts`: explicit `Label: absolute-path` lines in member messages become labeled file references in room reads; no file contents are read and nothing is revealed on the host.
- `SubspaceService.open` → `test/subspaceOpen.test.ts`: room creation, public existence, atomic rollback.
- `SubspaceService.say` → `test/subspaceSay.test.ts`: membership-scoped messaging, fan-out to offline members, paginated reads.
- `SubspaceService.fieldSet` → `test/fieldSet.test.ts`: typed shared fields and thread history.
- `SubspaceService.secretTake` → `test/secretTake.test.ts`: encrypted put/take, once-only consumption, no plaintext in metadata. In a self-space it reveals a retained vault entry without consuming it; a newer put of the same name retires the old row; `keep` files a taken room secret into the taker's vault. Cryptographic operations are isolated in `secret.ts`.
- `SubspaceService.provisionSelf` → `test/provisionSelf.test.ts` (with `resolveSelf`): LLD 09 self-spaces. One per Agent, created in the live registration transaction through `RegistryService.onLiveRegistration`, lazily for every other Agent. Owner membership only, consent basis `self`, never listed, `NOT_FOUND` for every other caller including `prn_local`, governance refused with `SELF_SPACE_PRIVATE`.
- `SubspaceService.recordCompaction` → `test/recordCompaction.test.ts`: one pending compaction marker per Agent; `contextFor` carries the self section and, once, the bounded recovery digest (`renderRecovery`), marking it delivered with its event.
- `sealExistingRooms` (`confidentiality.ts`) → `test/sealExistingRooms.test.ts`: LLD 09 §15.6 one-time migration core. Ends the owner's legacy observer memberships, seals legacy plaintext through the repository, verifies messages against ledger hashes, idempotent. `src/protect.ts` (CLI, not core) adds the stopped-service check, backup and verify-state.
- `SubspaceService.leave` → `test/membershipEnd.test.ts`: self-leave, owner removal for a recorded reason, history cutoff, rejoining via a new membership generation.
- `SubspaceService.invite` → `test/subspaceJoin.test.ts`: owner-only invitations, access requests, single answers and closure.
- `RegistryService.register` → `test/register.test.ts`. Idempotency by `(platform, host_session_id)`; mints the agent key (returned once, stored hashed); resolves `parent_agent_id` from `host_parent_session_id`; sets `presence`, `last_seen`, `first_online_at` from `origin`; writes `agent.registered` always and `agent.online` for live; links children waiting for this parent and writes `agent.parent_linked` for each.
- `RegistryService.list` → `test/list.test.ts`. Ordering `last_seen DESC, id DESC` (last used first; `touch` moves an Agent up), filters, cursor, never exposes `agent_key_hash`.
- `RegistryService.touch` → `test/touch.test.ts`. Activity report: `last_seen` forward only; `agent.online` (actor = the Agent, `via: activity`) only on the offline → online transition; an optional `title` is mirrored from the host (metadata, no event). Presence everywhere is `last_seen >= now - activeWindow`, including list filters and principal counts.

- `forViewer` (with `viewerOf`, `viewer.ts`) → `test/forViewer.test.ts`. An Agent's own title (`masp_describe`, `title_source: "agent"`) replaces the host's and goes to everyone. Privacy P1: a host session title goes to agent-side callers only (an Agent, a platform adapter credential); the owner and anonymous callers get `title: null`. `DiscoveryService.active` and `directory` take the viewer, so the owner's view has no titles, its search never matches one, and owner and agent views never share an etag. Routes apply it to every `AgentPublic`, roster and directory response; the dashboard shows the summary instead. No ledger event carries a title.
- `DiscoveryService.describe` → `test/describe.test.ts`. Box 2: the agent's own handle and summary; the handle must not be held by another *active* agent (`HandleTaken`); summary cleaned to one line, empty clears; `agent.described` (actor = the Agent) in the same transaction; a no-op writes nothing; never touches `last_seen`.
- `DiscoveryService.active` → `test/active.test.ts` (with `directory` and `whoami`). Box 2: the active table (window slice, newest first, space derived from the directory, parent handle, the agent's own summary, `seen_ago_s`; no prompt excerpt) and an etag that changes only when something visible changes; `directory` is `RegistryService.list` in roster shape with `active_only`, `space`, `query`, and `self` marked.

- `DispatchService.create` → `test/dispatchCreate.test.ts` (with `list`, `pending`, `waitForPending`). Owner work, room fan-out and private approval outcomes share this path. Idempotent on `(sender, idempotency_key)`; `dispatch.created` records the acting sender, text hash/length rather than text. The in-process notifier wakes matching long-polls after commit.
- `DispatchService.markDelivered` → `test/markDelivered.test.ts` (with `acknowledge`, `inbox`). Once only: the repository's conditional `UPDATE … WHERE delivered_at IS NULL` is the guarantee, `AlreadyDelivered` carries the first channel; `DispatchNotYours` for another agent; `acknowledge` delivers first (`tool.ack`) when still pending, cleans the note, `AlreadyAcknowledged` the second time; `inbox` delivers what it shows (`tool.inbox`). Every transition writes its event with the Agent as actor.

`Ledger.append` is not core (one INSERT plus a hash; exercised by every register test). `touch` never records the user's words and no response carries a prompt excerpt (LLD 09 §16), covered by `touch.test.ts` and `active.test.ts`.

## Boundaries
- Use the `../db` Repository contract (never `sqlite.ts`), sibling services, shared schemas and Node primitives needed for local credentials and encryption.
- Never import `hono`, `better-sqlite3`, or anything from `../routes`.
- Every state change writes its ledger event inside the same `repo.transaction`.
- LLD 09 §15: room content is for member Agents only. `prn_local` gets metadata (`content_private: true`) from `read`, cannot post (`CONTENT_PRIVATE`), and sees room dispatches redacted (`DispatchService` viewer `owner`). New rooms have no observer membership. Governance notes enter the ledger as hash and length. Self-spaces answer `NOT_FOUND` to everyone but their Agent.
- Subspaces separate public existence from member-only content. Inactivity never ends membership. Ended members read only their historical message range, without current field, secret or join-flow metadata. A read acknowledges only messages actually returned in its page.
- `secret.ts` uses AES-256-GCM with room/name AAD for secrets and approval-id/payload-or-result AAD for encrypted approval state. `contentCipher` reuses the same key for room content at rest (`enc1:` values, `c:` + row-binding AAD), applied transparently by the repository. Secret plaintext reaches only the bound, once-only result path, never lists/context/ledger. `AuthService` supplies local owner/adapter/session identities; full multi-user capability delegation remains future work.
- No SQL deletion. Conditional mutations follow the list in `../db/AGENTS.md`; membership generations and consent records append rather than replacing ended history.
- Domain services remain host-neutral. Authentication recognizes platform credentials and native decision-source labels; SDK calls and host behavior stay in adapters/transports. Discovery and SubSpace tools share definitions in `@masp/shared`.
- `AuthService.mcpDecisionSource` derives the native decision label (`claude-code.elicitation` or `codex.elicitation`) from the authenticated stored Agent, never from caller input, and refuses unless the MCP transport presented that platform's adapter credential (`AuthService.mcpTransport`). Agent call tokens live two minutes (`AGENT_TOKEN_MS`), just the hook-to-tool hop. Signed tokens are channel-bound: the channel (`cookie` or `bearer`) is part of the signature, so an owner `masp_owner` cookie is never accepted as a bearer credential and an Agent call token is never accepted as a cookie. Owner actions need `Origin` to equal the origin the browser addressed (`expectedOrigin`: the `Host` plus the scheme, with `X-Forwarded-Proto` honored only when `MASP_ALLOW_REMOTE=1`); the cookie is `Path=/v1` and `Secure` over HTTPS.
- Event payloads never contain the key or its hash.
- Rejoining inserts a new membership generation rather than rewriting the ended one.
- `auth.ts` provisions local credentials; `approval.ts` guards HTTP/MCP commands, renders human-readable previews, supports no-ID pending lookup and queues private outcome notices. `SubspaceService.open` validates the member cap even when initial collaborators are invitees.

## Testing
- Unit tests in `../../test/`, one file per core function, against a migrated `SqliteRepository` on `:memory:`. No approval needed; list each in `TESTING.md`.
- Anything needing a real process, file on disk, or network is an integration test: propose in `TESTING.md`, wait for approval.

## Do not
- Add test helpers or fixtures here.
- Add a core function without adding it to this list and to `TESTING.md`.
