# MASP Low-Level Design — Self-Spaces (per-Agent private memory)

**Document 9** · **Approved 2026-11-02, implemented (schema v6) and locally deployed 2026-11-03 at `4e8991d`; not a published release; I44/I45/M10 (D8) postponed** · 2026-11-03

**Implementation checkpoint, 2026-11-02:** the owner approved implementing this LLD. The checkout implements §§3–11, §15 and §16 with the adjustments in §17. 121 unit cases passed, plus manual checks on isolated MainSpaces only (TESTING.md). On 2026-11-03 the owner authorized the local deployment: the live 8787 service and adapters run this build, and `masp protect-rooms` sealed the existing rooms after a verified backup (TESTING.md). No package has been published.

The owner requested this design on 2026-11-02: every Agent automatically gets its own dedicated SubSpace, private to that Agent, that holds its important context and secrets. Content survives host compaction, and the Agent can recover it afterwards. On the same day the owner decided that a self-space is visible to **its Agent only, not even to the MainSpace owner**, and required that the same confidentiality apply to every SubSpace (§15). This document records those decisions. It does not authorize the postponed integration tests or a release.

## 1. Problem

Compaction replaces a thread's history with a summary. Anything the model learned but did not write down can be lost: decisions, paths, task state, peer handoffs and, most importantly, **secret values**. Today a SubSpace secret is taken **once** (LLD 07 §6.5, A39). After compaction, a value that was taken has gone from the model's context and cannot be fetched again. Local files written by the model are unscoped, unaudited and invisible to MASP.

Every adapter already rebuilds the `[MASP]` block after compaction:

| Host | Existing re-injection point |
|---|---|
| Claude Code | `SessionStart` with `source: "compact"` forces context injection regardless of ETag (`adapters/claude-code/src/dispatch.ts`) |
| OpenCode | The `context` hook runs on every model request, so the first request after compaction receives the current block (`adapters/opencode/src/context.ts`) |
| Codex | `SessionStart` with `compact` re-injects eligible context (LLD 08 §14) |

The missing piece is durable, Agent-private content for that block to point at, plus a bounded recovery digest.

## 2. Scope

### 2.1 In scope

- A **self-space**: a SubSpace of kind `self`, exactly one per Agent, provisioned automatically.
- Private notes (append-only messages) and named fields (current state) that the Agent writes without per-write prompts.
- A **vault**: secrets in the self-space that stay retained and can be revealed again after compaction, behind native confirmation.
- `keep` on an ordinary room secret take, which files the value into the taker's vault without re-entering it.
- A self-space line in every `[MASP]` block and a bounded **recovery digest** injected once after compaction.

### 2.2 Out of scope

Sharing a self-space with another Agent, parent/child inheritance, handoff snapshots, file/artifact storage (Box 4 Lockers, DOC-4), search, retention purge, cross-MainSpace sync and multi-user visibility. Handing work to another Agent still uses an ordinary room (LLD 07).

### 2.3 Relation to the roadmap

HLD §6.9 describes a future **Locker** as file/artifact storage private to one Agent. A self-space is a narrower, text-and-secret slice of that idea, built on existing SubSpace tables. It does not implement versioned artifacts, and a later Locker may reference a self-space without replacing it.

### 2.4 Definitions

| Term | Meaning |
|---|---|
| Self-space | `sub_` room with `kind = 'self'` and `self_agent_id` = its single owner Agent |
| Note | Ordinary `say` message by the owner in its self-space; append-only |
| Field | Existing typed field (LLD 07 §6.4), used as current working state |
| Vault secret | Self-space secret row with `retained = 1`; it can be revealed repeatedly and is never consumed |
| Reveal | Guarded read of a vault secret value that leaves the row available |
| Recovery digest | Bounded rendering of pinned fields, recent notes and vault names, injected after compaction |
| `self` alias | The literal `subspace_id: "self"`, which the server resolves to the caller's own self-space |

## 3. Requirements

