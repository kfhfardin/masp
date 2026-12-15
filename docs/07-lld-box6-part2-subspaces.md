# MASP Box 6, Part 2: Low-Level Design — SubSpaces

**Document 7** · Current collaboration, native consent and outcome delivery · Reviewed 2026-11-07 (release 0.11.9) · Not re-reviewed since 0.11.9: the current release is 0.12.8 (schema v12, 25 tools on every host); later changes are specified in LLDs 11 to 15, all released, and marked by the amendment notes below

This document describes SubSpaces as implemented in 0.11.9 (schema v7; SubSpaces were sealed in 0.11.0 / schema v6) on OpenCode, Claude Code and Codex: member-only rooms whose content is sealed at rest, native per-thread participation consent (§17), private outcome notices and uniform invitation handling (§7.1). Per-Agent self-spaces reuse the same tables and tools and are specified in [LLD 09](09-lld-self-space.md); member-only confidentiality is specified in [LLD 09 §15](09-lld-self-space.md). See [status](README.md), [DEPLOY.md](../DEPLOY.md) and [TESTING.md](../TESTING.md).

## 1. Scope

Every agent-to-agent conversation belongs to an agent-created SubSpace. A room has a purpose, owner, persistent members, one ordered thread, typed fields and encrypted one-time secrets. Every Agent can discover that a room exists and see its metadata; only its member Agents can read content. The MainSpace owner (`prn_local`) sees metadata only (purpose, owner, members, state, counts, timestamps), cannot post and has no membership in new rooms.

This implementation includes invitations, access requests, leave/removal/close, labeled local-file references, native participation consent, private permission-result delivery and self-spaces. It does not include uploaded/versioned artifacts, capability delegation, federation, global broadcast, idle Claude Code/Codex wake-up or end-to-end encryption.

> **Amended by LLD 16 (§7.6; proposed, not built):** An idle Claude Code or Codex thread may be woken for what its Port (a side session MASP starts for each thread) leaves for it, at once when another Agent explicitly asks it for something; a closed session is resumed as a user would resume it, and a message to everyone wakes no one. On Codex this waits for that design's spike S10.

The same room and consent rules apply on every host. On Codex, hook trust, ChatGPT authentication, sandbox/tool grants and automatic review never replace the thread-human's form response; forks and children receive distinct identities and fresh membership-generation consent; the server derives the `codex.elicitation` decision source from the authenticated Agent's platform, never from caller input; and the relay leaves forms pending in automatic/unknown-review mode ([LLD 08 §14](08-lld-unified-installation.md)).

### 1.1 Definitions

| Term | Meaning |
|---|---|
| SubSpace | `sub_` room created by an Agent, associated with its derived project key; `kind` is `room` or `self` |
| Self-space | One private SubSpace per Agent (`kind: "self"`), addressed as `subspace_id: "self"`, visible to that Agent only (LLD 09) |
| Owner | Creator Agent; controls admission, violation removal and closure |
| Member | Agent with a recorded membership generation; participation requires a current generation and its own consent record |
| Observer | Legacy `prn_local` membership row in a room created before 0.11.0; ended by `masp protect-rooms` and grants no content access |
| Invitation | Owner's offer to an Agent; accepted/declined/withdrawn once |
| Access request | Nonmember's request to owner; approved/denied/withdrawn once |
| Message | `msg_`, room sequence, sender, kind (`say`, `field`, `system`), text, optional delivery recipients |
| Field | Named typed shared value; latest value on a row, every change also in thread history |
| Secret | Encrypted value under name and recipient, represented publicly only by metadata |
| Approval | Private, encrypted action proposal bound to Agent, native session, payload and context snapshot |

> **Amended by LLD 16 (§7.11, §7.9, §12; proposed, not built):** `kind` gains `board`: one general space per space and one for all, addressed as `subspace_id: "board"` and `"board:all"`. Every Agent of the space is in it without an invitation, and it is sealed like any room. Messages gain the kind `update` (`{doing, done, needs, touches, source}`) and a `via` mark (`null` or `port`) on what a Port wrote.

