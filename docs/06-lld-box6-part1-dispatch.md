# MASP Box 6, Part 1: Low-Level Design, Dispatch (MainSpace → Agent)

**Document 6** | Status: v1.0, as built and released (0.6.0) | Date: 2026-10-29

Box 6 (protocol and relay) is built in parts. This is **Part 1: dispatch**, the one direction that does not exist yet: MainSpace sends information to an Agent, the Agent receives it inside its session, works on it, and reports back. Boxes 1 and 2 only ever carried information *out of* sessions (registration, activity, descriptions) and *lists* into them (the active table). Nothing yet puts a piece of work in front of one specific agent.

Later parts, on the same table and the same delivery duty: Part 2, agent → agent (the sender is an Agent, with threads and mentions); Part 3, wake-up of a fully idle Claude Code session through its inbox socket; Part 4, MainSpace as an A2A relay. §15 outlines them so Part 1 leaves room; nothing from them is in scope here.

The structure follows LLD 05: Part A is platform-agnostic and complete without any adapter; Parts B and C are one adapter each; Part D is code, tests and delivery.

---

# Part A: the dispatch core (platform-agnostic)

## 1. Scope

A **dispatch** is one message from MainSpace to one Agent. In Part 1 the sender is the MainSpace's Principal (`prn_local`), writing from the dashboard, the CLI (`masp send`) or `POST /v1/agents/{id}/dispatches`. On a single-user MainSpace that Principal is at once the **owner** of every agent and the **administrator** of the box; the design keeps the two apart (§1.1, §15), and Part 1 grants only what an owner has: a Principal dispatches to agents it owns. The agent gets it inside its session, framed as coming from the owner through MASP (not as the user's own words), starts or continues a turn on it when its host allows, and closes the loop with `masp_ack`. Every dispatch is kept forever with its state; an undelivered one is visible to humans until it lands.

In scope:

- The `dispatch` table (schema v3), three states derived from timestamps: `pending` → `delivered` → `acknowledged`.
- `DispatchService`: create, list, long-poll for pending, mark delivered (once only), acknowledge.
- HTTP: `POST /v1/agents/{id}/dispatches`, `GET /v1/dispatches` (humans and adapters, with `wait=` long-poll), `POST /v1/dispatches/{id}/delivered`, `POST /v1/dispatches/{id}/ack`.
- Two tools on the existing tool path: `masp_inbox` (my dispatches) and `masp_ack` (I am done with this one), in process in OpenCode, over `/mcp` in Claude Code.
- Adapter duty **D8, deliver**: get a dispatch in front of the session's model, start a turn when the session is idle, report `delivered` once with the channel used.
- OpenCode: the plugin long-polls and delivers through `session.synthetic` (`queue` or `steer`).
- Claude Code: delivery at the next hook that reaches the model: `UserPromptSubmit` / `SessionStart` (`additionalContext`) and, for a session that is finishing a turn, `Stop` (block with the dispatch as the reason, within a wake budget).
- `masp send` and a *Send* box on the dashboard; a *Dispatches* view.
- Ledger: `dispatch.created`, `dispatch.delivered`, `dispatch.acknowledged`.

Out of scope (later parts): agents as senders, replies, threads, mentions, broadcasts, waking an idle Claude Code session that is waiting at the prompt (Part 3, socket courier), attachments, A2A, any key beyond the agent key, auth, remote MainSpace.

### 1.1 Definitions

| Term | Meaning |
|---|---|
| Dispatch | One message from a sender to one Agent, with a lifecycle. `dsp_` + UUIDv7. |
| Sender | A Principal id, in Part 1 always `prn_local`. The column holds any id so that Part 2 can put an `agt_` in it and a team MainSpace another `prn_`. |
| Owner | The Principal whose session created an Agent (HLD §4). Owning an Agent is what permits dispatching to it. |
| Administrator | A Principal **role**, not a kind of sender: the operator of a team MainSpace, able to see and dispatch to agents it does not own. Does not exist in Part 1 (loopback, one Principal); defined in Box 3 with its visibility rules (§15). Nothing here may assume operator = owner, except the single-user default. |
| Pending | Created, not yet in front of the model. Visible to the agent through `masp_inbox` and to humans. |
| Delivered | An adapter put it in front of the model through a host channel (`delivered_via` says which), or the agent read it with `masp_inbox`. Happens once. |
| Acknowledged | The agent called `masp_ack` with an optional note. The owner sees the outcome. |
| Mode | `queue` (default): deliver at the next natural point (idle session: now; busy session: when the turn ends). `steer`: deliver between tool calls of a running turn where the host supports it. |
| Wake | Delivery that starts a model turn without the user typing. OpenCode: `session.synthetic` on an idle session. Claude Code, Part 1: `Stop` block only; a session idle at the prompt is not woken (Part 3). |