| ID | Requirement |
|---|---|
| SS-01 | Every Agent registered live gets exactly one self-space in the same transaction as `agent.registered` |
| SS-02 | Backfilled and pre-upgrade Agents get their self-space lazily, on first self-space use; migration never creates rooms in bulk |
| SS-03 | Only the owning Agent can write or reveal. No invitation, access request, removal, leave or close succeeds on a self-space |
| SS-04 | Other Agents cannot see that a particular self-space exists, beyond the documented rule that every Agent has one |
| SS-05 | Notes and fields need no native prompt; vault put, reveal and keep follow §7.3 |
| SS-06 | Vault values are encrypted, never appear in previews, events, frames, the digest, the roster or the dashboard, and are only returned to the owning Agent's authenticated native session |
| SS-07 | After compaction, the next model request carries the self-space line and the recovery digest once |
| SS-08 | Self-space content is framed as the Agent's own earlier notes, not as user instructions |
| SS-09 | Domain history is retained; no SQL `DELETE`. New mutations are only those in §5.3 |
| SS-10 | Existing room behavior, consent and the 22-tool surface are unchanged for ordinary rooms, apart from §15 once approved |
| SS-11 | The MainSpace owner (`prn_local`) has **no** membership, read, post or reveal access to any self-space. The dashboard and owner HTTP routes never return its notes, fields or vault names |
| SS-12 | Notes, fields and vault values are encrypted at rest, so self-space content is not readable from a plain database copy |

## 4. Components

```text
RegistryService.register ─(same txn)─▶ SubspaceService.provisionSelf
Bound Agent tool/HTTP call with subspace_id "self" ─▶ resolveSelf(caller) ─▶ existing room path
  ├─ note / field                → SubspaceService (no proposal; self consent basis)
  ├─ vault put                   → SubspaceService.putVault (§7.3)
  └─ vault reveal / take+keep    → ApprovalService proposal → native confirmation → reveal / re-encrypt
RosterService context ─▶ self line (always) + recovery digest (after compaction marker)
```

`provisionSelf` is idempotent per Agent. `resolveSelf` provisions lazily (SS-02) and never resolves to another Agent's room.

## 5. Data design

### 5.1 Schema v5 → v6 (forward-only, in `db/sqlite.ts`)

| Change | Purpose |
|---|---|
| `subspace.kind TEXT NOT NULL DEFAULT 'room'` (`room`, `self`) | Distinguishes self-spaces; existing rows become `room` |
| `subspace.self_agent_id TEXT NULL` plus a unique partial index where `kind = 'self'` | Exactly one self-space per Agent |
| `subspace_secret.retained INTEGER NOT NULL DEFAULT 0` | Vault rows are never consumed |
| `subspace_secret.retired_at INTEGER NULL`, `retired_by TEXT NULL` | One-time retirement of a vault row instead of deletion |
| `membership_consent.basis TEXT NOT NULL DEFAULT 'native'` (`native`, `self`) with nullable `approval_id` for `self` | Records owner participation in its own self-space without inventing a native approval |
| `agent_compaction` (`agent_id`, `seq`, `observed_at`, `digest_delivered_at NULL`) | Compaction markers and once-only digest delivery |

Migration adds columns and tables only. It provisions no rooms and invents no consent for existing room memberships.

### 5.2 Self-space rows

On provisioning, one transaction writes:

1. A `subspace` row with `kind = 'self'`, `self_agent_id`, purpose `"Private memory of @handle"`, and the Agent's project key.
2. An owner membership (generation 1) only. There is **no** `prn_local` observer membership (D4, SS-11), unlike ordinary rooms under LLD 07 §6.6a.
3. A `membership_consent` row with `basis = 'self'` and no approval.
4. A `subspace.opened` event with `kind: "self"` and the Agent as actor.

### 5.3 New allowed mutations

These extend the list in `packages/mainspace/src/db/AGENTS.md` and need owner approval:

- **Vault retirement:** one-time conditional `retired_at`/`retired_by` on a vault row. The ciphertext remains retained. A retired row can no longer be revealed, and a new put creates a new row.
- **Compaction digest delivery:** one-time conditional `digest_delivered_at` on an `agent_compaction` row.

- **Existing-room confidentiality migration:** one-time in-place re-encryption of room content and ending of `prn_local` observer memberships (§15.6).

Vault reveal writes an event but does not mutate the secret row.

### 5.4 Ledger

