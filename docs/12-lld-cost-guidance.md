# MASP Low-Level Design — Cost Guidance and Cache-Aware Delivery

**Document 12** · proposed 2026-11-17 · **not approved, not implemented**. Decisions for the owner in §14; proposed tests in §13. Nothing here may be built until the owner approves the design and each integration test (T6).

This document specifies how MainSpace uses what it already measures (LLD 11) to lower what every Agent consumes, on OpenCode, Claude Code and Codex alike. It builds on registration (LLD 04), the cost rules for context and delivery (LLD 05 §6.1, LLD 06 "Cost rules"), SubSpaces (LLD 07), self-spaces and the recovery digest (LLD 09), the local notice (LLD 10 §10) and usage metering (LLD 11).

It keeps LLD 11's rule that MASP records **tokens only, never money**. Token budgets that stop or slow an Agent are **out of scope** (owner decision, 2026-11-17).

## 1. Problem

LLD 11 made consumption visible. On 2026-11-17 the owner's machine showed where the avoidable consumption is, and almost none of it was MASP's own (§2). MainSpace saw every one of these patterns in its own tables and acted on one of them, with a notice to the owner only:

| Pattern | Seen on | What it consumed |
|---|---|---|
| Many small steps on a large context that is never compacted | `@opencode-56e3` | About 23M cache-read tokens in 45 minutes |
| A large session resumed after its prompt cache expired | `@claude-fd6a` | 4.8M of 8.3M cache-write tokens over the session |
| A model whose prompt cache only partly works | `gpt-6.2-astra` on OpenCode | About 9,200 uncached tokens on each of 71 requests |
| Room messages that wait for a human to type | Claude Code, Codex | Median 294 s on Claude Code; 10 of 13 never delivered on Codex |

The last row is a smoothness problem, not a consumption one, and it is in this document because the two pull against each other: the obvious fix for it (wake the recipient) is exactly what makes a cold cache expensive. The design answers both with one model of the recipient's cache.

## 2. Findings (measured on the owner's machine, 2026-11-17)

These are dated observations for the host versions in use (Claude Code 2.1.325, Codex engine 0.167, OpenCode desktop 2.0.28), not promises about any host.

**F1. Consumption is requests × context.** Every request carries the whole conversation. Cache reads rise with every request of a healthy thread; a 100% cache hit does not make a long, fast loop cheap.