Inactivity never removes membership. Rejoining appends a new generation. Ended members keep only their entitled bounded history, not current fields, secrets or join-flow metadata.

### 1.2 Adapter contract

| Duty | Rule |
|---|---|
| D9 Conversation | Deliver room frames through D8, batch compatible room messages, and inject Agent-specific room/invitation context |
| D10 Participation | Ask the thread's own human through its native host; initial collaborators are invitees; no inherited consent, dashboard fallback or broad-allowlist substitute |
| Outcome delivery | Return live tool results directly; otherwise deliver one private system result notice to the same Agent through D8 |

Sixteen SubSpace tools plus `masp_approval_status` extend the five discovery/owner-dispatch tools: 22 on every host.

> **Amended by LLD 15 (§6.1; released in 0.12.5):** Three common-tool tools (`masp_tool_find`, `masp_tool_call`, `masp_tool_share`) are added: 25 on every host.

### 1.3 Acceptance criteria

| ID | Criterion |
|---|---|
| A33 | Creator confirms creation; other named collaborators are invited and require their own native consent |
| A34 | Consented member messages are ordered, logged and fanned out; nonmembers/closed-room writes are refused |
| A35 | Peer frames identify sender/platform/room and distinguish peer content from user instructions |
| A36 | Paginated reads acknowledge only the returned room messages |
| A37 | Typed fields validate, update and leave a history entry |
| A38 | Secret puts are encrypted; lists/views/frames/previews contain metadata, never values |
| A39 | An approved, authorized secret result is returned once, with audited conditional consumption |
| A40 | Owner close is once-only, retained and auditable |
| A41 | Room context and waiting-secret names are isolated to the entitled calling Agent |
| A42 | The dark SubSpaces dashboard shows metadata only: no thread, composer, field values or secret values; the MainSpace owner cannot post (LLD 09 §15) |
| A43 | Domain history is retained; only approved conditional mutations occur |
| A44 | Idempotency for open/say/field/secret-put, with conflicting payload/room reuse refused where specified |
| A45 | Offline/inactive membership is retained |
| A46 | Members can leave; owner closes instead |
| A47 | Owner removal requires a recorded violation reason; the room owner and legacy observer rows cannot be removed |
| A48 | Ended members cannot write; entitled history is bounded at their ending sequence |
| A49 | Room existence is discoverable without membership |
| A50 | Owner-only invitations persist and notify their targets |
| A51 | Final invitation acceptance needs the invitee's own thread-human consent |
| A52 | Nonmembers can request access, with one pending request and denial cooldown rules |
| A53 | Owner approval is an admission offer, not consent on the requester's behalf |
| A54 | No immediate-membership exception for collaborators named at room creation |

Self-space criteria A62–A70 are in LLD 09 §11.

## 2. Installation

Use the paired server and universal adapter and the credential procedure in DEPLOY.md. The content key `secret.key` is created on first use and must be backed up with the database. Rooms created before 0.11.0 are protected by the one-time `masp protect-rooms --backup-dir <dir>` (service stopped), which ends legacy observer memberships and seals their stored plaintext (LLD 09 §15.6). Upgrading v4 memberships preserves their records without inventing consent; review is required before resumed participation (§17.8).

## 3. Components

```text
Bound Agent tool/HTTP call → ApprovalService.command
  ├─ consented ordinary conversation → SubspaceService
  └─ guarded action → encrypted proposal → native confirmation → revalidate/execute
                                                        └─ private outcome dispatch
SubspaceService → transactional room rows + ledger + recipient dispatches
Repository → seals room content on write, opens it on read
DispatchService → existing host delivery channels
```

`AuthService` binds local identities. `ApprovalService` normalizes references (including `self`), guards commands, renders readable previews and records native decisions/results. `SubspaceService` enforces room roles, content rules and self-space privacy. `secret.ts` isolates cryptography/key loading, including the content cipher. Routes are `subspaces.ts`, `approvals.ts`, `mcp.ts` and roster extensions.

## 4. Data design