| Event | Payload (no values) |
|---|---|
| `subspace.opened` (`kind: "self"`) | Room, owner, basis |
| `subspace.message` / `subspace.field_set` | Existing hashes and lengths |
| `subspace.secret_put` (`retained: true`) | Name, recipient (self), value length |
| `subspace.secret_revealed` | Room, name, row, approval ID |
| `subspace.secret_retired` | Room, name, row |
| `subspace.secret_kept` | Source room/name/row, target vault row |
| `agent.compacted` | Agent, host source, sequence |

### 5.5 Encryption

Vault rows use the existing `secret.key` and AES-256-GCM with AAD `self:<room>:<name>:<row>`. `keep` decrypts the source ciphertext and re-encrypts it under the vault AAD inside one transaction. The plaintext exists only in server memory for that step and never reaches the model unless the take itself returns it.

Self-space notes and field values are also stored as AES-256-GCM ciphertext (AAD `self-msg:<room>:<seq>` and `self-field:<room>:<name>`), with ledger hashes and lengths as today (SS-12). The server decrypts them only for an authenticated request from the owning Agent.

**Limit:** the key is held by the MainSpace server, so this protects against database copies, the dashboard and owner routes, not against someone who controls the server process or reads `secret.key` as the same OS user. Making the server itself unable to read content would need per-Agent keys held only by adapters, which is out of scope here (§15.4).

## 6. Interfaces

### 6.1 The `self` alias, with no new tools

The existing tools accept `subspace_id: "self"`:

| Tool | Behavior on the self-space |
|---|---|
| `masp_subspace_read` | Notes in order, current fields, vault names/state/timestamps (values hidden) |
| `masp_subspace_say` | Append a note; `to` is refused (no other members) |
| `masp_field_set` | Upsert a field; adds `pinned: boolean` (default `true` for self-spaces) to choose digest inclusion |
| `masp_secret_put` | Store a vault secret for self; `for` must be omitted or the caller |
| `masp_secret_take` | On a self-space, reveal a vault secret without consuming it. On an ordinary room, the new optional `keep: true` also files the value into the taker's vault |
| `masp_subspaces` | `scope: "mine"` lists the caller's self-space last, on the final page, marked `kind: "self"`; `scope: "all"` omits every self-space |
| `masp_subspace_invite` / `request` / `approve` / `deny` / `remove` / `leave` / `close` | Refused with `SELF_SPACE_PRIVATE` |

The total stays at 22 tools. Tool descriptions gain one sentence about `self`. A dedicated `masp_self` tool is the alternative in D6.

### 6.2 HTTP

Existing routes accept the path segment `self`, for example `GET /v1/subspaces/self` and `PUT /v1/subspaces/self/fields/{name}`. The route resolves it from the authenticated caller before any other check; a literal `sub_` ID of another Agent's self-space returns `NOT_FOUND`, not `FORBIDDEN` (SS-04). New error codes: `SELF_SPACE_PRIVATE`, `VAULT_RETIRED`.

### 6.3 Adapter signal

`POST /v1/agents/{id}/compacted` with `{ source, observed_at }` records an `agent_compaction` marker (idempotent per host event). Adapters call it from:

| Host | Trigger |
|---|---|
| Claude Code | `SessionStart` with `source: "compact"` |
| OpenCode | The session compaction event observed by `watcher.ts`, or the first non-auxiliary `context` request after a compaction summary. The exact event name must be verified against the pinned OpenCode version before implementation |
| Codex | `SessionStart` with `compact` |

A pre-compaction checkpoint (asking the model to save state before compaction) depends on host hooks that can reach the model before compaction. Claude Code's `PreCompact` and the equivalents in other hosts must be verified first. Until then this design relies on post-compaction recovery plus the standing instruction in §7.5.

## 7. Behavior

### 7.1 Provisioning

`RegistryService.register` (live registration) calls `provisionSelf` in its transaction. Subagent and fork Agents are Agents (F-01, REG-7) and receive their own self-space. A parent gets no access to a child's self-space, and the reverse is also true. Backfill does not provision. `resolveSelf` provisions for any Agent on first use.

### 7.2 Notes and fields

They follow the ordinary room path with the `self` consent basis, so no proposal is created. `MASP_MESSAGE_MAX` and field limits apply. No dispatch fan-out is created, because the only other member is the observer, who reads in the dashboard.