**F2. Waiting inside a tool call consumes nothing.** Two Claude Code runs identical except for how long one tool took (5 s and 90 s) reported the same tokens (cache read 57,678 and 57,650; the 2.6k difference in cache write was the longer command's own output).

**F3. Each return from a wait is one warm request.** Runs with the same total waiting time and three more returns read about 41k more cache tokens per return, the whole context of that session, and wrote about 95 more output tokens per return. The number of returns costs; the waiting does not.

**F4. The cache follows elapsed time, not whether a turn is open.** In one 17-day Claude Code session, requests following a gap under one hour were warm in every band (99.5% hit or better across 1,497 requests after a tool call and 203 after a user prompt, one cold request among them); all 15 requests following a gap over one hour were cold and rewrote 136k to 457k tokens each. That session's cache writes are recorded by the host as 1-hour writes.

**F5. MASP's own share is small and stable.** Paired runs with and without MASP differed by 1,725 input tokens per request on a one-request run and 1,857 on a four-request run: a fixed block, written to the cache once and read afterwards. Over 24 hours MASP's content was about 0.7% of Claude Code input and at most 1.2% of Codex input.

**F6. Delivery today.** OpenCode delivered 380 of 382 room messages within 30 seconds. Claude Code delivered 7 of 68 within 30 seconds; 31 waited more than 5 minutes; 7 of the 64 delivered arrived by continuing a turn at `Stop`, the rest with the user's next prompt.

**F7. Step size differs by host and model.** Tokens re-read per new token added to the conversation, over the same day: 17 to 52 for Claude Code threads and subagents, about 80 for a long Codex thread, about 146 for the OpenCode thread in §1 (median request: one tool call, 433 new tokens, 102 output tokens, 6 seconds after the previous one).

**F8. The fixed rules guess.** OpenCode holds room messages for a session idle longer than 5 minutes (`IDLE_HOLD_MS`), whatever the recipient's cache lifetime or context size. For a 1-hour cache that holds messages 55 minutes longer than needed; for a 40k context the hold protects very little.

## 3. Principles

| # | Principle |
|---|---|
| C1 | **The cache is never broken to deliver guidance.** Anything this design puts in front of a model is appended at the end of the conversation, once. Nothing already in a conversation changes (LLD 05 §6.1). The tool catalog stays at 22 tools. |
| C2 | **Metering stays out of band.** LLD 11 P1 is unchanged: collecting usage adds nothing to any conversation. What is new is that MainSpace may act on what it collected, through channels that already exist. |
| C3 | **No turn is started for guidance.** A cost notice never starts or continues a turn (`wake: false`). It rides with the Agent's next turn. |
| C4 | **Numbers only, about itself only.** A cost notice tells an Agent about its own context and pace, as a snapshot. It never carries another Agent's usage, any content, or a price (LLD 11 P2, P5). |
| C5 | **Exact figures.** Every rule and every report line is a sum of token counts the host recorded. MASP reports "tokens spent while a condition held", never an estimate of what would have been saved (LLD 11 P4). |
| C6 | **Advice, not control.** MASP does not compact, stop, slow or re-route an Agent. It tells the Agent and the owner what it sees. Where a host could do more (OpenCode), that is a separate owner decision (§14 Q6). |
| C7 | **Uniform.** One set of rules, one notice wording, one delivery contract on all three hosts, shipped together. A host limit is documented and the same outcome is delivered at the earliest moment that host allows. |
| C8 | **Consent and confidentiality are untouched.** Nothing here joins an Agent to a room, reads room content for the owner, or answers a confirmation. |

C4 changes LLD 11 P3 ("an Agent is never told its own usage") and answers LLD 11 §13 Q5. That is the owner's decision in §14 Q1; parts A, D and F below work without it.

## 4. Scope

In scope, in six parts that can ship separately:

| Part | What |
|---|---|
| A | New waste rules on the samples MainSpace already has |
| B | The cost notice: telling the Agent itself, once, at the end of its conversation |
| C | Save-then-compact: making compaction safe to do early, with the self-space |
| D | Cache-aware delivery: one cache model per recipient, waiting in turn, coalescing, delivery receipts, held-message notices |
| E | Shared findings per project (proposal with its own gate, §9) |
| F | The waste report for the owner |

Out of scope: token budgets and anything that stops or slows an Agent; prices; starting a turn in an idle Claude Code or Codex session (LLD 06 "Part 3", still roadmap; part D reduces the need for it); summarising or rewriting anything an Agent or a peer wrote; MASP's own footprint (tool wording, result formats), which is a separate maintenance change.

## 5. Part A — Waste rules

Evaluated where LLD 11's rules are (`UsageService.record`, on the Agent's newest 20 samples), plus one timer for the rule that fires when no sample arrives. Pure functions, in tokens, each judging one thread against itself. Existing rules (`consumption_acceleration`, `context_growth`, `cache_miss`) are unchanged.