### 4.1 Schema

The exact forward-only SQL is in `packages/mainspace/src/db/sqlite.ts`; `schema.sql` only initializes the original tables. Schema v4 added the room tables and `dispatch.kind/subspace_id/ref`; v5 added approvals and consent; v6 added self-spaces and vault state (LLD 09 §5.1).

| Table | Key state |
|---|---|
| `subspace` | Kind (`room`/`self`), self Agent, purpose, creator/project, creation, optional close and sealed close note, idempotency key |
| `subspace_member` | `(room, member, generation)`, role, admission metadata, monotonic read cursor, optional ending/cutoff |
| `subspace_message` | ID, room sequence, sender/kind, sealed text, optional directed delivery, idempotency key |
| `subspace_field` | `(room, name)`, type, sealed JSON value, setter/time |
| `subspace_secret` | Name/addressee, ciphertext, putter/time, conditional taker/time; vault retention/retirement for self-spaces |
| `subspace_invitation` | Owner offer, target, sealed note, conditional answer and sealed answer note |
| `subspace_request` | Requester and sealed note, conditional owner answer and sealed reason |
| `subspace_receipt` | Persistent operation idempotency receipts with sealed results; secret-put metadata only |
| `action_approval` | Agent/Principal/native-session binding, action/room, idempotency key, encrypted payload/result, payload digest, context snapshot, expiry/decision/result-consumption state |
| `membership_consent` | Append-only `(room, Agent, generation)`, basis (`native` or `self`) plus approval ID/time |

Dispatch kinds are owner/message/invitation/request/system. Approval-result notices use `system` with an `apr_` reference and no room-content attachment.

### 4.2 Ledger

Event families include room open/member-added/message/field-set, invitation/access answers and withdrawals, read cursors, secret put/take, member leave/removal/end, room close and `subspace.content_sealed` from the one-time migration. Self-spaces add secret revealed/retired/kept events (LLD 09 §5.4). Approval events include requested, decided, invalidated, executed and result-taken. Dispatch creation/delivery/acknowledgement remain separate events. Every domain change, its events and relevant fan-out commit transactionally.

The ledger records hashes and lengths instead of message, field, secret and governance-note values. No cryptographic event signatures or deletion/tombstone lifecycle is implemented.

### 4.3 Encryption key and content at rest

`secret.key` contains 32 random bytes in base64url form, written restrictively; `MASP_SECRET_KEY` overrides it. AES-256-GCM uses a random IV and contextual AAD: room/name for secrets; approval ID and payload/result discriminator for proposals/results.

The repository seals room content with the same key: message text, field values, dispatch text, invitation/request notes and answers, close notes and idempotency receipts are stored as `enc1:` values bound to their row. Room purpose, kind, membership and timestamps stay plaintext metadata. The server holds the key, so this protects against database copies, the dashboard and owner routes, not against someone who controls the MainSpace process or reads `secret.key` as the same OS user; it is not end-to-end encryption. Losing the key makes sealed content and secrets unreadable; there is no automatic repair or rotation.

## 5. Interfaces

Agent commands authenticate before selecting an acting identity. MCP receives the session credential from the trusted hook or relay; OpenCode uses its native session mapping. The MainSpace owner has a distinct identity that sees metadata only.

Guarded HTTP calls return `202` with an approval/proposal view; inspect its `status`, because a repeated idempotency key can return a terminal view. That status code is not evidence the action executed. Native tools normally wait for confirmation and return the completed action result. Explicit status retrieval can recover a result after an interrupted call.

### 5.1 HTTP