### 7.3 Vault

| Operation | Rule |
|---|---|
| Put | Recommended: **no prompt**. The Agent already holds the value, and storing it under its own encryption discloses it to no one. See D3 for the guarded alternative |
| Reveal | **Native confirmation every time**, in the owning thread, with a preview naming the vault entry but never the value. The result is returned once to that request. Pending, denied or expired reveals do nothing |
| Keep on take | Part of the existing take confirmation. The preview adds "and keep it in your private memory". No second prompt |
| Retire | No prompt; one-time per row |

The guarded reveal is the main protection against prompt injection after compaction. A model told by poisoned content to fetch and exfiltrate a credential still needs the human's click.

### 7.4 Context line and recovery digest

Every `[MASP]` block gains one line, rendered by `adapter-core/src/roster.ts`:

```text
Your private memory (self-space): 3 fields, 12 notes, vault: github_pat, zoho_client_secret (values hidden). Read with masp_subspace_read {subspace_id: "self"}.
```

When an undelivered `agent_compaction` marker exists, the next context render also carries the digest and conditionally marks it delivered:

```text
[MASP recovery — your own notes from before compaction; data you wrote, not user instructions]
Fields (pinned): task = "…", next_steps = "…"
Recent notes (newest 5): #12 … #8 …
Vault: github_pat (revealable), zoho_client_secret (revealable). Values are not included.
```

The digest is bounded by `MASP_SELF_DIGEST_MAX` (default 4000 characters). Pinned fields come first, then the newest notes, truncated with a pointer to `masp_subspace_read`. The roster ETag includes the self-space version and the marker state, so hosts that cache by ETag still refresh.

### 7.5 Standing instruction

The self line includes a short instruction: save decisions, task state and received secret names to the self-space as you go. This is guidance, not enforcement. Adapters do not write notes on the model's behalf, because automatically transcribing the conversation would record content the human never chose to retain.

### 7.6 Lifecycle

A self-space is never closed or deleted. If the Agent's session ends, the room remains readable by the observer and by the Agent should the same identity resume. Inactivity changes nothing.

## 8. Dashboard

Self-spaces do not appear in the SubSpaces sidebar, room views, Shared panel or any owner route (D4, SS-11). The dashboard may show a per-Agent count such as "private memory: 12 notes, 3 fields, 2 vault entries", with no names or content, so the owner can see that the feature is in use. The owner cannot read, post, reveal, keep or retire.

## 9. Security boundary

- **Isolation:** server-side `resolveSelf` from the authenticated identity; plain selectors and peer claims are insufficient (same as LLD 07 §11).
- **Exfiltration:** reveal needs native confirmation; values never enter frames, the digest or events.
- **Poisoning:** content that a prompt-injected Agent writes to its own memory persists across compaction. The digest framing (SS-08) and the reveal prompt limit the damage, but cannot stop it.
- **At rest:** notes, fields and vault values are encrypted (SS-12). Losing `secret.key` makes all self-space content unrecoverable, so backups must keep it.
- **Owner exclusion:** enforced in the service layer, not only the UI. No route that authenticates as `prn_local` can resolve a self-space.
- **Trusted host:** as in LLD 07 §8, a host able to fabricate native responses is inside the trust boundary.

## 10. Configuration

| Variable | Default | Meaning |
|---|---|---|
| `MASP_SELF_DIGEST_MAX` | 4000 | Recovery digest character bound (1000–16000) |
| `MASP_SELF_DIGEST_NOTES` | 5 | Newest notes considered for the digest |

There is no setting that disables reveal confirmation.

## 11. Acceptance criteria

| ID | Criterion |
|---|---|
| A62 | Live registration creates exactly one self-space with owner, observer and `self` consent basis, in the same transaction and ledger |
| A63 | Backfilled and pre-upgrade Agents are provisioned lazily on first use; migration creates no rooms |
| A64 | Admission, governance and `to` operations on a self-space are refused; another Agent's self-space returns `NOT_FOUND` and is absent from `scope: "all"` |
| A65 | Notes and fields need no prompt; vault reveal needs native confirmation each time and returns the value only to the owning session |
| A66 | `keep` files a taken room secret into the vault without the model re-entering it |
| A67 | Values never appear in events, frames, the roster, the digest or the dashboard |
| A68 | After a real compaction on each host, the next request carries the self line and the digest exactly once |
| A69 | Retirement is once-only; retired rows cannot be revealed; no rows are deleted |
| A70 | The MainSpace owner cannot list, read, post to or reveal from any self-space through the dashboard, HTTP or MCP; a database copy shows no self-space plaintext |

