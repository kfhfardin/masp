# MASP Box 6, Part 1: Low-Level Design — Dispatch

**Document 6** · Current delivery subsystem · Reviewed 2026-10-31

Owner dispatch shipped in 0.6.0. The same delivery queue now carries local room traffic and private approval outcomes. See [status](README.md), [SubSpaces/consent](07-lld-box6-part2-subspaces.md) and [TESTING.md](../TESTING.md).

## 1. Scope

**Codex development extension:** [LLD 08 §14.12](08-lld-unified-installation.md#1412-development-implementation-and-pinned-runtime-findings) reuses retained dispatches through Codex's active context/Stop hooks (`codex.context`, `codex.stop`) and metadata-bound recovery relay. Completely idle stock Codex wake-up is not implemented. Optional app-server injection remains a separate proposal; transport reconnection cannot replay uncertain writes or consume a secret again.

Durable delivery to one Agent, owner send/inbox/acknowledgement, host injection, long-polling and delivery bookkeeping. Agent-to-agent content lives in SubSpaces (LLD 07); private permission results are system notices to their own acting thread. Fully idle Claude wake-up and A2A remain future work.

### 1.1 Definitions

| Term | Meaning |
|---|---|
| Dispatch | `dsp_` item addressed to exactly one Agent |
| Kind | `owner`, `message`, `invitation`, `request`, `system` |
| Pending | No delivery claim recorded |
| Delivered | Claimed for host injection or consumed through a tool/read path; not proof the model finished or even received a crash-interrupted handoff |
| Acknowledged | Agent explicitly reported completion/outcome through `masp_ack` |
| Queue / steer | Host delivery hints; steer is used between steps where supported |
| Wake | OpenCode can start an idle turn; Claude Stop can continue a finishing turn, not a wholly idle session |

### 1.2 Adapter duty D8

Find pending items for owned sessions, claim each once, inject provenance-framed context through the supported host channel, and leave undeliverable/unowned sessions pending. D9 adds room framing; D10 adds native consent and private permission outcomes. All use the same persisted dispatch state.

### 1.3 Acceptance criteria

| ID | Criterion |
|---|---|
| A22 | Authenticated owner send creates one pending dispatch; idempotency reuses it; validates target/text |
| A23 | Pending long-poll returns matching items or an empty result at its deadline |
| A24 | Delivery claim and event happen once; repeated claim returns the first delivery channel |
| A25 | Idle OpenCode sessions can receive synthetic context and start a turn |
| A26 | Queue/steer use the host's supported delivery mode |
| A27 | Claude context/Stop delivery respects wake budget and stop-hook recursion protection |
| A28 | Bound inbox reads/acknowledgements cannot consume another Agent's items |
| A29 | Missing/unavailable host sessions leave items pending for a later viable delivery |
| A30 | Owner work is framed with provenance and acknowledgement guidance; text is not interpreted by MASP |
| A31 | No deletion; delivery/ack timestamps are conditional one-time updates |
| A32 | CLI/dashboard owner send and state views use the same service |

## 2. Installation

Both adapters ship inside the server package. Setup configures the long-lived OpenCode plugin and Claude's active hooks; the current authenticated checkout needs matching origin-bound credentials. Use DEPLOY.md's upgrade procedure rather than merely copying a new plugin over a healthy old server.

## 3. Components

`DispatchService` creates/lists/waits/claims/acknowledges. Repository constraints enforce once-only state transitions. Adapter-core provides frames, poller and claim-before-inject. OpenCode resolves Agent → native session and injects synthetic context. Claude's hook dispatcher fetches/claims during active events and applies the Stop wake budget.

## 4. Data

Schema v3 introduced `dispatch`; v4 added `kind`, `subspace_id`, `ref`. Fields include target Agent, sender, text, mode, idempotency key, independent monotonic `created_seq`, creation time, delivery time/channel, acknowledgement time/note. The dispatch sequence is **not the ledger event sequence**. Exact SQL/indexes are in `sqlite.ts`.

State is derived from timestamps. `dispatch.created` records sender plus text hash/length, not the text. Delivery/ack events use the target Agent as actor. Room-related rows may attach room metadata. Approval notices use `system`, an `apr_` reference and no room-content attachment.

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

The shared `DeliveredVia` values are `opencode.synthetic`, `opencode.steer`, `claude-code.context`, `claude-code.stop`, `tool.inbox`, `tool.ack`, `tool.read`, `tool.approval`.

### 5.6 Tools

`masp_inbox {state?, limit?}` shows the bound caller's pending/all readable items and marks returned pending items delivered. `masp_ack {dispatch_id, note?}` acknowledges its own item, delivering it first if still pending. OpenCode supplies session identity in process; Claude's PreToolUse token binds MCP calls. A displayed Agent ID alone cannot authenticate them.

### 5.7 CLI

```sh
masp send @reviewer "Review the callback change" --mode queue --wait 60
masp dispatches --pending
masp dispatches --agent @reviewer
```

The CLI reads the owner's local credential and sends it only to the matching configured origin. For a custom `--server`, configure `MASP_SERVER`/`MASP_PORT` consistently (DEPLOY.md). Handle resolution prefers the active holder, otherwise a unique historical match; ambiguity requires disambiguation.

### 5.8 Dashboard

The signed-in owner can send work from Agent detail and inspect Dispatches with state/channel/note. It cannot submit participation consent for the target Agent.

## 6. Behavior

### 6.1 Create

Insert dispatch and ledger event transactionally. `(sender, idempotency_key)` deduplicates repeated sends. After commit, the in-process notifier releases matching waits; rollback must not wake a poller with a nonexistent item. No 24-hour deletion/dedupe expiry is implemented.

### 6.2 Deliver

Fetch pending → resolve an owned host session → conditional claim → inject. The database rejects a second claim, even across adapter reloads. A crash after claim but before injection can lose the handoff; MASP does not promise lossless end-to-end exactly-once delivery. Unknown/gone sessions stay pending when no claim can be made.

### 6.3 Framing

- Owner work: `[MASP dispatch … from the owner …]`, not the session user's own words; includes `masp_ack` guidance.
- Room content: `[MASP subspace …]`, names peer/room, treats content as data and supplies room reply/read guidance.
- Approval outcome: `[MASP dispatch … · permission result apr_…]`, private status for this session, not a new user task. Retrieve a missing result internally; do not repeat the action or ask the user to relay the answer. No secret value is included.

### 6.4 Mode

OpenCode chooses steer only for a running session with a steer dispatch; otherwise queue. Claude delivers at its next supported hook and does not create a new idle-session process.

### 6.5 Claude wake budget

Default three Stop continuations per ten minutes. `stop_hook_active` prevents recursive continuation. No pending items means no block. The budget is persisted in per-session metadata; a Stop hook is not an idle polling daemon.

### 6.6 Inbox and acknowledgement

Inbox reads mark only the returned readable items delivered. Ack validates ownership and records a cleaned note once; an ack of a pending item also records its delivery. Room content is filtered by participation consent. Invitations/access decisions may carry permitted admission metadata before membership.

### 6.7 Resume and approval results

Pending rows persist across server/host restarts. A terminal permission decision creates one private outcome notice in the same transaction. Direct result collection consumes it through `tool.approval`; OpenCode's native callback uses `collect: true`, while MCP collects synchronously before returning its tool result. If no result was collected, the existing adapter channel delivers the notice. That is durable queueing, not a new fully-idle Claude wake mechanism.

## 7. OpenCode

One poller per plugin instance, platform-scoped authenticated long-poll. `PluginStore.findSession` resolves the recipient. Session status is tracked from host events. `session.synthetic` injects queued/steered context; room batches group compatible items by recipient/room/mode. The poller resumes by querying pending database rows, not an unimplemented `lastDispatchSeq` cursor.

## 8. Claude Code

SessionStart/UserPromptSubmit fetch pending for the bound session, claim and append framed text to context. Stop uses the same queue with the wake budget and may return a block reason. PreToolUse binds identity for model tools but does not become a separate dispatch pump. Idle-at-prompt delivery remains deferred until an active hook.

## 9. Code structure

Shared wire: `dispatch.ts`. Domain: `services/dispatch.ts`. HTTP: `routes/dispatches.ts`, per-Agent handlers in `agents.ts`. CLI: `send.ts`. Shared transport/framing: adapter-core `dispatch.ts`/`client.ts`. Host injection: OpenCode `deliver.ts`, Claude `dispatch.ts`/`wake.ts`.

## 10. Configuration

`MASP_DISPATCH_WAIT_MAX_S` defaults to 30 seconds; see DEPLOY.md for parser bounds. OpenCode `dispatch.enabled` and `pollWaitS` control its poller. Claude `meta.json` has `dispatch.enabled` and `wakeBudget`. These settings do not authorize a room join or secret transfer.

## 11. Security

Owner creation is authenticated; Agent reads/claims/acks are scoped; adapter-wide polls are platform-scoped. Room content additionally requires consent. Bodies are not interpreted by MainSpace and are not copied to event/log payloads. Permission notices carry fixed outcome metadata rather than private proposals or secret results.

## 12. Verified host observations

The original S7–S10 spikes established OpenCode synthetic idle wake and Claude Stop continuation. Current I26 verifies both channels; I31 verifies room frames/batches; I34 verifies native permission boundaries; I35 verifies private uncollected outcomes after reconnect. Dated observations are evidence, not universal promises for every future host version.

## 13. Tests

Core targets: `DispatchService.create`, `DispatchService.markDelivered`, `DispatchPoller.once`, `frameDispatch`, `decideDelivery`, `stopDecision` and the relevant hook dispatcher. I24 covers HTTP, I25 MCP tools, I26 both host delivery channels, I27 CLI. I35 covers approval-result delivery. Exact files/scopes and approval dates are in TESTING.md.

## 14. Delivery history

0.6.0 delivered owner dispatch; the historical 67-unit/50-integration result and M3 are recorded in TESTING.md. Current totals include SubSpaces, authentication, consent and outcome notifications and are listed separately.

## 15. Later parts and current extensions

Part 2 is implemented with SubSpaces and native consent (LLD 07), not a future generic `masp_send` API. Part 3 is fully idle Claude wake-up; Part 4 is A2A federation. Multi-user administrator visibility/delegation belongs to future identity work and does not let a MainSpace administrator supply another thread's human consent.