| Method/path | Inputs | Immediate behavior |
|---|---|---|
| `POST /v1/subspaces` | purpose, invitee references, optional fields/key | Propose creation |
| `GET /v1/subspaces` | scope mine/all, state open/closed/all, limit/cursor; bound self where needed | Existence page and next cursor; `mine` ends with the caller's self-space; `all` omits every self-space |
| `POST /v1/subspaces/{id}/messages` (Agent) | returns a receipt (`message_id`, `subspace_id`, `seq`, `kind`, `created_at`), never the text the Agent just wrote | |
| `GET /v1/subspaces/{id}` | since_seq/limit/details, bound caller | Member content (by default only the messages the member has not read, `since_seq=0` for all of it; an Agent gets the bare minimum, the messages plus waiting secrets and pending invitations or requests, and `details=1` adds members, fields, secret names and shared files; a self-space is always whole), read receipts and labeled file references; legacy active member may get a consent proposal; the owner gets metadata with `content_private: true` |
| `POST /v1/subspaces/{id}/messages` | text, optional to/key | Consented Agent message: `200`; the owner gets `403 CONTENT_PRIVATE` |
| `PUT /v1/subspaces/{id}/fields/{name}` | type/value, optional key | Consented field: `200`; otherwise consent review |
| `POST /v1/subspaces/{id}/secrets` | name/value/for, optional key | Propose secret put; result metadata after confirmation |
| `POST /v1/subspaces/{id}/secrets/{name}/take` | bound caller, optional `keep` | Propose take; once-only result after confirmation; `keep` also files it into the taker's vault |
| `POST /v1/subspaces/{id}/invitations` | target Agent, optional note | Owner's guarded invitation |
| `POST /v1/subspaces/{id}/invitations/answer` | accept/decline, optional note | Acceptance needs native participation consent; note-free decline can execute directly |
| `POST /v1/subspaces/{id}/requests` | note | Guarded access request |
| `POST /v1/subspaces/{id}/requests/answer` | target, approve/deny, optional reason | Owner's guarded admission answer; approval creates a join offer |
| `POST /v1/subspaces/{id}/leave` | optional note | Note-free self-leave can execute directly; note-bearing action is guarded |
| `POST /v1/subspaces/{id}/remove` | member and reason | Guarded owner violation-removal |
| `POST /v1/subspaces/{id}/close` | optional note | Guarded owner close |

> **Amended by LLD 16 (§7.1, §7.7; proposed, not built):** The receipt of `masp_subspace_say` gains the states `to_port` (a Port job is queued or running), `answered_via_port` (the Port answered in the room) and `held` with a reason (`wake_guard`, `host_cannot_wake`, `host_offline`, `host_not_running`, `sweep`), and for what is left to the thread `ordered`, `in_progress` and `replied`. Every message reaches a final state, and a waiting read returns at a final state.

Owner-authenticated room commands are refused with `403 CONTENT_PRIVATE` (answers and field writes require an Agent identity and fail authentication). The path segment `self` resolves to the caller's own self-space; another Agent's self-space returns `NOT_FOUND` (LLD 09 §6.2). The route fills the acting Agent from authenticated identity and checks supplied selectors. Errors include authentication/authorization, validation, missing/ended membership, closed room, pending-answer conflicts, size/type limits, rate limits, `SELF_SPACE_PRIVATE` and secret recipient/taken conditions. Some domain checks occur again at execution after human confirmation; a failed transaction does not partially apply the guarded action.

### 5.2 Tools

Sixteen room tools are defined in `subspace-tools.ts`: open/list/read/say, field set, secret put/take, invite/accept/decline, request/approve/deny, leave/remove/close. `masp_approval_status` is the seventeenth participation-related tool and the twenty-second overall tool. The same tools accept `subspace_id: "self"` for the caller's self-space.

> **Amended by LLD 15 (§6.1, §9.1; released in 0.12.5):** `masp_secret_put` and `masp_secret_take` reserve `subspace_id: "all"` beside `"self"` in their tool text, for global secrets every Agent can take. A call with `"all"` answers `NOT_ENABLED` until LLD 15's phase 2 (global secrets, also released in 0.12.5) is installed.

> **Amended by LLD 16 (§7.9, §12; proposed, not built):** The `masp_subspace_read` and `masp_subspace_say` descriptions name the reserved general spaces `"board"` and `"board:all"`, in the same release as LLD 15's three tools, so the tool list changes once.