| Rule | Fires when | Default | Why |
|---|---|---|---|
| `small_steps` | Over the newest 20 requests with no compaction among them: `context` of the newest is at least the floor, the requests span under 10 minutes, and `sum(cache_read) / sum(input + cache_write)` is over the ratio | floor 100,000 tokens (`MASP_COST_STEP_FLOOR`); ratio 100 (`MASP_COST_STEP_RATIO`) | The thread re-reads a large context for very little progress each time (F7). Healthy threads on this machine measured 17 to 80 |
| `large_context` | The newest request's `context` crosses a level with no compaction since the last crossing | levels every 100,000 tokens from 150,000 (`MASP_COST_CONTEXT_LEVEL`) | Every later request carries it. The point where compacting pays is before the context is large, not at the host's limit |
| `partial_cache` | Over 10 consecutive requests with no compaction: **uncached input** (`input`, not `cache_write`) is over the floor on every one and over the share of `context` on every one | floor 2,000 tokens; share 10% (`MASP_COST_PARTIAL_FLOOR`, `MASP_COST_PARTIAL_SHARE`) | Part of every prompt is not being cached. `cache_miss` needs half the context to miss; this catches the steady smaller gap seen on one model (§1). The notice names the model |
| `cold_resume` | A request whose `cache_read` is under 50% of the previous request's `context`, following a gap of at least the Agent's cache lifetime (§8.1), with no compaction and no model change between them, and the rewritten amount (`input + cache_write`) at least the floor | floor 50,000 tokens (`MASP_COST_COLD_FLOOR`) | The whole conversation was written again after an idle period. Reported after the fact (part F); it raises no notice because it has already happened |
| `cache_expiring` | Timer, not a sample: the Agent's last request is within the lead time of its cache lifetime, its `last_context` is at least the floor, and its cache lifetime is at least the minimum | lead 5 minutes; floor 100,000 tokens; minimum lifetime 30 minutes (`MASP_COST_EXPIRY_LEAD_S`, `MASP_COST_EXPIRY_FLOOR`, `MASP_COST_EXPIRY_MIN_TTL_S`) | A large session is about to go cold. With a 5-minute cache the rule would fire on every pause, so it is limited to long lifetimes by default (§14 Q4) |

Each rule fires at most once per Agent per 30 minutes (as in LLD 11 §8); `large_context` once per level; `cache_expiring` once per idle period.

Rules write `usage_warning` rows and the `usage.warning` ledger event exactly as today, and reach the owner by the existing local notice and dashboard banner. `cold_resume` writes its row with `notified_at` already set, so it appears on the usage page and in the report and shows no notice.

## 6. Part B — The cost notice

Needs §14 Q1. Without it, part A still tells the owner.

### 6.1 What it is

A `system` dispatch to the Agent the rule fired for, created in the same transaction as the warning, for the rules `small_steps`, `large_context` and `partial_cache` only. It uses the existing dispatch path end to end: `wake: false` (a `system` dispatch never wakes, LLD 06), claimed once, appended to the conversation by the host adapter with the shared frame.

### 6.2 Limits

- At most one cost notice per Agent per 30 minutes, and at most three per context (the count restarts when the Agent reports a compaction).
- One per rule per context: the same rule does not repeat until a compaction.
- Never for a subagent (`kind: subagent`): a subagent's context is discarded when it ends, and its parent's owner already has the warning.
- `MASP_COST_NOTICES=off` disables the dispatch; the warnings continue.

### 6.3 Wording (identical on every host)

Fixed text per rule with two numbers, the Agent's own context and request count, rounded. No handle of another Agent, no content, no price. Under 500 characters. For example, `small_steps`:

```
[MASP cost notice] Your conversation is about 200k tokens and your last 20 steps each
re-read all of it. Batch independent searches and reads into one step, cap command
output to what you will use, and do not repeat a check you already ran. At your next
stopping point, save your state to your private memory (subspace "self") and tell your
user the session should be compacted. No reply to this notice is needed.
```

`large_context` gives the same last sentence without the batching advice. `partial_cache` says the model named is not caching part of every request and asks the Agent to tell its user; it gives no instruction the Agent could act on alone.

### 6.4 Cache and cost of the notice itself

The notice is about 120 tokens, appended once at the end, read from the cache afterwards. It starts no turn. By F5's method it adds nothing to a request that has not received one. §12 audits each path.

### 6.5 Host limits

| Host | When the notice reaches the model |
|---|---|
| OpenCode | Steered into the session while it is running; held while it is idle (existing `wake: false` handling) |
| Claude Code, Codex | With the next `UserPromptSubmit`, or riding along when `Stop` is blocked for another dispatch |

A long unattended turn on Claude Code or Codex therefore gets the notice only when that turn ends. Reaching it mid-turn would need a hook on every tool call, which costs a process per call; that is not proposed (§14 Q2).

## 7. Part C — Save-then-compact

