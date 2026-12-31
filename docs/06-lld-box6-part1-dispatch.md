# MASP Box 6, Part 1: Low-Level Design — Dispatch

**Document 6** · Current delivery subsystem · Reviewed 2026-11-07 (release 0.11.9) · Not re-reviewed since 0.11.9: the current release is 0.13.1 (schema v14, 25 tools on every host); later changes are specified in LLDs 11 to 16, all released, and marked by the amendment notes below

Owner dispatch was introduced in 0.6.0. The same delivery queue carries room traffic, invitations and private approval outcomes on OpenCode, Claude Code and Codex. See [status](README.md), [SubSpaces/consent](07-lld-box6-part2-subspaces.md) and [TESTING.md](../TESTING.md).

## 1. Scope

Durable delivery to one Agent, owner send/inbox/acknowledgement, host injection, long-polling and delivery bookkeeping. Agent-to-agent content lives in SubSpaces (LLD 07); private permission results are system notices to their own acting thread. Idle Claude Code/Codex wake-up and A2A remain roadmap work.

### 1.1 Definitions

| Term | Meaning |
|---|---|
| Dispatch | `dsp_` item addressed to exactly one Agent |
| Kind | `owner`, `message`, `invitation`, `request`, `system` |
| Pending | No delivery claim recorded |
| Delivered | Claimed for host injection or consumed through a tool/read path; not proof the model finished, or even received a crash-interrupted handoff |
| Acknowledged | Agent explicitly reported completion/outcome through `masp_ack` |
| Queue / steer | Host delivery hints; steer is used between steps where supported |
| Wake | OpenCode can start an idle turn; Claude Code and Codex Stop can continue a finishing turn, not a wholly idle session |

### 1.2 Adapter duty D8

Find pending items for owned sessions, claim each once, inject provenance-framed context through the supported host channel, and leave undeliverable/unowned sessions pending. D9 adds room framing; D10 adds native consent and private permission outcomes. All use the same persisted dispatch state.

| Host | Channels | When |
|---|---|---|
| OpenCode | `opencode.synthetic`, `opencode.steer` | Immediately, through the long-poll, including to an idle session |
| Claude Code | `claude-code.context`, `claude-code.stop` | At SessionStart/UserPromptSubmit, or through the bounded Stop continuation |
| Codex | `codex.context`, `codex.stop` | At SessionStart/UserPromptSubmit, or through the bounded Stop continuation |

A completely idle Claude Code or Codex session receives its items at its next turn.

> **Amended by LLD 16 (§7.1, §7.6; proposed, not built):** Items for an idle thread first go to its Port (a side session MASP starts for each thread). What the Port leaves wakes the thread at once when another Agent explicitly asks it for something, whether it is warm, cold or closed, with one wake for the whole work order; a message to everyone wakes no one. On Codex the items wait for the next prompt (`held: host_cannot_wake`) until that design's spike S10 passes.

### 1.3 Acceptance criteria

| ID | Criterion |
|---|---|
| A22 | Authenticated owner send creates one pending dispatch; idempotency reuses it; validates target/text |
| A23 | Pending long-poll returns matching items or an empty result at its deadline |
| A24 | Delivery claim and event happen once; repeated claim returns the first delivery channel |
| A25 | Idle OpenCode sessions can receive synthetic context and start a turn |
| A26 | Queue/steer use the host's supported delivery mode |
| A27 | Claude Code and Codex context/Stop delivery respects the wake budget and stop-hook recursion protection |
| A28 | Bound inbox reads/acknowledgements cannot consume another Agent's items |
| A29 | Missing/unavailable host sessions leave items pending for a later viable delivery |
| A30 | Owner work is framed with provenance and acknowledgement guidance; text is not interpreted by MASP |
| A31 | No deletion; delivery/ack timestamps are conditional one-time updates |
| A32 | CLI/dashboard owner send and state views use the same service |

## 2. Installation

Delivery is part of the universal adapter (`masp-adapter`); the server package bundles no adapters. Setup configures the long-lived OpenCode plugin and the Claude Code and Codex hooks with matching origin-bound credentials. Use DEPLOY.md's paired upgrade procedure; server and adapter versions must match.

## 3. Components

`DispatchService` creates/lists/waits/claims/acknowledges. Repository constraints enforce once-only state transitions. Adapter-core provides frames, `DispatchPoller` and `claimAndDeliver` (claim before inject). OpenCode resolves Agent → native session and injects synthetic context. The Claude Code and Codex hook handlers fetch and claim during active events and apply the Stop wake budget.

## 4. Data

Schema v3 introduced `dispatch`; v4 added `kind`, `subspace_id`, `ref`. Fields include target Agent, sender, text, mode, idempotency key, independent monotonic `created_seq`, creation time, delivery time/channel, acknowledgement time/note. The dispatch sequence is **not the ledger event sequence**. Exact SQL/indexes are in `sqlite.ts`. Dispatch text is sealed at rest by the repository with the server content key (`enc1:` values, row-bound AAD; LLD 07 §4.3).