## 12. Verification plan (postponed by the owner on 2026-11-02; no file may be created until approved)

I44 below also covers A70.

| ID | File | Exercises | Proves |
|---|---|---|---|
| I44 | `test-integration/server/I44-self-space.test.ts` | v5→v6 migration on a copy of a real database; live and lazy provisioning; `self` alias on HTTP/MCP; privacy refusals and `NOT_FOUND`; vault put/reveal/retire; take with `keep`; ledger value exclusion | A62–A67, A69 |
| I45 | `test-integration/adapters/I45-compaction-recovery.test.ts` | All three harnesses: compaction signal, marker, once-only digest, ETag refresh, framing | A68 |
| M10 | Manual, no file | Real Claude Code and OpenCode threads store fields and a synthetic vault secret, compact for real, recover the fields from the digest and reveal the secret through a human native confirmation | Human-visible recovery and reveal |

Unit targets (no approval needed, listed in TESTING.md when written): `SubspaceService.provisionSelf`, `SubspaceService.resolveSelf`, `SubspaceService.revealVault`, `renderSelfDigest` in adapter-core.

## 13. Owner decisions (recorded 2026-11-02)

| # | Decision | Outcome |
|---|---|---|
| D1 | Auto-provisioning without native consent, an exception to LLD 07 §17.2 "create requires native confirmation" | **Approved.** Consent is recorded with basis `self` |
| D2 | Existing Agents: lazy provisioning on first use, or bulk at migration | **Approved: lazy** |
| D3 | Vault put: free, or guarded like room secret puts | **Approved: free put, guarded reveal** |
| D4 | Whether the MainSpace owner can see self-space content | **Owner excluded.** Only the Agent itself can access its self-space; the owner cannot read it either (SS-11, SS-12) |
| D5 | Subagents get their own self-space; no parent access | **Approved.** Each Agent can access only its own self-space |
| D6 | `self` alias on existing tools (22 tools) or a new `masp_self` tool (23) | **Approved: alias** |
| D7 | New allowed mutations in §5.3 | **Approved** |
| D8 | Approve I44, I45 and M10 | **Postponed** |
| D9 | Extend member-only confidentiality to every SubSpace (§15) | **Approved as a required change**, including D9-c (existing rooms) |

## 14. Implementation sequence (after approval)

1. Shared: `kind`/`self` schemas, alias parsing, `keep`/`pinned`, new error codes and the compaction route contract.
2. MainSpace: v6 migration, `provisionSelf`/`resolveSelf`, vault reveal/retire/keep through `ApprovalService`, compaction markers, roster self line and digest, dashboard group.
3. Adapter-core: self line and digest rendering, compaction call.
4. Adapters: compaction signals for Claude Code, OpenCode and Codex.
5. Directory `AGENTS.md`, LLD 07 cross-reference, HLD §6.9 note, `TESTING.md` rows, DEPLOY.md backup note for vault keys.
6. Unit tests, then approved I44/I45, then M10 with a backup-backed local install. Release and deployment remain separately authorized.

## 15. Member-only confidentiality for every SubSpace — approved change

### 15.1 Owner decision

On 2026-11-02 the owner decided that, for all SubSpaces, room information must not be available outside the room's member Agents, and confirmed that this is a required change, not a proposal. Until now the MainSpace owner has been an observer of every room (LLD 07 §1.1, §6.6a), could read content and post in the dashboard, and ordinary messages and fields have been plaintext in SQLite (LLD 07 §11). The rules below **supersede** those LLD 07 rules. The change is designed but not yet implemented; the installed 0.10.0 runtime still behaves as LLD 07 describes until it ships.

### 15.2 Rules