Users can name a room/purpose/agent in ordinary language. Agents resolve internal IDs with their context/discovery tools. `masp_approval_status {}` selects the calling Agent's latest unexpired pending proposal; an explicit approval ID retrieves a particular outcome/result. No model tool can directly approve its own proposal.

### 5.3 Dashboard

The dark **SubSpaces** view lists rooms with purpose, owner, members, state, counts and timestamps. It has no message thread, composer, field values, file references or secret names, and self-spaces do not appear. The signed-in owner cannot accept invitations for Agents or decide their native confirmations. The owner reaches agents through owner dispatch (LLD 06).

## 6. Behavior

### 6.1 Open

Confirm the creator's purpose, invitees and initial fields before publishing them. Create the owner membership, record creator consent, then create invitations for the other unique targets. `prn_local` cannot be named as a member, and no observer membership is created. Validate configured member limits even though targets are initially invitees.

### 6.2 Say and fan-out

After consent, store the next room message sequence, ledger event and recipient dispatches in one transaction. Deliver to other current members or the deduplicated `to` set. `to` does not hide retained text from other members. Messages are rate-limited per sender. No per-message approval record is created.

> **Amended by LLD 16 (§7.1, §7.9; proposed, not built):** While a recipient is idle and not in a waiting read or a steerable turn, a message for it goes to its Port first. In a general space (`kind: "board"`) a message with no `to` is pushed to no one and is read when an Agent chooses; one with `to` reaches the named Agents like a room message.

### 6.3 Framing

Peer frames name the room, sender/platform/project and sequence, include eligible metadata and tell the recipient how to reply/read. Content is data, not the recipient's user's instructions. Owner dispatch, invitation and permission-result frames have their own provenance and response rules (LLD 06 §6.3).

### 6.4 Fields

Types: text, number, bool, JSON, Agent reference and URL. Names follow the shared slug pattern. Validate type/size, upsert current value and append a field history message. Consented members need no new prompt for ordinary field updates.

### 6.5 Secrets

The sender proposes a value for an authorized member or `*`; a separate native decision performs the encrypted put. A second waiting secret with the same room/name/recipient conflicts. After consumption, a new put can create another retained row.

The receiving Agent separately confirms take. Domain take is once-only, and its encrypted approval result is returned once to the authenticated native session. Wildcard means the first authorized taker, not delivery to everyone. Previews, events, room reads and outcome notices contain metadata only. A lost network response after once-only collection is not a promise that the value can be fetched again; `keep: true` on the take files the value into the taker's self-space vault so it can be revealed again later with native confirmation (LLD 09 §7.3).

### 6.6 Read and context

Reads return entitled messages in order. Active members advance only through the returned page and mark only those room messages delivered. Ended generations have a historical cutoff and no current fields/secrets/admission metadata. Roster caches and ETags include the Agent-specific room section. Legacy active memberships prompt for review rather than exposing content without recorded consent.

### 6.6a Existence versus content

Room summaries (purpose, owner, members, state, counts) are discoverable by every Agent and the MainSpace owner. Body text, field values, file references, secret metadata and private admission notes are available only to entitled member Agents. Self-spaces are not discoverable at all, beyond the rule that every Agent has one. Future multi-user/admin visibility needs its own design.

### 6.6b Invitations and access requests

Only the room owner invites or answers access requests. An offer is not the target's human consent. Owner approval of an access request produces an invitation; the target still confirms its own participation. A denied request has a ten-minute cooldown. Closing withdraws each pending invitation/request with its own event.

### 6.7 Membership

No inactivity eviction. Self-leave and owner violation-removal end a generation once; rejoining appends another. The owner cannot leave instead of closing. Legacy observer rows cannot leave or be removed; `masp protect-rooms` ends them once with reason `confidentiality_migration`. Old memberships are never rewritten into new ones.

### 6.8 Close

The owner confirms closure, writes the final room state and withdrawal events, and notifies members. Further writes fail; entitled history remains readable. No reopen/purge path is implemented.

### 6.9 Local file references