### 1.2 The adapter contract, extended

Box 1 defined duties D1–D5, Box 2 added D6 (context) and D7 (tools bound to the session). Part 1 adds one:

| Duty | What the adapter must do | OpenCode | Claude Code |
|---|---|---|---|
| **D8 Deliver** | Learn of pending dispatches for its sessions; put each one in front of the model, framed by `frameDispatch` (adapter-core, identical on every platform); start a turn when the host allows; report `POST /v1/dispatches/{id}/delivered` with `via` once, before or as the model sees it; never deliver one twice; if the host has no channel open right now, leave it pending | Long-poll `GET /v1/dispatches?state=pending&platform=opencode&wait=25`; `session.synthetic({ delivery })` | At each synchronous hook: fetch pending for the session; `UserPromptSubmit`/`SessionStart` → `additionalContext`; `Stop` → block with reason, within budget |

The tools `masp_inbox` and `masp_ack` ride on D7 unchanged: defined once in `@masp/shared`, served by `/mcp` and registered in process.

### 1.3 Acceptance criteria

| # | Criterion |
|---|---|
| A22 | `POST /v1/agents/{id}/dispatches` creates a pending dispatch with `dispatch.created` (actor `prn_local`); `404` for an unknown agent; `400` over 4000 chars; same `idempotency_key` returns the same dispatch. |
| A23 | `GET /v1/dispatches?state=pending&wait=25` returns at once when something is pending and otherwise holds the connection until a dispatch is created or the wait elapses (then `{ dispatches: [] }`). |
| A24 | `POST /v1/dispatches/{id}/delivered` succeeds once (`200`), then answers `409 ALREADY_DELIVERED` with the first `delivered_via`; `dispatch.delivered` is written once with the agent as actor. |
| A25 | An OpenCode session that is idle receives a dispatch as a new turn within 2 s of creation, framed as from the owner through MASP; the registry shows `delivered`, `via: opencode.synthetic`. |
| A26 | An OpenCode session that is mid-turn receives a `queue` dispatch when the turn ends and a `steer` dispatch between tool calls. |
| A27 | A Claude Code session receives a pending dispatch as `additionalContext` at its next `UserPromptSubmit` or `SessionStart`, and a session finishing a turn is continued by `Stop` with the dispatch as the reason, at most `wakeBudget` times per 10 minutes; `stop_hook_active` prevents a loop. |
| A28 | `masp_inbox` lists the caller's dispatches newest first with their state; reading a pending one marks it delivered `via: tool.inbox`. `masp_ack { dispatch_id, note? }` moves it to acknowledged with `dispatch.acknowledged` (actor the agent); acknowledging another agent's dispatch is `403 NOT_YOURS`; twice is `409 ALREADY_ACKNOWLEDGED`. |
| A29 | A dispatch to an agent whose session is gone stays pending, shows in the dashboard as such, and is delivered when the session resumes (OpenCode resume event; Claude Code `SessionStart source: resume`). |
| A30 | The framed text names the sender, the dispatch id and the time, says it came through MASP and not from the user, and tells the agent to `masp_ack` when done. The dispatch body is never interpreted by MASP. |
| A31 | No `DELETE`. The only new `UPDATE`s are `markDelivered … WHERE delivered_at IS NULL` and `acknowledge … WHERE acknowledged_at IS NULL`. |
| A32 | `masp send @handle "text"` and the dashboard *Send* box create dispatches; the *Dispatches* view shows every dispatch with state, sender, agent, channel, note. |

## 2. Installation

Nothing new to install. `masp setup` already places both adapters; 0.6.0 ships the delivery code inside them. Claude Code's `Stop` hook becomes synchronous in `settings.json` (`upsertClaudeSettings` rewrites our entry; foreign entries untouched). `masp doctor` adds one line: pending dispatches older than 10 minutes, if any.

## 3. Component design

```
owner ── dashboard / masp send / HTTP ──► POST /v1/agents/{id}/dispatches
                                                │ dispatch.created
                                                ▼
                                      ┌──────────────────┐
                                      │  DispatchService  │ ◄── GET /v1/dispatches?wait=25  (adapters long-poll)
                                      │  (MainSpace)      │ ◄── POST …/delivered (once)      (adapter, actor = agent)
                                      │                   │ ◄── masp_inbox / masp_ack       (/mcp, in process)
                                      └──────────────────┘
          ┌──────────────────────────────┴──────────────────────────────┐
          ▼                                                             ▼
  OpenCode plugin (D8)                                         Claude Code hook (D8)
  DispatchPoller: long-poll, match agent_id → sessionID,        at SessionStart / UserPromptSubmit: pending → additionalContext
  frameDispatch, session.synthetic({ delivery }), report via        at Stop: pending → { decision: "block", reason } within budget
```