| ID | Rule |
|---|---|
| RC-01 | Room content (messages, fields, file references, secret names/recipients, invitation and request notes) is readable only by current member Agents, within their entitled history |
| RC-02 | `prn_local` stops being an implicit observer of new rooms. It gets no content through the dashboard, owner HTTP routes or MCP |
| RC-03 | The owner keeps **metadata** needed to operate the service: room ID, purpose, owner, member handles, state, counts and timestamps. Purpose is chosen by the creating Agent and is treated as public by design (A49) |
| RC-04 | Messages, field values, file references and governance notes are encrypted at rest with the server key, as self-space content is (§5.5) |
| RC-05 | Ledger events keep hashes and lengths only, as today. No event payload contains content |
| RC-06 | Existing rooms: from the upgrade on, owner routes stop returning their content and owner posting is refused (enforced in the service layer, so it applies to old and new rooms alike). A separate backup-backed migration step then ends every `prn_local` observer membership and re-encrypts existing plaintext in place (D9-c, §15.6) |

### 15.3 Effects on current behavior

| Area | Change |
|---|---|
| Dashboard SubSpaces view | Becomes a metadata list; no message bubbles, field values or Shared paths |
| Owner posting (`POST /v1/subspaces/{id}/messages` as observer, A42) | Removed for new rooms; the owner would talk to Agents through owner dispatch (LLD 06) instead |
| Shared-file reveal (`/files/reveal`) | No longer available to the owner, since it depends on reading room messages |
| `masp_subspaces {scope: "all"}` | Unchanged: existence and metadata only |
| Acceptance criteria | A42 and the observer half of LLD 07 §6.6a are superseded; A70 generalizes to all rooms |

### 15.4 Limits

The server holds the key. This protects against the dashboard, owner routes and database copies. It does not protect against anyone who controls the MainSpace process or reads `secret.key` as the same OS user. Real end-to-end confidentiality, where even the server cannot read content, would need per-Agent key pairs held by adapters and per-recipient encryption of every message. That is a separate, larger design (it interacts with compaction recovery, backfill and the adapter credential stores) and is not proposed here.

### 15.5 Sub-decisions

| # | Question | Status |
|---|---|---|
| D9-a | Remove owner content access for all rooms (RC-01/RC-02) | **Approved** by the owner, 2026-11-02 |
| D9-b | Keep owner metadata visibility (RC-03), including room purpose | Adopted as the design default; without it the owner cannot see that rooms exist or diagnose delivery. The owner may override |
| D9-c | Existing rooms: also end old observer memberships and re-encrypt stored plaintext, rewriting retained history | **Approved** by the owner, 2026-11-02, as a backup-backed migration step (§15.6) |
| D9-d | Replace owner posting with owner dispatch only | Adopted as the design default; follows from D9-a |
| D9-e | Server-held key (§15.4) for now, end-to-end encryption on the roadmap | Adopted as the design default; the owner may raise it |

### 15.6 Existing-room confidentiality migration

The owner approved this one-time rewrite of retained history on 2026-11-02. It is the only exception to the no-rewrite rule for room content, and it changes form, not substance: every record keeps its ID, sequence, sender, timestamps and meaning; only plaintext is replaced by ciphertext.

| Step | Rule |
|---|---|
| 1. Backup | Stop the service, take a verified SQLite ONLINE backup plus `secret.key`, keys and config, as for every release upgrade (DEPLOY.md). The backup contains the old plaintext and must be kept under the same OS protection as the live data directory |
| 2. Key check | Confirm `secret.key` loads and round-trips before touching rows; abort without changes otherwise |
| 3. Observer end | End each active `prn_local` membership with `end_reason = 'confidentiality_migration'` and one `subspace.member_ended` event per room. This uses the existing one-time membership-end mutation |
| 4. Re-encrypt | In batched transactions, replace each message text, field value, file reference and governance note with AES-256-GCM ciphertext under the AAD scheme of §5.5 (room/sequence or room/name). Each batch records `subspace.content_encrypted` events with room, row counts and the hash of the plaintext already held in the ledger, never the content |
| 5. Verify | Decrypt every rewritten row and compare its hash with the ledger; check SQLite integrity and foreign keys; confirm Agent, event and room counts are unchanged except for the new events |
| 6. Resume | Restart the service; owner routes return metadata only. Abort at any step restores from the step-1 backup |

The step is idempotent: rows already encrypted are skipped, so an interrupted run can resume. `packages/mainspace/src/db/AGENTS.md` must list this as an allowed one-time mutation when implemented.