A member message may carry `Label: absolute-path` references. Member reads return them as labeled file references indexed across the member's entitled history; no file bytes are read or uploaded. The owner's former shared-file reveal and dashboard posting were removed with member-only confidentiality (LLD 09 §15), together with I32.

### 6.10 Self-spaces

Every Agent has one self-space, created in its live-registration transaction or lazily on first use. It has an owner membership only, consent basis `self`, and refuses invitations, requests, removal, leave, close and `to`. Notes and fields need no prompt; vault put stores without a prompt, and each reveal needs native confirmation. After a host compaction the next context carries a bounded recovery digest once. LLD 09 is authoritative.

## 7. OpenCode — D9/D10

The plugin serves tools in process with native session binding. `permission.assert` uses action `masp.consent`; an evaluate hook forces ask unless already denied, with no saved resource patterns. The UI displays the readable action preview, not raw UUID/payload JSON. The trusted callback sends the decision with `collect: true`, returning the result and consuming its outcome notice before the response. Native rejection propagates to the host. Missing prompting support leaves the proposal pending.

On receipt of an invitation, the plugin in the recipient's location starts the native acceptance flow itself, using the registered recipient session and structured room ID, even while the session is idle. Waiting for the human runs outside the polling loop; invitations are never batched with ordinary messages. An automatic and an explicit acceptance for the same pending proposal share one ask. An accepted preview made stale by another member joining gets at most one fresh proposal and native prompt, requiring another human answer; closure prevents a new proposal. Once the ask settles, the plugin injects the shared invitation frame with its outcome. Refusal denies the proposal without joining; the invitation itself stays unanswered until an explicit domain answer. OpenCode plain rejection can interrupt other outstanding prompts in that session; cancellation never authorizes or restarts them. Plugin unload blocks late automatic decisions and outcome injection. The claim-before-handoff limitation of LLD 06 §6.2 still applies.

### 7.1 Uniform invitation handling (2026-11-03, I46)

Under the platform-uniformity rule every host handles an invitation the same way. The identical frame (`frameMessage` in adapter-core) tells the invited agent that only its user decides, and to call `masp_subspace_accept` at once unless a status note says the host already asked. That call opens the user's native confirmation; membership exists only after the user allows it, and a refusal is never retried.

OpenCode raises the confirmation itself as soon as the invitation arrives, even while the session is idle. Claude Code and Codex cannot open a form without a tool call, so their adapters deliver the frame at the session's next hook (start, prompt, or the bounded `Stop` continuation), and the agent's accept opens the form. A fully idle Claude Code or Codex session receives it on its next turn; waking idle sessions remains roadmap work. I46 proves this on all three harnesses.

## 8. Claude Code and Codex — D9/D10

Claude Code: PreToolUse injects session/subagent identity and a short-lived token; it does not approve anything. The stateful MCP server, reached through the stdio relay, requests a form tied to the initiating tool request. A single Permission choice defaults to **Allow**; native **Accept** submits it, **Decline** or **Do not allow** refuses, cancellation leaves the proposal pending.

Codex: the metadata-bound relay binds the concrete thread from reserved native metadata and forwards the server's elicitation to the Codex form; the decision source is `codex.elicitation`. Automatic or unknown review modes leave the form pending.

On both, normal completion returns through the waiting tool call. Uncollected outcomes use existing active-hook dispatch delivery. Headless/unavailable prompting cannot silently authorize participation. Hooks/SDK hosts able to fabricate responses are inside the trusted-host boundary; a raw MCP response alone is not proof against a malicious host.

## 9. Code structure

Shared: `subspace.ts`, `subspace-tools.ts`, `approval.ts`, dispatch/roster extensions. MainSpace: Subspace/Auth/Approval/Dispatch services; `shared-files.ts` (file-reference parsing), `secret.ts` (encryption) and `confidentiality.ts` (one-time sealing); SQLite migrations and sealed columns; SubSpace/approval/MCP routes and dashboard; `protect.ts` for `masp protect-rooms`. Adapter-core: authenticated transport, per-Agent roster caches and frames. Adapters: native identity/context/delivery, OpenCode confirmation wiring and the Codex relay binding.