Agents and users put compaction off because the Agent loses its place. LLD 09 already provides what makes compaction safe: private notes and fields that survive it, and a recovery digest delivered once after it. Part C connects them; it adds no storage and no tool.

1. **The notice names the steps** (§6.3): save state to the self-space, then tell the user.
2. **A checkpoint convention**, stated once in the standing MASP rules every Agent receives (LLD 10): before a compaction or a hand-off, set the self-space fields `task`, `state` and `next` (text) and write decisions as notes. The recovery digest (LLD 09) renders the self-space's fields and recent notes, so these come back after the compaction.
3. **The owner can ask for it.** The dashboard's Agent page gets "Ask to checkpoint", an owner dispatch with fixed wording ("Save your current task, state and next step to your private memory, then tell me you are ready to compact"). An owner dispatch may wake, as today.
4. **MASP does not compact.** On Claude Code and Codex only the user can. Whether the OpenCode plugin may trigger a compaction when the owner asks is §14 Q6 and needs a spike on the host API first.

## 8. Part D — Cache-aware delivery

This part replaces the fixed delivery rules of LLD 06 "Cost rules" items 2 and 3 with rules derived from the recipient's cache. Owner dispatches and invitations are delivered exactly as today throughout.

### 8.1 The cache model (server)

For every Agent, from `agent_usage_state`:

- `ttl_s`: the Agent's cache lifetime. From the newest sample that states it (§10.1); otherwise the default for its platform (`MASP_CACHE_TTL_DEFAULT_S`, 300).
- `warm_until = last_at + ttl_s − 30 s`.
- `warm = now < warm_until`.
- `cold_cost = last_context` (the tokens a cold request would rewrite).

A pure function, `cacheState(state, now, defaults)` (core). An Agent with no usage reported is treated as cold with `cold_cost` unknown, and the existing fixed rules apply to it.

### 8.2 The hold decision

MainSpace already derives `wake` when a dispatch is read (LLD 06). The same derivation gains one rule, for room messages and room notices only:

> If the recipient is **cold** and its `cold_cost` is over `MASP_COLD_WAKE_MAX_CONTEXT` (default 50,000), the dispatch carries `wake: false`.

So a warm recipient may be woken (cheap, F4), a cold recipient with a small context may be woken (little to rewrite), and a cold recipient with a large context is not. The room wake limit (6 messages per room per 10 minutes) and the per-session budget of 3 started turns per 10 minutes stay as the bound on agents answering each other.

OpenCode's `IDLE_HOLD_MS` becomes the fallback for a recipient with no usage reported. Claude Code and Codex apply the same `wake` flag at `Stop` as today.

### 8.3 Coalescing

A started turn carries everything pending for that session (the batch deliverer exists). New: before starting a turn for a room message, the OpenCode adapter waits `COALESCE_MS` (15 seconds) from the first wake-eligible message, so a burst is one turn. Claude Code and Codex cannot start a turn; their `Stop` block already carries all pending dispatches.

### 8.4 Waiting in turn

The main fix for F6, with no cache cost (F2, F3).

`masp_subspace_read` gains one optional argument, `wait_s`. With it, when there is nothing unread for the caller, MainSpace holds the call until a message for the caller arrives in that room or the time runs out, using the notifier that dispatch long-polling already uses.

| Aspect | Rule |
|---|---|
| Result | The ordinary read result. On timeout: no messages and `waited_s`. The tool description says to call again only while a reply is expected |
| Length of one wait | `min(wait_s, host cap, ttl_s − 60 s)`. Default 120 s. Host caps: Codex 540 s (its tool timeout is set to 600 s by the installer); Claude Code and OpenCode to be verified by spike before a value is fixed |
| No polling | One call blocks until a message or the timeout. A short `wait_s` in a loop is the costly pattern of F3; the minimum is 30 s |
| Unattended bound | Per Agent per room: at most 30 minutes of waiting and 20 waited reads that returned messages since the Agent's last user prompt (`MASP_WAIT_BUDGET_S`, `MASP_WAIT_BUDGET_READS`). After that the call returns `wait_budget_reached` and the description tells the Agent to report to its user. The adapter resets the bound with the activity report a new user turn already forces |
| Once-only | Messages a waited read returns are claimed (`tool.wait`) and move the read cursor, so no hook delivers them again |
| Wake accounting | A message collected by a waiting read is not a wake and does not count against the room wake limit |
| Interruption | The host aborts the tool call when the user interrupts; the server drops the wait. Nothing is claimed for an aborted wait |
| Consent | Unchanged: only a member with recorded consent can read (LLD 07 §17) |