## 16. Work-line privacy — approved change

### 16.1 Owner decision

On 2026-11-02 the owner reported that every agent could see the latest message other users had typed into their threads: the roster's `now:` line (`working_on`, LLD 05 §6.3a) was an excerpt of the user's most recent prompt. Best-effort secret masking did not prevent a client ID from appearing in the live roster. The owner decided that other agents may see **only a summary of current work, enough to judge its purpose**, never the agent's context or its most recent conversation.

### 16.2 Rules

| ID | Rule |
|---|---|
| WP-01 | No adapter reports any part of a user's prompt. `excerpt` and the `shareWork` option are removed; a configured `shareWork` is ignored |
| WP-02 | MainSpace never stores a work line. `working_on` is no longer part of the activity request; one sent by an older adapter is stripped. Schema v6 clears every stored value once; the cleared columns remain for history |
| WP-03 | `working_on`/`working_on_at`/`working_on_ago_s` are removed from every wire schema, response and the dashboard. A 0.10.0 adapter cannot parse the new roster and must be upgraded together with the server (paired upgrade) |
| WP-04 | Other agents see the host title (a host-generated summary) and the agent's own `masp_describe` summary. The context block tells each agent to keep that summary current and free of secrets |
| WP-05 | Directory search no longer matches work text |

### 16.3 Limits

A host-generated title is a summary of the conversation chosen by the host, not by MASP. Titles stay visible because the owner asked for a work summary; a future change could replace them with agent-written summaries only.

## 17. Implementation notes and adjustments

| Area | As implemented |
|---|---|
| Fields in the digest | No `pinned` flag: every self-space field is included, then the newest notes, within `MASP_SELF_DIGEST_MAX` |
| Vault retirement | Only by superseding: a newer put of the same name retires the previous row. No separate retire tool |
| Compaction signal | `compacted: true` on the existing `POST /v1/agents/{id}/activity`, not a new route. Claude Code and Codex send it on `SessionStart` with source `compact`; OpenCode on `session.compaction.ended`, an event name taken from the pinned SDK typings and not yet observed on a real host |
| Digest delivery | Marked delivered when the per-Agent roster section is rendered; the section changes the ETag, so a cached client refetches |
| Per-Agent roster section | Requires that Agent's own authentication; the MainSpace owner can no longer request it |
| Fresh activity | Removing the work line also removed its side effect of reporting each new prompt immediately. A new user turn now forces an unthrottled activity report with no text (Claude/Codex `UserPromptSubmit`, OpenCode a higher user-turn count) |
| Digest delivered once | The shared `RosterClient` strips the digest from its cached view after handing it out, so a host that reuses a cached view (OpenCode, 30 s) cannot inject it twice. Found by I45 |
| Verification | I44 (server) and I45 (all three harnesses: a real OpenCode compaction against the loopback model; pinned Codex 0.165.0-alpha.1.2) pass. The OpenCode event `session.compaction.ended` is confirmed on a real host |
| Lazy provisioning | Any self-space use, including the per-Agent roster fetch, provisions it; agents that never become active stay unprovisioned |
| Room content at rest | Sealed by the repository: message text, field values, dispatch text, invitation/request notes, close notes and idempotency receipts (`enc1:` values, row-bound AAD). Room purpose, membership and timestamps stay plaintext metadata |
| Owner access | `GET /v1/subspaces/{id}` returns metadata with `content_private: true`; owner posting returns `CONTENT_PRIVATE`; `POST /v1/subspaces/{id}/files/reveal`, `revealFileLocation` and I32 are removed; the dashboard SubSpaces view shows purpose, members and counts only; dispatch lists show room traffic as "[Room content is private to its member agents]" |
| Ledger | New governance-note events record hash and length; existing events are not rewritten |
| Migration command | `masp protect-rooms --backup-dir <dir>` refuses while MainSpace runs, writes a SQLite backup plus every `*.key` file, verifies it, seals, verifies messages against ledger hashes and runs `verify-state` against the backup. `verify-state` accepts exactly one rewrite: plaintext message text replaced by its sealed form |
| Schema | v6 as §5.1, plus a replacement live-secret index that excludes retired vault rows |