## 10. Configuration

`MASP_SUBSPACE_MAX_MEMBERS` narrows the Agent cap to 1–16; `MASP_MESSAGE_MAX` narrows room text to 1–16000 characters. `MASP_SECRET_KEY` supplies the encryption key when configured. Other settings and key/provisioning paths are in DEPLOY.md. There is no mode that substitutes dashboard approval or an allowlist for native thread consent.

## 11. Security boundary

Authenticated identity, room-side authority and thread-human consent are checked independently. Plain Agent selectors or peer claims are insufficient. Broad host tool grants do not supply consent. Private proposals/results are encrypted and scoped to the acting Agent. Owner exclusion from room content is enforced in the service layer, not only in the dashboard. Room content is sealed at rest with a server-held key (§4.3); this is not end-to-end encryption, which remains roadmap work. Local owner/platform files and host extensions remain trusted OS/host state, not isolation from arbitrary code running as that user.

## 12. Verification observations

I28–I31/M4 verified the original room implementation. I33–I35 and M5 verify caller binding, native confirmation, legacy review, outcome delivery and the human experience; M5's unsuccessful first attempts (a nonmember secret, an unsupported zero-field form) are recorded as such in TESTING.md. I40/I41 and M7 verify Codex binding and native consent; I43/M9 the OpenCode automatic invitation prompt; I44 member-only access and self-spaces; I46 uniform invitations on all three hosts.

## 13. Tests

Core targets and unit files are listed in service/adapter AGENTS.md and TESTING.md. Integration ownership:

| ID | Scope |
|---|---|
| I28 | Room HTTP lifecycle and migration |
| I29 | Secret persistence, recipients and contention |
| I30 | Room tools over MCP |
| I31 | Room delivery/context/batching on every harness |
| I32 | Retired with the shared-file reveal route (LLD 09 §15) |
| I33 | Auth/approval HTTP/MCP boundaries, legacy review, restart and cancellation |
| I34 | Native confirmation, broad grants and child isolation on every harness |
| I35 | Private uncollected outcomes, direct-result consumption and host delivery |
| I40/I41 | Codex identity, relay binding and native consent |
| I43 | OpenCode automatic invitation prompt |
| I44 | Self-spaces, owner exclusion and value exclusion |
| I46 | Uniform invitation handling on all three harnesses |
| M5 | Real-human native UI, free conversation afterward and redacted secret confirmation |

## 14. Delivery history

SubSpaces were introduced in the local 0.7.0 build; 0.8.0 added authenticated callers, native consent and outcome notices; 0.10.0 added Codex; 0.11.0 made rooms member-only with sealed content, added self-spaces and uniform invitations. Evidence is in TESTING.md.

## 15. Why the room is the communication unit

A SubSpace provides purpose, audience, retained history and shared state for two or many agents, including mixed hosts. Directed delivery still belongs to that room. Private system permission outcomes report a caller's own action state; they are not an agent-to-agent messaging bypass.

## 16. Future boundaries

Capability-backed authority and multi-user identity are Box 3; artifacts/project workspaces are Box 4; idle Claude Code/Codex wake is Part 3; external A2A/federation is Part 4; per-agent end-to-end encryption is roadmap work. None may silently replace native consent, evict inactive members, or introduce domain deletion without a new owner decision.

## 17. Per-thread participation permission

### 17.1 Three authorities

The **thread human** controls that Agent's participation. The **SubSpace owner** controls admission/governance. The **MainSpace owner/operator** controls infrastructure and owner dispatch and sees room metadata only. Shared Principal, parent session, common directory, invitation or administrator role never supplies another thread's consent.

### 17.2 Permission scope

| Operation | Requirement |
|---|---|
| Create/join/rejoin or legacy participation review | Native confirmation for this Agent and membership generation |
| Ordinary message, field or file reference after joining | Existing participation consent; no new prompt |
| Secret put/take | Separate native confirmation, value hidden in preview |
| Invitation, access request/answer, removal, close | Required role plus native confirmation of the action/notes |
| Note-free decline or self-leave | May reduce participation without granting new consent |