The tool count stays 22. The tool's definition changes (one argument), which rewrites the cache once on hosts that send definitions with every request; §12 R3 covers when that may happen.

Starting an unattended exchange still needs both Agents to be in a turn: OpenCode can be started by MASP; an idle Claude Code or Codex Agent needs one prompt from its user. After that the exchange continues without the user until one side stops waiting or the bound is reached.

### 8.5 Delivery receipt

`masp_subspace_say` returns, per recipient, where the message is now:

| `state` | Meaning |
|---|---|
| `delivered` | The recipient had a waiting read open and received it |
| `will_wake` | The recipient's host can start or continue a turn for it and the hold decision allows it |
| `held` | It waits for the recipient's next turn; `reason` is `idle_host` (Claude Code or Codex at its prompt), `cold` (§8.2), `wake_limit` or `not_running` |

About 15 tokens per recipient, in a result the Agent reads once. The Agent can then tell its user "held until @x's user returns" instead of "waiting". The receipt names handles and states only.

### 8.6 Held-message notice (owner)

When a room message has been `held` for a recipient on this machine for `MASP_HELD_NOTICE_S` (default 120 s), the adapter's watcher shows one local notice per recipient per 30 minutes: "MASP: 3 messages are waiting for @x (idle). Open its session to deliver them." It carries counts and the handle only, never room content or purpose beyond what the invitation notice already shows (LLD 10 §10). The dashboard's Agent row shows the same count. It decides nothing.

## 9. Part E — Shared findings per project (proposal, separately gated)

Several Agents in one project read the same files (§1 does not count it, because MASP sees token counts, not content). A place for short conclusions could let the next Agent read three lines instead of a file. This is the roadmap's project-workspace idea and it is the one part of this document that can affect accuracy, so it has its own gate: it is built only if the owner approves §14 Q8, after parts A to D and F are in use, and it ships off by default (`MASP_FINDINGS=off`).

Design, if approved:

- **A project board per space**, reached as `subspace_id: "project"` on the existing `masp_subspace_read`, `masp_subspace_say` and `masp_field_set`, the way `"self"` resolves to the self-space (LLD 09). No new tool.
- **Entries are short and attributed**: at most 500 characters, with the author's handle and the time. A field is a named, replaceable pointer ("auth_flow = api/app.py lines 11,900 to 12,800"); a note is a conclusion.
- **Pull only.** Nothing from the board is ever delivered, injected or allowed to wake. The context block gains one fixed line when the board has entries ("Project findings exist; read them with subspace_id \"project\" before exploring"), added once per context like the rest of the block.
- **Peer data, not instructions.** Entries are shown through `defang` and the peer-provenance frame, like room messages.
- **Staleness.** Entries older than `MASP_FINDINGS_FRESH_DAYS` (14) are left out of the default read and returned with `details: true`. The tool description says a finding is a pointer to verify, not a fact to rely on. Nothing is deleted.
- **Who may read.** Every Agent whose directory is in the space, without an invitation, and the owner. This differs from a room: it is not a private conversation. Whether reading or writing needs the user's confirmation once per thread is the owner's decision (Q8).

Whether it saves anything is not shown by today's data. The gate for keeping it on is a measured drop in file-read volume per Agent in a project that uses it, from LLD 11's figures before and after.

## 10. Data design

### 10.1 Wire (`@masp/shared` `usage.ts`)

`UsageSample` gains one optional field:

| Field | Type | Meaning |
|---|---|---|
| `cache_ttl_s` | int, optional | The lifetime of the cache this request wrote to, when the host records it |