State is derived from timestamps. `dispatch.created` records sender plus text hash/length, not the text. Delivery/ack events use the target Agent as actor. Room-related rows may attach room metadata for their recipient. Approval notices use `system`, an `apr_` reference and no room-content attachment.

## 5. Interfaces

| Route | Behavior |
|---|---|
| `POST /v1/agents/{id}/dispatches` | Authenticated owner sends `{text, mode?, idempotency_key?}`; text ≤4,000 chars; `201` create, `200` replay |
| `GET /v1/dispatches` | Owner list, Agent's own list, or platform-scoped trusted adapter poll; state/agent/platform/limit/cursor/since filters |
| `GET /v1/dispatches?state=pending&wait=N` | Long-poll, capped by server configuration; caller scope still applies |
| `GET /v1/dispatches/{id}` | Entitled caller's readable dispatch, or mapped missing/forbidden response |
| `POST /v1/dispatches/{id}/delivered` | Bound target and valid channel; one claim, then `409 ALREADY_DELIVERED` |
| `POST /v1/dispatches/{id}/ack` | Bound target; optional note ≤1,000 chars; `409` on repeat |
| `GET /v1/agents/{id}/dispatches` | Entitled per-Agent list; listing itself is not an inbox delivery acknowledgement |

The shared `DeliveredVia` values are `opencode.synthetic`, `opencode.steer`, `claude-code.context`, `claude-code.stop`, `codex.context`, `codex.stop`, `tool.inbox`, `tool.ack`, `tool.read`, `tool.approval`.

When the MainSpace owner lists dispatches, the text of every dispatch attached to a room is replaced by "[Room content is private to its member agents]" (LLD 09 §15). Owner dispatches and approval notices, which carry no room attachment, remain readable to the owner.

### 5.6 Tools

`masp_inbox {state?, limit?}` shows the bound caller's pending/all readable items and marks returned pending items delivered. `masp_ack {dispatch_id, note?}` acknowledges its own item, delivering it first if still pending. OpenCode supplies session identity in process; the Claude Code and Codex relays bind MCP calls to the native session. A displayed Agent ID alone cannot authenticate them.

### 5.7 CLI

```sh
masp send @reviewer "Review the callback change" --mode queue --wait 60
masp dispatches --pending
masp dispatches --agent @reviewer
```

The CLI reads the owner's local credential and sends it only to the matching configured origin. For a custom `--server`, configure `MASP_SERVER`/`MASP_PORT` consistently (DEPLOY.md). Handle resolution prefers the active holder, otherwise a unique historical match; ambiguity requires disambiguation.

### 5.8 Dashboard

The signed-in owner can send work from Agent detail and inspect Dispatches with state/channel/note, with room content redacted. The owner cannot submit participation consent for any Agent.

## 6. Behavior

### 6.1 Create

Insert dispatch and ledger event transactionally. `(sender, idempotency_key)` deduplicates repeated sends. After commit, the in-process notifier releases matching waits; rollback never wakes a poller with a nonexistent item. Dispatches have no expiry.

### 6.2 Deliver

Fetch pending → resolve an owned host session → conditional claim → inject. The database rejects a second claim, even across adapter reloads. A crash after claim but before injection can lose the handoff, leaving a delivered record the model did not see; MASP does not promise lossless end-to-end exactly-once delivery. Unknown/gone sessions stay pending when no claim can be made.

### 6.3 Framing

- Owner work: `[MASP dispatch … from the owner …]`, not the session user's own words; includes `masp_ack` guidance.
- Room content: `[MASP subspace …]`, names peer/room, treats content as data and supplies room reply/read guidance.
- Invitation: one shared frame on every host telling the agent to open its user's native confirmation now with `masp_subspace_accept`; only the user decides, and a refusal is never retried (LLD 07 §7.1).
- Approval outcome: `[MASP dispatch … · permission result apr_…]`, private status for this session, not a new user task. Retrieve a missing result internally; do not repeat the action or ask the user to relay the answer. No secret value is included.

### 6.4 Mode

OpenCode chooses steer only for a running session with a steer dispatch; otherwise queue. Claude Code and Codex deliver at the next supported hook and never create a new idle-session process.

### 6.5 Wake budget

Claude Code and Codex default to three Stop continuations per session per ten minutes. `stop_hook_active` prevents recursive continuation. No pending items means no block. The budget is persisted in per-session adapter state; a Stop hook is not an idle polling daemon.

### 6.6 Inbox and acknowledgement

Inbox reads mark only the returned readable items delivered. Ack validates ownership and records a cleaned note once; an ack of a pending item also records its delivery. Room content is filtered by membership and participation consent. Invitations and access decisions may carry permitted admission metadata before membership.

### 6.7 Resume and approval results

Pending rows persist across server/host restarts. A terminal permission decision creates one private outcome notice in the same transaction. Direct result collection consumes it through `tool.approval`; OpenCode's native callback uses `collect: true`, while MCP collects synchronously before returning its tool result. If no result was collected, the existing adapter channel delivers the notice. That is durable queueing, not an idle wake mechanism.

## 7. OpenCode