### 3.1 Responsibilities

| Component | Where | Responsibility |
|---|---|---|
| `DispatchService` | `packages/mainspace/src/services/dispatch.ts` | Create (idempotent), list with filters, `pending(platform?, since?)`, `waitForPending` (in-process notifier, bounded wait), `markDelivered` (conditional), `acknowledge` (conditional, ownership check), every write with its ledger event in the same transaction. Knows no platform; `platform` is a filter column joined from `agent`. |
| Routes | `routes/dispatches.ts`, `routes/agents.ts` | The HTTP faces in §5. |
| Tools | `@masp/shared` `tools.ts`; `routes/mcp.ts`; OpenCode `tools.ts` | `masp_inbox`, `masp_ack`, same pattern as Box 2. |
| `frameDispatch` | `@masp/adapter-core` `dispatch.ts` | Pure: dispatch → the text the model sees (§6.3). |
| `DispatchClient` | `@masp/adapter-core` `client.ts` | `pending({ platform, wait })`, `delivered(id, agentID, via)`; never throws. |
| `DispatchPoller` | `@masp/adapter-core` `dispatch.ts` | The long-poll loop with backoff and a `deliver(dispatch, sessionID)` callback; shared by any adapter with a long-lived process (OpenCode now; Cursor later). |
| OpenCode `deliver.ts` | `packages/adapters/opencode/src/` | `decideDelivery` (pure: session status + mode → `synthetic`/`steer`/`hold`), the `session.synthetic` call. |
| Claude Code `dispatch.ts` | `packages/adapters/claude-code/src/` | `stopDecision` (pure: pending + budget + `stop_hook_active` → block or not); fetch pending in `HookDispatcher`. |
| CLI | `packages/mainspace/src/cli.ts` | `masp send <@handle|agent_id> <text> [--mode steer]`, `masp dispatches [--pending]`. |
| Dashboard | `routes/ui.ts` | *Send* box in the agent detail panel; *Dispatches* view; pending count in the nav. |

## 4. Data design

### 4.1 Schema delta (forward-only, idempotent; `schema_version` 3)

```sql
CREATE TABLE IF NOT EXISTS dispatch (
  id               TEXT PRIMARY KEY,          -- dsp_ + UUIDv7
  agent_id         TEXT NOT NULL REFERENCES agent(id),
  sender           TEXT NOT NULL,             -- prn_local in Part 1; agt_… from Part 2
  text             TEXT NOT NULL,             -- ≤ 4000 chars, stored verbatim
  mode             TEXT NOT NULL DEFAULT 'queue',   -- queue | steer
  idempotency_key  TEXT,
  created_at       INTEGER NOT NULL,
  delivered_at     INTEGER,
  delivered_via    TEXT,                      -- opencode.synthetic | opencode.steer | claude-code.context | claude-code.stop | tool.inbox
  acknowledged_at  INTEGER,
  ack_note         TEXT                       -- ≤ 1000 chars
);
CREATE INDEX IF NOT EXISTS dispatch_agent_idx   ON dispatch(agent_id, created_at);
CREATE INDEX IF NOT EXISTS dispatch_pending_idx ON dispatch(delivered_at, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS dispatch_idem_idx ON dispatch(sender, idempotency_key) WHERE idempotency_key IS NOT NULL;
```

State is derived, never stored: `acknowledged_at` → `acknowledged`; else `delivered_at` → `delivered`; else `pending`. The same rule as presence in Box 1: timestamps are the truth.

### 4.2 Ledger

| Event | Actor | Subject | Payload | When |
|---|---|---|---|---|
| `dispatch.created` | the sender (`prn_local`) | `dispatch` / `dsp_…` | `{ agent_id, mode, text_hash, length }` | on create. The text itself is not in the event: the ledger is a log of state, the dispatch row holds the content. |
| `dispatch.delivered` | the receiving Agent | `dispatch` | `{ via }` | on the first `delivered` (adapter or `masp_inbox`). The adapter acts for its agent, as in `agent.online`. |
| `dispatch.acknowledged` | the receiving Agent | `dispatch` | `{ note }` | on `masp_ack`. |

### 4.3 Adapter-side state (delta)