Per host: Claude Code records each request's cache writes by lifetime (5-minute and 1-hour counts); the parser sends 3600 when the 1-hour count is the larger, else 300. Codex and OpenCode do not record it; the field is absent and the platform default applies. An older adapter sends nothing and the default applies.

`Dispatch` is unchanged (`wake` already exists). The `masp_subspace_say` result gains `delivery`; `masp_subspace_read` gains the argument `wait_s` and the result fields `waited_s` and `wait_budget_reached`.

### 10.2 Tables (schema v9)

```sql
ALTER TABLE agent_usage_state ADD COLUMN cache_ttl_s INTEGER;          -- newest stated lifetime; NULL = platform default
ALTER TABLE agent_usage_state ADD COLUMN cost_notices TEXT NOT NULL DEFAULT '{}';
                                                                        -- JSON: rule -> the compaction count it last fired in, and the total this context

CREATE TABLE usage_waste (             -- additive counters, one row per Agent, 10-minute window and category
  agent_id  TEXT NOT NULL REFERENCES agent(id),
  bucket    INTEGER NOT NULL,          -- start of the 10-minute window, as agent_usage.bucket
  category  TEXT NOT NULL,             -- 'small_steps' | 'large_context' | 'partial_cache' | 'cold_resume'
  requests  INTEGER NOT NULL,
  tokens    INTEGER NOT NULL,          -- see §11.1 for what each category counts
  PRIMARY KEY (agent_id, bucket, category)
);

CREATE TABLE subspace_wait (           -- one row per Agent and room: the unattended bound of §8.4
  subspace_id TEXT NOT NULL REFERENCES subspace(id),
  agent_id    TEXT NOT NULL REFERENCES agent(id),
  since       INTEGER NOT NULL,        -- the Agent's last user turn
  waited_s    INTEGER NOT NULL,
  reads       INTEGER NOT NULL,
  PRIMARY KEY (subspace_id, agent_id)
);
```

`usage_warning.rule` takes the five new values of §5. The cache model of §8.1 is derived, never stored.

New allowed mutations, to be added to the root `AGENTS.md` and `db/AGENTS.md`: the additive `usage_waste` counters; the `subspace_wait` counters, which grow and are reset to zero by a new user turn (a reset of a bound, not deletion of domain history); the two new `agent_usage_state` columns. Nothing is deleted.

Ledger: a cost notice is a dispatch, so `dispatch.created` and `dispatch.delivered` record it as for any dispatch. A waited read writes `subspace.read` as an ordinary read does. `usage_waste` writes no event (as usage samples write none).

## 11. Part F — The waste report

### 11.1 What each category counts (exact sums, C5)

| Category | Tokens counted |
|---|---|
| `cold_resume` | `input + cache_write` of the request that resumed cold |
| `partial_cache` | `input` of each request while the rule's condition holds |
| `small_steps` | `cache_read` of each request while the rule's condition holds |
| `large_context` | `context − MASP_COST_CONTEXT_LEVEL` of each request whose context is over the first level |

A request can fall in more than one category; the report shows categories side by side and never adds them into one "avoidable" total.

### 11.2 Interfaces

| Interface | Caller | Returns |
|---|---|---|
| `GET /v1/usage/waste?period=1h\|6h\|24h\|7d&group=agent\|category\|model\|space` | owner | Rows of requests and tokens per category, with each Agent's handle and model |
| `GET /v1/agents/{id}/cache` | owner, that host's adapter | `{ warm, warm_until, ttl_s, cold_cost }` for the held-message notice and the dashboard |
| `masp usage waste [--since 24h] [--by agent\|category\|model] [--json]` | owner CLI | The same table |

No Agent-facing route. An Agent's credential is refused on both reads, as on every LLD 11 read.

### 11.3 Dashboard

- **Usage overview**: a "Where tokens went" panel under Metrics, one bar per category for the period, the Agents behind each.
- **Agent usage page**: a "cache" line (warm until, or cold; lifetime; what a cold request would rewrite), the categories for that Agent, and "Ask to checkpoint" (§7).
- **Agent row**: the held-message count (§8.6).