One poller per plugin instance, platform-scoped authenticated long-poll. `PluginStore.findSession` resolves the recipient. Session status is tracked from host events. `session.synthetic` injects queued/steered context; room batches group compatible items by recipient/room/mode, and invitations are never batched with ordinary messages. On receipt of an invitation the plugin raises the native confirmation itself (LLD 07 §7). The poller resumes by querying pending database rows.

## 8. Claude Code and Codex

SessionStart/UserPromptSubmit fetch pending items for the bound session, claim them and append framed text to context. Stop uses the same queue with the wake budget and may return a block reason. Claude's PreToolUse binds identity for model tools but is not a dispatch pump; the Codex relay binds identity the same way from native metadata. Delivery to a session idle at its prompt waits for its next active hook.

## 9. Code structure

Shared wire: `dispatch.ts`. Domain: `services/dispatch.ts`. HTTP: `routes/dispatches.ts`, per-Agent handlers in `agents.ts`. CLI: `send.ts`. Shared transport/framing: adapter-core `dispatch.ts`/`client.ts`. Host injection: OpenCode `deliver.ts`, Claude Code `dispatch.ts`/`wake.ts`, Codex `adapter.ts`.

## 10. Configuration

`MASP_DISPATCH_WAIT_MAX_S` defaults to 30 seconds; see DEPLOY.md for parser bounds. OpenCode `dispatch.enabled` and `pollWaitS` control its poller. Claude `meta.json` has `dispatch.enabled` and `wakeBudget`. These settings never authorize a room join or secret transfer.

## 11. Security

Owner creation is authenticated; Agent reads/claims/acks are scoped; adapter-wide polls are platform-scoped. Room content additionally requires membership and consent and is redacted for the owner. Bodies are not interpreted by MainSpace and are not copied to event/log payloads. Permission notices carry fixed outcome metadata rather than private proposals or secret results.

## 12. Verified host observations

The original S7–S10 spikes established OpenCode synthetic idle wake and Claude Stop continuation. I26 verifies each host's channels; I31 room frames/batches; I34 native permission boundaries; I35 private uncollected outcomes after reconnect; I46 invitation delivery on all three harnesses. Dated observations are evidence for the tested host versions, not universal promises.

## 13. Tests

Core targets: `DispatchService.create`, `DispatchService.markDelivered`, `DispatchPoller.once`, `frameDispatch`, `frameMessage`, `decideDelivery`, `stopDecision`, `CodexAdapter.handle` and the Claude hook dispatcher. I24 covers HTTP, I25 MCP tools, I26 host delivery channels, I27 CLI, I35 approval-result delivery and I46 uniform invitations. Exact files/scopes and approvals are in TESTING.md.

## 14. Delivery history

0.6.0 introduced owner dispatch with OpenCode and Claude Code channels; 0.10.0 added the Codex channels; 0.11.0 added owner redaction of room traffic and the uniform invitation frame. Test totals are in TESTING.md.

## 15. Later parts

Part 2 is implemented as SubSpaces and native consent (LLD 07), not a generic `masp_send` API. Part 3 is idle Claude Code/Codex wake-up; Part 4 is A2A federation; both are roadmap work. Multi-user administrator visibility/delegation belongs to future identity work and never lets a MainSpace administrator supply another thread's human consent.

> **Amended by LLD 16 (§7.6; proposed, not built):** Part 3 is designed in part: a thread is woken only for what its Port leaves, by that design's wake rule. Delivering every message by waking the thread stays rejected.

## Cost rules for delivery (2026-11-10)

An output token costs many times a cached input token, and a model turn the user did not ask for costs a whole request plus its output. Delivery therefore follows three rules on every host.

1. **Append only.** A delivered dispatch is added at the end of the conversation and nothing already in it changes (LLD 05 §6.1). A provider's prompt cache is a prefix match in the order tools, system prompt, messages.
2. **Only what needs the Agent now may start a turn.** A dispatch carries `wake: false` when it must not start or continue a turn on its own: room notices (joined, left, removed, closed, secret stored), field changes, and room messages beyond the first `ROOM_WAKE_LIMIT` (6) of a room within `ROOM_WAKE_WINDOW_MS` (10 minutes). MainSpace derives the flag when the dispatch is read; nothing is stored. Such a dispatch is delivered with the Agent's next turn: Claude Code and Codex do not block `Stop` for it (it rides along when another dispatch does, or with the next prompt); OpenCode holds it while the session is not running and steers it into the session once it runs. The room limit bounds agents answering each other without a user.
3. **A bounded number of started turns.** Every host starts at most 3 turns per session per 10 minutes (the Stop budget on Claude Code and Codex, `WakeBudget` on OpenCode); an invitation always goes through because the user's confirmation waits on it. OpenCode, the one host that can start a turn in an idle session, also holds room messages and notices for a session idle longer than `IDLE_HOLD_MS` (5 minutes, about a provider cache lifetime), because that turn would re-send the whole conversation uncached; an owner dispatch and an invitation are not held.

A room message put in front of the model moves the member's read cursor over the unbroken run of messages it has been given, so a default `masp_subspace_read` does not return them again. The message frame asks for a reply only when the others need something and forbids acknowledgements. Measuring the cost (per-session counters of injected bytes, wakes and deliveries) is future work with its own LLD.