| Adapter | New state |
|---|---|
| OpenCode | `meta.lastDispatchSeq` in plugin storage (resume the long-poll after a reload without re-reading history); nothing per dispatch: once-only is enforced by the server. |
| Claude Code | Per session in `agents.json` `meta`: `wakes: number[]` (timestamps of `Stop` blocks in the last 10 min, the budget). `meta.json`: `dispatch { enabled, wakeBudget }`. |

## 5. Interface specification

### 5.1 `POST /v1/agents/{agent_id}/dispatches`

Body `{ text: string (1..4000), mode?: "queue" | "steer", idempotency_key?: string }`. `201` with the dispatch; `200` with the existing one on a repeated `idempotency_key`; `400 VALIDATION`; `404 NOT_FOUND`. Sender is `prn_local` (loopback, single owner; Box 3 binds it to a key).

### 5.2 `GET /v1/dispatches`

Query: `state=pending|delivered|acknowledged`, `agent_id=`, `platform=`, `since=<seq>` (ledger seq of `dispatch.created`, keyset), `limit=` (default 50, max 200), `wait=<s>` (0..30; only with `state=pending`). Returns `{ dispatches: [...], next_cursor, seq }`. With `wait`, the handler returns immediately when there is anything pending matching the filter, otherwise parks on the service's notifier and returns on the next `create` matching the filter or at the deadline with an empty list. One notifier, in process; this is a single-process server (SQLite), so no cross-process signalling is needed.

Dispatch shape (everywhere): `{ dispatch_id, agent_id, agent_handle, sender, sender_name, text, mode, state, created_at, delivered_at, delivered_via, acknowledged_at, ack_note }`.

### 5.3 `POST /v1/dispatches/{dispatch_id}/delivered`

Body `{ agent_id, via }`. `200` with the dispatch; `404`; `403 NOT_YOURS` when `agent_id` is not the dispatch's agent; `409 ALREADY_DELIVERED { delivered_via, delivered_at }`. The conditional update is the once-only guarantee: `UPDATE dispatch SET delivered_at = ?, delivered_via = ? WHERE id = ? AND delivered_at IS NULL`, and the event is written only when a row changed.

### 5.4 `POST /v1/dispatches/{dispatch_id}/ack`

Body `{ agent_id, note?: string (≤ 1000) }`. `200`; `404`; `403 NOT_YOURS`; `409 ALREADY_ACKNOWLEDGED`. Acknowledging a pending dispatch also marks it delivered `via: tool.ack` first (the agent evidently saw it).

### 5.5 `GET /v1/agents/{agent_id}/dispatches`

The agent's own list, newest first, `?state=`; same shape. Used by `masp_inbox` and the dashboard detail panel.

### 5.6 Tools (`@masp/shared` `tools.ts`)

| Tool | Input | Output | Notes |
|---|---|---|---|
| `masp_inbox` | `{ agent_id?, state?: "pending" \| "all", limit? (default 20) }` | `{ dispatches: [...], pending: n }` | Reading marks each returned pending dispatch delivered `via: tool.inbox`. The description says: "Dispatches sent to you through MASP by the owner. Pending ones are work you have not seen yet." |
| `masp_ack` | `{ agent_id?, dispatch_id, note? }` | the dispatch | "Tell the owner you are done with a dispatch, with a one-line note of the outcome." |

`agent_id` is ignored in process (the session is the agent) and required over `/mcp` (from the identity line), exactly as in Box 2.

### 5.7 CLI

```
masp send <@handle | agent_id> <text…>   [--mode queue|steer] [--server URL]
masp dispatches [--pending] [--agent @handle] [--limit n]
```

`send` resolves a handle against active agents first, then the directory; an ambiguous handle (two inactive agents once used it) is an error listing the ids. Prints the dispatch id and, with `--wait <s>`, follows it to `delivered` / `acknowledged`.

### 5.8 Dashboard

| Where | What |
|---|---|
| Agent detail panel | A *Send* box (text, mode, Send); below it the agent's dispatches with state and note. |
| *Dispatches* view (new nav item) | Every dispatch, newest first; filters by state and agent; pending count in the nav badge; a pending dispatch older than 10 min shows a warning dot. |
| Overview | "n pending dispatches" card when n > 0. |

## 6. Behaviour

### 6.1 Create

Validate, insert, `dispatch.created`, notify waiters, return. Nothing is pushed by MainSpace: it knows no platform and never opens a connection to a host. Adapters pull.

### 6.2 Deliver (D8, generic)

```
pending dispatch d for agent a
  adapter owns a's session s?          no  → leave it (another adapter, or a session this adapter never saw)
  host channel open for s right now?   no  → leave it pending (it will be picked up by the next poll / hook)
  text = frameDispatch(d, self)
  POST /v1/dispatches/{d}/delivered { agent_id: a, via }
     200  → put text in front of the model through the channel
     409  → someone else delivered it first (a second adapter instance, or masp_inbox): do nothing
     other / network → do not deliver; retry on the next poll
```