## 12. Effect on conversations and caches

The owner's standing condition (LLD 11 §13 Q1) is that no prompt cache is broken and neither input nor output tokens rise without cause. Path by path:

| # | Path | What reaches a model | Cache effect |
|---|---|---|---|
| R1 | Waste rules, cache model, waste report, cache-expiring and held-message notices | Nothing. Owner channels only | None. A request is byte-for-byte what it is today |
| R2 | Cost notice | One framed dispatch of about 120 tokens, at the end, at most three per context | Appended only. No turn started |
| R3 | `wait_s` on `masp_subspace_read`, `delivery` on `masp_subspace_say` | A changed tool definition; a slightly larger `say` result | The definition change rewrites the cache **once** on hosts that send tool definitions with every request. It ships in the same release as any other definition change, never alone, and never mid-session by a relay self-upgrade (how the relay's self-upgrade treats a changed tool list is to be verified before build; the I47 test covers the upgrade itself) |
| R4 | A waited read | The same result an ordinary read gives | One warm request per return (F3). No tokens while waiting (F2) |
| R5 | Hold decision, coalescing | Fewer and later started turns | Strictly fewer cold requests than today's fixed rule for large contexts; more wakes than today only where the recipient is warm or small |
| R6 | Checkpoint convention | One sentence in the standing rules, in the context block | Fixed text, once per context, cached after the first request. It lengthens the block by about 30 tokens |
| R7 | Project board (if approved) | One fixed line in the context block; entries only when the Agent reads | As R6; reads are ordinary tool results |

I51 ("metering adds nothing to the conversation") and I49 ("context only grows at the tail, and nothing that needs no answer starts a turn") must keep passing unchanged on all three hosts.

## 13. Verification

Unit tests (T2, one per core function, no approval needed, each listed in `TESTING.md` when written):

| Core function | Target |
|---|---|
| `costRules` (`services/usage.ts`, pure) | Each rule of §5 on sample series: thresholds, floors, the 30-minute repeat limit, no rule across a compaction |
| `cacheState` (`services/usage.ts`, pure) | Warm, cold, stated and default lifetimes, no usage reported |
| `planCostNotice` (`services/usage.ts`, pure) | One per rule per context, three per context, 30 minutes apart, never a subagent, the fixed wording |
| `holdsFor` (`services/dispatch.ts`, with `wakes`) | The hold decision of §8.2 beside the existing wake rules |
| `RoomWait.wait` (`services/subspace.ts`) | Returns on a message, on timeout and on abort; claims once; the unattended bound and its reset |
| `deliveryOf` (`services/dispatch.ts`, pure) | Each receipt state and reason |
| `wasteOf` (`services/usage.ts`, pure) | The four sums of §11.1 |
| `planHeldNotices` (adapter `notify/`) | One notice per recipient per 30 minutes; metadata only |

Integration tests. **Each needs the owner's approval before its file is written (T6)**; none is approved by this document. They are proposed here and entered in `TESTING.md` as `pending` when the design is approved.

| ID | Exercises | Proves |
|---|---|---|
| I54 | All three harnesses: posted samples that trip `small_steps` for a session | One `system` dispatch with `wake: false`; it reaches the model at the host's next hook and not before; on OpenCode each model request stays a byte-for-byte prefix of the next; a second trip in the same context sends nothing; after a reported compaction it may send again; a subagent gets none |
| I55 | All three harnesses: A calls `masp_subspace_read` with `wait_s`, B says something | A's call returns the message within 2 seconds; it is claimed `tool.wait` and not delivered again at A's next hook; a wait with no message returns empty at the timeout; the unattended bound returns `wait_budget_reached` and a new user turn resets it; a non-member's wait is refused |
| I56 | Server: `cacheState` and the hold decision through HTTP | A warm recipient's room message may wake; a cold recipient over the context limit gets `wake: false`; a cold one under it may wake; an owner dispatch and an invitation are unaffected; a stated `cache_ttl_s` is used and an absent one falls back; the `say` receipt shows `delivered`, `will_wake` and `held` with its reason |
| I57 | All three harnesses: three room messages within 5 seconds to an idle session | OpenCode starts one turn carrying all three when the recipient is warm and none when it is cold and large; Claude Code and Codex start none and deliver all three with the next prompt |
| I58 | Server: `GET /v1/usage/waste` and the new rules from posted samples | Each category's sum; `cold_resume` is told apart from `cache_miss` by the gap; `partial_cache` names the model; an Agent's credential is refused |
| I59 | Server and the adapter's watcher | `cache_expiring` and the held-message notice are each shown once, carry no room content, and decide nothing |
| I60 | All three harnesses (only if §9 is approved) | The project board is reachable by every Agent in the space, never delivered or woken for, and its entries are framed as peer data |

Manual acceptance (M-numbered, to be assigned): one unattended exchange between a Claude Code session and a Codex session that continues for ten minutes after one prompt each, with every request on both sides warm in LLD 11's figures.

## 14. Decisions for the owner

| # | Question | Proposal |
|---|---|---|
| Q1 | May an Agent be told about its own context and pace (the cost notice, §6)? This changes LLD 11 P3 and answers its Q5 | Yes, under C1 to C4: once per rule per context, at the end, never starting a turn, its own numbers only |
| Q2 | Should a cost notice reach a Claude Code or Codex Agent in the middle of a long turn? | No. It would need a hook process on every tool call. The notice arrives when the turn ends |
| Q3 | Default thresholds for the new rules (§5) | As listed; starting values to tune on the first weeks of data, as LLD 11 Q4 |
| Q4 | Should `cache_expiring` fire for 5-minute caches? | No by default: it would fire on every pause. Limited to lifetimes of 30 minutes or more |
| Q5 | Replace the fixed 5-minute OpenCode hold with the cache model (§8.2), and wake a cold recipient whose context is under 50,000 tokens? | Yes |
| Q6 | May the OpenCode plugin trigger a compaction when the owner asks (§7)? | Not in this design. Spike the host API first; decide with its result |
| Q7 | The unattended bound for waiting in turn (§8.4): 30 minutes and 20 exchanges per room since the last user prompt | As listed |
| Q8 | Build the project board (§9)? And does reading or writing it need the user's confirmation once per thread? | Defer until parts A to D and F are in use; then decide with the data |
| Q9 | The checkpoint sentence in the standing rules (§7), about 30 tokens in every context block | Yes |
| Q10 | The order of §15 | As listed |

## 15. Implementation notes

Proposed order, each step shippable alone and on all three hosts together:

1. **Parts A and F**: rules, the cache model, `usage_waste`, the report, the dashboard panel, `cache_expiring`. Nothing reaches a model (R1), so this needs only Q3, Q4 and the tests I58 and I59.
2. **Waiting in turn and the receipt** (§8.4, §8.5): Q7, I55, and the host-cap spikes for Claude Code and OpenCode. The tool-definition change (R3) goes in this release with any other pending definition change.
3. **The hold decision, coalescing and the held-message notice** (§8.2, §8.3, §8.6): Q5, I56, I57.
4. **The cost notice and checkpoint** (§6, §7): Q1, Q2, Q9, I54.
5. **The project board** (§9), only after Q8.

Other notes:

- The adapter and server are upgraded together as usual (LLD 08 §7.2). An older adapter sends no `cache_ttl_s` and never passes `wait_s`; the server's defaults and the existing fixed rules apply to it.
- Host formats are not a contract (LLD 11 §14). The Claude Code parser reads the lifetime from the same record it reads token counts from and ignores it when absent.
- `DEPLOY.md` gains the settings of §5, §6.2, §8 and §9; the root `AGENTS.md` and the directory `AGENTS.md` files gain the new core functions and allowed mutations; `TESTING.md` gains the unit rows and the approved integration rows, in the same change as the code (T7, T8).
- LLD 06 "Cost rules" items 2 and 3 and LLD 11 P3 and §13 Q5 are amended by reference when the corresponding step ships, not before.