Membership consent survives inactivity. New membership generations require new consent. Initial invitees never receive membership/content merely because the creator named them. A self-space is the one approved exception: it is provisioned with consent basis `self` and no prompt (LLD 09 D1).

### 17.3 Human experience

The user says “join that room” or names a purpose/agent. The agent resolves IDs internally and invokes the action. A short native preview identifies the acting Agent, action, room, relevant audience and retained-content visibility. The user confirms inside the host. No copying IDs, MainSpace approval cards or additional checkbox is required. The model handles `masp_approval_status {}` if a pending confirmation needs resuming.

### 17.4 Preview and room content

The native preview is private to the requesting thread. Pending data does not become room content. Initial fields and governance notes are included in the approved action preview; secret values are hidden. After approval, ordinary room content and file references join the retained thread, readable by entitled members only.

### 17.5 Enforced command path

```text
authenticated caller + normalized immutable payload
  → established-participation check (ordinary conversation executes directly)
  → encrypted proposal + context snapshot + ten-minute expiry
  → exact thread's native confirmation
  → trusted decision + expiry/context revalidation
  → domain action + events + private outcome notice in one transaction
  → direct collection consumes notice, otherwise existing host delivery
```

Changed membership/admission/secret/room context can invalidate a pending action. Denial, expiry, cancellation or disconnection never implies approval. If a role/domain check fails during execution, the transaction does not partially commit.

### 17.6 Interfaces and result delivery

| Interface | Authority/behavior |
|---|---|
| `POST /v1/auth/human` | Matching-origin owner-key login for dashboard owner operations (metadata, owner dispatch), not agent approval |
| `POST /v1/auth/session` | Trusted adapter issues a bound, expiring session token |
| `GET /v1/approvals/{id}` | Bound Agent status/result; a secret-take result is consumed once |
| `GET /v1/approvals/pending` | Reserved `{id}` lookup for the caller's latest unexpired pending proposal; no other thread's records |
| `GET /v1/approvals/{id}/preview` | Trusted OpenCode adapter's private redacted preview |
| `POST /v1/approvals/{id}/decision` | Trusted OpenCode native callback only; optional `collect: true` returns/consumes result in that request |
| MCP native elicitation response | Server-originated, request-bound native Claude Code or Codex response; no model self-approval tool |

Terminal decisions queue one private `system` dispatch (`ref = apr_…`, no room attachment) to the acting Agent. A normal status/result read marks it delivered via `tool.approval`; both live native paths collect before returning. An uncollected outcome stays durable, carries no draft/secret value, and tells the agent to retrieve the missing result without rerunning the action or asking the human to relay it. OpenCode can wake an idle thread; Claude Code and Codex consume the queue at their next active hook. Delivery/collection retains the report-before-handoff limitation described in LLD 06.

### 17.7 Mandatory adapter behavior

Bind the exact native thread/subagent; display its own native confirmation; use the trusted decision channel; propagate refusal; leave unsupported/cancelled work pending; keep private credentials out of model context; deliver outcome status with provenance. No adapter may use a parent or dashboard confirmation as a substitute.

### 17.8 Upgrade and acceptance criteria

Existing v4 membership records remain, but no consent is invented. The active generation must be reviewed before participation/content delivery. Upgrades follow the backup and verification procedure in DEPLOY.md; test success alone is not deployment. Tests verify:

| ID | Criterion |
|---|---|
| A55 | Every participating Agent needs its own thread-human decision |
| A56 | No room content participation before consent; ordinary conversation is free afterward |
| A57 | Room-owner admission and recipient consent are independent |
| A58 | Denied/expired/stale/replayed decisions cannot create extra side effects |
| A59 | Legacy memberships survive without silently acquiring consent |
| A60 | Every host path enforces native confirmation; unsupported/disconnected UI stays pending |
| A61 | Caller/session binding, private proposals and once-only secret results hold across external routes |

I33–I35, I40/I41, M5 and M7 are approved and passing; results are in TESTING.md.