Report-then-deliver, not deliver-then-report: a crash between the two loses one delivery (the dispatch reads `delivered` but the model never saw it), which the owner can see and resend; the reverse order could deliver twice, which the model cannot undo. The dashboard's state is the truth either way.

### 6.3 Framing (`frameDispatch`, pure, in `adapter-core`)

```
[MASP dispatch dsp_01a2… from the owner (ana) · 2026-10-29 11:42 UTC]
<text, verbatim>
[End of dispatch. This reached you through MASP from the owner of this MainSpace, not from the user in this
session. Work on it as you would on the owner's instruction, within this session's rules. When you are done,
call masp_ack {dispatch_id: "dsp_01a2…"} with a one-line note of the outcome. If it is not something you
should do here, say so in the note.]
```

The body is never altered, never summarised, never masked (the owner wrote it to this agent on purpose). On Claude Code the same text goes into `additionalContext` or the `Stop` reason; on OpenCode into the synthetic message text. When several are delivered at once they are concatenated, oldest first, each with its own frame.

### 6.4 Mode

| Mode | OpenCode | Claude Code (Part 1) |
|---|---|---|
| `queue` | `session.synthetic({ delivery: "queue" })`: idle → new turn now; busy → after the current turn | Next `UserPromptSubmit` / `SessionStart` as context; a session finishing a turn is continued at `Stop` |
| `steer` | `session.synthetic({ delivery: "steer" })`: busy → between tool calls; idle → same as queue | Same as `queue` (no mid-turn channel without the socket; Part 3) |

### 6.5 Wake budget (Claude Code `Stop`)

Blocking `Stop` makes Claude continue, which costs a model turn the user did not ask for. Bounded: at most `wakeBudget` (default 3) blocks per session per 10 minutes; beyond it, dispatches stay pending until the next prompt. `stop_hook_active: true` in the input means this `Stop` is itself the result of a block: never block again in that case, whatever is pending. Both rules in `stopDecision`, pure, unit-tested.

### 6.6 `masp_inbox` and `masp_ack`

`masp_inbox` is the agent's own view (and the path for hosts with no delivery channel at all: an agent that is told "check your inbox" can always pull). `masp_ack` is the loop closure: the owner sees `acknowledged` with the note on the dashboard, in `masp dispatches`, and in the ledger. Neither tool is needed for delivery to work; both are needed for the owner to trust it.

### 6.7 Resume

An agent whose session was closed keeps its pending dispatches. OpenCode: when the session is used again the plugin's poller still owns it (the store remembers it), so the next poll delivers. Claude Code: `SessionStart` with `source: resume` injects everything pending. Nothing expires in Part 1; the dashboard shows age.

---

# Part B: OpenCode adapter (D8)

## 7. OpenCode

### 7.1 Poller

One `DispatchPoller` per plugin instance: `GET /v1/dispatches?state=pending&platform=opencode&wait=25`, backoff 1 s → 30 s on errors, resumed from `meta.lastDispatchSeq`. For each dispatch: `store.findByAgentID(agent_id)` (new index in `PluginStore`, in memory); unknown → skip (a session this plugin instance did not register: another project's instance will). Known → `decideDelivery`.

### 7.2 `decideDelivery` (pure)

Inputs: the session's status as the plugin last saw it (`idle` / `running`, from `session.status` events it already subscribes to for activity), the dispatch mode. Output: `{ channel: "opencode.synthetic" | "opencode.steer", delivery: "queue" | "steer" }` or `hold` (session unknown to the host: a deleted session answers `404` on `session.get`, leave pending).

### 7.3 Delivery call

`host.session.synthetic({ sessionID, text: framed, description: "MASP dispatch", delivery, metadata: { masp: { dispatch_id } } })` (S7, S8). A synthetic message is shown to the model as injected context, not as the user's words, and starts a turn on an idle session like a prompt does; the transcript records it as `synthetic`, so provenance is in the message type as well as in the frame. `via` is `opencode.synthetic` (queue) or `opencode.steer`.

The context hook (Box 2) then sees the framed dispatch as the last user text (S10); `lastUserText` skips text beginning with `[MASP dispatch` so `working_on` keeps the user's last words.

### 7.4 Options

```jsonc
"dispatch": { "enabled": true, "pollWaitS": 25 }
```

---

# Part C: Claude Code adapter (D8)

## 8. Claude Code

### 8.1 At the synchronous hooks

`SessionStart`, `UserPromptSubmit`: after the Box 2 context, `GET /v1/agents/{id}/dispatches?state=pending`; for each, `POST …/delivered { via: "claude-code.context" }`, then append the framed text to `additionalContext` (after the active table). Cost: one more loopback GET per hook, ~10 ms.

### 8.2 At `Stop`

`Stop` becomes synchronous. Input gains `stop_hook_active`. `stopDecision(pending, wakes, stopHookActive, now)`:

- `stopHookActive` → `continue` (no block, ever).
- no pending → `continue`.
- `wakes` in the last 10 min ≥ `wakeBudget` → `continue` (stay pending; log once).
- else → `block` with `reason = frameDispatch(...)` joined; record the wake; report each delivered `via: "claude-code.stop"` before printing.

Output on block: `{"decision":"block","reason":"<framed dispatches>"}` on stdout, exit 0. Claude continues the turn with the reason as its input. This revises the Box 1 rule "never return a hook decision" for `Stop` only; `AGENTS.md` of the adapter records the revision and the budget.

### 8.3 Not in Part 1

A Claude Code session that is idle at the prompt is not woken; its dispatch waits for the next prompt (visible as pending). Part 3 adds the socket courier (Appendix A of LLD 05). The hook already captures nothing from `CLAUDE_CODE_MESSAGING_SOCKET`; Part 3 starts by persisting it.

### 8.4 `meta.json`

`"dispatch": { "enabled": true, "wakeBudget": 3 }`, written by setup, kept on upgrade.

---

# Part D: code, tests, delivery

## 9. Code structure (delta)

| Package | New / changed |
|---|---|
| `shared` | `dispatch.ts`: `DispatchMode`, `Dispatch`, `CreateDispatchRequest`, `DeliveredRequest`, `AckRequest`; `tools.ts`: `masp_inbox`, `masp_ack`; `DISPATCH_TEXT_MAX = 4000`, `ACK_NOTE_MAX = 1000` |
| `mainspace` | `db/schema.sql` (v3 block), `db/sqlite.ts` (`insertDispatch`, `listDispatches`, `markDelivered`, `acknowledge`, `migrateV3`), `services/dispatch.ts`, `routes/dispatches.ts`, `routes/agents.ts` (+2), `routes/mcp.ts` (+2 tools), `routes/ui.ts`, `cli.ts` (`send`, `dispatches`), `setup/claude.ts` (`Stop` sync), `setup/doctor.ts` |
| `adapter-core` | `dispatch.ts`: `frameDispatch`, `DispatchPoller`; `client.ts`: `pending`, `delivered`, `ack` |
| `adapters/opencode` | `deliver.ts` (`decideDelivery`, the prompt call), `index.ts` (+ poller), `store.ts` (agent-id index), `tools.ts` (+2), `context.ts` (skip framed dispatches) |
| `adapters/claude-code` | `dispatch.ts` (`stopDecision`), `dispatch.ts` in `HookDispatcher` (fetch + context + Stop), `types.ts` (`stop_hook_active`), `hook.ts` (print the decision) |
| `test-integration` | harness: `isIdle(s)`, `lastModelInput(s)` where observable; I24–I27 |

## 10. Configuration

| Variable / option | Default | Meaning |
|---|---|---|
| `MASP_DISPATCH_WAIT_MAX_S` | `30` | Cap on `?wait=` |
| OpenCode `dispatch.enabled`, `dispatch.pollWaitS` | `true`, `25` | Poller on/off, long-poll length |
| Claude Code `meta.dispatch.enabled`, `meta.dispatch.wakeBudget` | `true`, `3` | Delivery on/off, `Stop` blocks per 10 min |

## 11. Security notes

- Loopback, single Principal: the sender is `prn_local` without proof. Box 3 binds `send` to the owner key and `delivered`/`ack` to the agent key; the shapes here already carry `agent_id` and `sender` so that binding is a check, not a redesign.
- Ownership, not operation, is the authority to dispatch. Running the server process does not by itself permit putting work in front of an agent; on a team MainSpace that needs the administrator role (§15), which is a Principal-level grant with its own visibility rules. Part 1 writes no code path that an administrator would reuse without a check.
- The framing is the whole defence against a dispatch being taken as the user's words (A13, SEC-2): sender, channel and "not from the user" are stated on both ends of the body; the body is untouched.
- A dispatch body can contain anything the owner typed; MASP never interprets it, logs only its hash and length, and shows it in full only on the dashboard and to the receiving agent.
- Wake costs tokens: OpenCode starts a turn per dispatch to an idle session (that is the feature); Claude Code is bounded by `wakeBudget`. `masp send` prints "will start a turn" when the target is idle.
- Once-only delivery is a database condition, not adapter memory: two adapters, a reload, or a tool read cannot double-deliver.

## 12. Spikes (resolved 2026-10-29, before step 1)

| # | Question | Answer | Consequence |
|---|---|---|---|
| S7 | Does the plugin host on the installed OpenCode (desktop 2.0.28) expose `session.prompt`? | Yes: `ctx.session` has `prompt`, `synthetic`, `wait`, `get`, `create`, `hook`, … (dumped from the live runtime). The service HTTP API has the same routes (`POST /api/session/{id}/prompt`, `…/synthetic`) | The plugin delivers in process; the service API stays the fallback used by the harness |
| S8 | Does `session.synthetic` start a turn on an idle session? | Yes. `POST …/synthetic { text, description, delivery: "queue" }` on an idle session with a provider configured started a turn and the model answered the framed text (`PONG`). The message is typed `synthetic`, not `user`, so the transcript shows it as injected context | **`synthetic` is the OpenCode channel** (`via: opencode.synthetic`): provenance by message type, not only by framing. `prompt` is not used |
| S9 | Claude Code `Stop` block | `{"decision":"block","reason":"…"}` on stdout; the reason reached the model verbatim (it answered `PONG2`); the follow-up `Stop` carried `stop_hook_active: true`; `Stop` input also has `last_assistant_message`, `permission_mode`, `prompt_id`. Tested through `claude -p --settings <file>` with a one-off hook, the user's settings untouched | §8.2 stands; `stop_hook_active` is the loop guard |
| S10 | Does the injected text reach the Box 2 context hook as the last user text? | Yes: the spike session's `working_on` became the framed dispatch | `lastUserText` skips text starting with `[MASP dispatch` |
| S11 | Long-poll under `@hono/node-server` | Proven by I24 (`wait=` returns on create, empty at the deadline) | — |

## 13. Test plan

### 13.1 Core functions (unit)

| Function | File | Proves |
|---|---|---|
| `DispatchService.create` | `packages/mainspace/test/dispatchCreate.test.ts` | Validation, idempotency, event with `prn_local` actor and no text, notifier fires |
| `DispatchService.markDelivered` (with `acknowledge`) | `packages/mainspace/test/markDelivered.test.ts` | Once only (`409` second time), `NOT_YOURS`, event actor is the agent, ack of a pending one delivers first, state derivation |
| `frameDispatch` | `packages/adapter-core/test/frameDispatch.test.ts` | Sender, id, time, verbatim body, the two framing lines, several joined oldest first |
| `DispatchPoller.run` | `packages/adapter-core/test/pollerRun.test.ts` | Long-poll loop with fake client: delivers known agents, skips unknown, backoff on error, resumes from seq, stops cleanly |
| `decideDelivery` | `packages/adapters/opencode/test/decideDelivery.test.ts` | idle/queue → synthetic; running/queue → queue; running/steer → steer; unknown → hold |
| `stopDecision` | `packages/adapters/claude-code/test/stopDecision.test.ts` | `stop_hook_active` never blocks; budget; pending → block with the framed reason; wakes recorded |
| `HookDispatcher.handle` (extended) | existing `handle.test.ts` | Pending dispatches appended to `additionalContext`, delivered reported first |

### 13.2 Integration tests (each needs approval before the file exists)

| Id | File | Exercises | Why it must exist |
|---|---|---|---|
| I24 | `test-integration/server/I24-dispatch-http.test.ts` | `POST /v1/agents/{id}/dispatches` (201/200 idem/400/404), `GET /v1/dispatches` filters and `wait=` (returns on create, empty at deadline), `…/delivered` once and 409/403, `…/ack` 200/409/403, agent list, ledger events with the right actors | The HTTP faces of `DispatchService`, used by every adapter and the CLI |
| I25 | `test-integration/server/I25-dispatch-tools.test.ts` | Over `/mcp`: `masp_inbox` marks delivered `via: tool.inbox`; `masp_ack` with note; `NOT_YOURS` from another agent | The tool path is the only delivery channel a host without hooks has |
| I26 | `test-integration/adapters/I26-dispatch-deliver.test.ts` | Per harness, duty D8: dispatch to idle A → the platform's channel carries the framed text (OpenCode: a new user message on the session, through the service API; Claude Code: `additionalContext` at the next prompt and a `Stop` block within budget, no block with `stop_hook_active`); registry `delivered` with the right `via`, `dispatch.delivered` actor A; dispatch to a session the adapter does not own stays pending; delivered once when two pollers run | The generic delivery duty on both platforms; the proof that "MainSpace → agent" works end to end without a model |
| I27 | `test-integration/server/I27-cli-send.test.ts` | `masp send @handle "text"` and `masp dispatches --pending` against a running server; handle resolution, ambiguity error, `--wait` follow | The owner's command-line face |
| M3 | manual, owner's machine | From the dashboard, send to an idle real OpenCode thread: it starts a turn, works, calls `masp_ack`; send to a real Claude Code session mid-task: it continues at `Stop` with the dispatch; the note shows on the dashboard | The real products and real models |

### 13.3 Coverage matrix additions

`POST /v1/agents/{id}/dispatches`, `GET /v1/dispatches` (+ `wait`), `POST /v1/dispatches/{id}/delivered`, `POST /v1/dispatches/{id}/ack`, `GET /v1/agents/{id}/dispatches`, `masp_inbox`, `masp_ack`, D8 per harness, `masp send`, `masp dispatches`, dashboard *Dispatches* view (I8 extended).

## 14. Delivery plan (0.6.0)

Status: all steps done on 2026-10-29 (commits `847fd8d`, `8fd0bfa`, `c93b434`, `dae593f`, `8d7ea1d`); released as 0.6.0. 67 unit tests, 50 integration tests on both harnesses, M3 performed with the real Claude Code and the real OpenCode. One finding during M3, recorded in the OpenCode adapter's `AGENTS.md`: on the Code Mode runtime in-process tools need a declared namespace and JSON-Schema inputs to reach the model at all.

| Step | Output | Done when |
|---|---|---|
| 0 | This LLD approved; `TESTING.md` rows I24–I27, M3 approved; spikes S7–S11 recorded in §12 | Owner approves |
| 1 | `shared` dispatch types and tools; schema v3; `DispatchService`; routes incl. long-poll; `/mcp` tools; unit tests `dispatchCreate`, `markDelivered` | I24, I25 green |
| 2 | `adapter-core`: `frameDispatch`, `DispatchClient`, `DispatchPoller`; unit tests | `npm run check` green |
| 3 | OpenCode: poller, `decideDelivery`, delivery call (per S7), context skip, tools; harness `lastModelInput` | I26 `[opencode]` green |
| 4 | Claude Code: context delivery, `Stop` sync + `stopDecision`, meta; setup/doctor; harness extensions | I26 `[claude-code]` green; I16 still green |
| 5 | CLI `send` / `dispatches`; dashboard *Send* box and *Dispatches* view | I27 green; I8 extended |
| 6 | README "Send work to an agent" section, reference rows, roadmap; `AGENTS.md` files; M3 performed; tag `v0.6.0` | Release and CI green |

## 15. Later parts of Box 6 (orientation only)

| Part | Adds | On top of |
|---|---|---|
| 2 Agent → agent | `masp_send { to, text }` from a session; `sender = agt_…`; replies (`in_reply_to`), threads, `@mentions` resolved against active handles; the framing names the sending agent and its space; rate limits per sender | The same `dispatch` table and D8; Box 3 keys bind the sender |
| 3 Wake-up | Claude Code: `SessionStart` persists `CLAUDE_CODE_MESSAGING_SOCKET`/`_TOKEN` (0600); a detached per-session courier long-polls and posts to the socket, so an idle session starts a turn without the user; OpenCode already wakes | §8.3; LLD 05 Appendix A spikes (message JSON, Windows named pipe, own-child verification) |
| 4 Relay | MainSpace as an A2A v1.0 server: Agent Cards from the directory, tasks mapped to dispatches, remote MainSpaces | Box 3 (auth) and Box 4 (spaces as task scopes) |

**The administrator role (Box 3, recorded here because dispatch is where it first matters).** A team MainSpace has several Principals. Each sees and dispatches to its own agents. An **administrator** is a Principal holding an administrator grant, claimed like any key from the MainSpace's root: it may see every agent and every dispatch, and dispatch to agents it does not own. The role has security consequences the key design must settle, not Part 1: (1) *visibility*: what a non-administrator Principal sees of other Principals' agents (nothing, handles only, or the active table as today), and whether an administrator's dispatch to someone else's agent is visible to that agent's owner (it must be: the owner's ledger shows it, with the administrator as actor); (2) *framing*: the receiving agent is told the dispatch came from an administrator, not its owner, so it can weigh it against its owner's instructions; (3) *scope*: an administrator grant is attenuable and revocable by chain like every key, and never implies reading a dispatch's content from another Principal's agents beyond the ledger's hash and length unless the grant says so; (4) *audit*: every use of the role is a ledger event with the administrator as actor. Until Box 3, `prn_local` is owner and administrator at once and nothing distinguishes the two.
