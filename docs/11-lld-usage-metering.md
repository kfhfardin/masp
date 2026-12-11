# MASP Low-Level Design — Token Consumption per Agent

**Document 11** · approved 2026-11-16 · **implemented in release 0.12.0** (schema v8). Decisions in §13; tests in §12 and TESTING.md

This document specifies how MainSpace records the model tokens every Agent (thread and subagent) consumes, how that is broken down per model and token class, the usage page every Agent gets in the dashboard, and how the owner is notified when one thread's consumption accelerates. It builds on registration (LLD 04), the activity report (LLD 04 §7), the cost rules for delivery (LLD 05 §6.1, LLD 06) and the local notice (LLD 10 §10).

MASP records **tokens only, never money** (owner decision, 2026-11-16). What a token costs depends on the provider, the plan and the date, none of which MASP can trace, so no price table, currency or cost figure appears anywhere in this design.

## 1. Problem

The cache break fixed on 2026-11-10 (TESTING.md, "Context growth" and "Unprompted turns and output") was found by the owner noticing a bill, not by MASP. MainSpace knows every session and every subagent on three hosts, and knows nothing about what they consume. The owner cannot answer:

- Which thread, and which of its subagents, consumed the most today, with which model, and as what: uncached input, cache writes, cache reads or output?
- Is a thread's prompt cache working, or is each request sending the conversation again as uncached input?
- Is one thread's consumption or context growing much faster than it was?

## 2. Findings from the hosts

Checked on the owner's machine on 2026-11-14 against real session files and the installed type definitions. Every host already writes exact per-request token counts locally. Nothing has to be estimated and the model never has to be asked.

| Host | Source | Shape (verified) | Key to count a request once |
|---|---|---|---|
| Claude Code 2.1.3xx | The transcript (`transcript_path` in every hook input; a subagent's own file under `<session>/subagents/agent-<id>.jsonl`, `agent_transcript_path` on `SubagentStop`) | `type: "assistant"` records carry `message.model` and `message.usage`: `input_tokens` (uncached only), `cache_creation_input_tokens`, `cache_read_input_tokens`, `output_tokens` (`output_tokens_details.thinking_tokens` is a subset), plus `timestamp` | `message.id`. One request is written as several records, one per content block: a 2,826-record session had 1,237 distinct ids, and all 920 repeated ids carried identical usage. Records with model `<synthetic>` are not requests and are skipped |
| Codex 0.16x | The thread's rollout file (`~/.codex/sessions/YYYY/MM/DD/rollout-…-<thread id>.jsonl`; a subagent thread has its own file and `parent_thread_id`) | `type: "token_usage_record"` per model response: `response_id`, `usage` with `input_tokens` (**includes** `cached_input_tokens`), `cache_write_input_tokens`, `output_tokens` (**includes** `reasoning_output_tokens`), and the running `thread_token_usage` | `response_id` |
| OpenCode (plugin 2.2.0) | The event stream the plugin already subscribes to | `session.step.ended` (durable, with `seq`): `assistantMessageID` and `tokens { input, output, reasoning, cache { read, write } }`. `session.compaction.ended` carries the same for the compaction request | `assistantMessageID` + `seq` |

Consequences:

- The three hosts disagree on whether "input" includes cached tokens and whether "output" includes reasoning. The adapters normalise to one shape (§5.1) so MainSpace never has to know the host.
- Confirmed during implementation (I50 against the real hosts, 2026-11-16): OpenCode 2.2.0 reports `tokens.input` without cache reads and `tokens.output` without reasoning, at least for an OpenAI-compatible provider; other providers are not yet checked. The Codex adapter finds a thread's rollout by its thread id in the day folders around the thread's start (`findRollout`), not through the hook input or the metadata call; the running `thread_token_usage` is not used, so a compaction cannot affect it. Not checked: whether a resumed or forked Claude Code session copies earlier assistant records into its new file; MainSpace skips any sample older than the Agent's session start (with one minute's margin) so a copy is never counted under two Agents. Claude Code's repeated records for one request carried identical figures in every case checked; the reader does not depend on it.

## 3. Principles

| # | Principle |
|---|---|
| P1 | **Out of band (the owner's standing condition for this feature).** Metering adds nothing to any conversation: no tool, no context line, no dispatch, no hook output, no change to the tool list. The catalog stays at 22 tools. A model request with metering on is byte-for-byte the request with metering off (audited path by path in §7 and proved by test, §12). |
| P2 | **Numbers only.** A usage report carries token counts, a model name, a timestamp and an opaque request key. Never prompt text, tool input, output text or file paths (LLD 09 §16). |
| P3 | **For the human.** Figures and warnings go to the owner (dashboard, CLI, local notice). An Agent is never told its own or another Agent's usage, so a warning cannot start a turn or invite a reply. |
| P4 | **Exact, from the host's own record.** No tokenizer and no estimate from text length. A request the host did not record is not counted. |
| P5 | **Tokens, not money.** No price, currency or cost is stored, computed or shown. A cost the host reports itself (OpenCode) is ignored. |
| P6 | **Uniform.** One wire shape, one store, one view and the same warnings for OpenCode, Claude Code and Codex, shipped together. |

> **Amended by LLD 15 (§6.1; built on the LLD 15 branch, not released):** P1's "the catalog stays at 22 tools" no longer holds: the catalog becomes 25 tools with `masp_tool_find`, `masp_tool_call` and `masp_tool_share`. Metering itself still adds nothing to any conversation.

## 4. Scope

In scope: collection on all three hosts for threads and subagents, persistent storage, breakdowns per model and token class, a live Metrics panel (the ten highest consumers and the ten fastest growing, in 10-minute steps) and a usage page for every Agent in the MainSpace dashboard, three warnings delivered as local notices the same way an invitation is, an owner API and a CLI command.

Out of scope: any cost or price; budgets that stop or slow an Agent; showing usage to Agents; importing sessions that never run again after the upgrade (§13 Q3); MASP's own share of a request (§14).

## 5. Data design

### 5.1 The usage sample (wire, `@masp/shared` `usage.ts`)

One sample is one model request. The host's request key (§2) is used only by the parser, to count a request once within a pass; it is not sent.

| Field | Type | Meaning |
|---|---|---|
| `at` | int, ms | When the host recorded the response |
| `model` | `{ provider, id }` | As the host names it |
| `input` | int | **Uncached input**: input tokens neither read from nor written to the cache |
| `cache_write` | int | Input tokens written to the cache |
| `cache_read` | int | Input tokens read from the cache |
| `output` | int | Output tokens, reasoning included |
| `reasoning` | int | The reasoning part of `output` (0 when unknown) |
| `kind` | `"turn"` \| `"compaction"` | A compaction request is marked so growth is not judged across it |

Derived, never sent:

- `context = input + cache_write + cache_read`: the size of the prompt that request carried.
- `uncached = input + cache_write`: the input the provider had to process as new. In a healthy thread this is small on every request after the first; when the cache breaks it jumps to the size of the whole conversation.
- `total = context + output`.

Normalisation per host: Claude Code maps directly. Codex: `input = input_tokens − cached_input_tokens − cache_write_input_tokens`, `reasoning = reasoning_output_tokens`. OpenCode: `output = tokens.output + tokens.reasoning` if the fixture shows they are reported apart.

### 5.2 Tables (schema v8)

```sql
CREATE TABLE agent_usage (            -- one row per Agent, model and 10-minute window: the persistent breakdown
  agent_id     TEXT NOT NULL REFERENCES agent(id),
  bucket       INTEGER NOT NULL,      -- unix ms of the request (`at`), floored to 10 minutes
  provider     TEXT NOT NULL,
  model        TEXT NOT NULL,
  requests     INTEGER NOT NULL,
  input        INTEGER NOT NULL,
  cache_write  INTEGER NOT NULL,
  cache_read   INTEGER NOT NULL,
  output       INTEGER NOT NULL,
  reasoning    INTEGER NOT NULL,
  PRIMARY KEY (agent_id, bucket, provider, model)
);
CREATE INDEX agent_usage_bucket_idx ON agent_usage(bucket);

CREATE TABLE agent_usage_state (      -- one row per Agent: the reading position and what the warnings need
  agent_id        TEXT PRIMARY KEY REFERENCES agent(id),
  cursor          INTEGER NOT NULL,   -- how far the host's record has been read: a byte offset (Claude Code, Codex) or an event seq (OpenCode); the idempotency guard (§6.3)
  last_at         INTEGER NOT NULL,
  last_context    INTEGER NOT NULL,   -- context of the newest request
  peak_context    INTEGER NOT NULL,
  recent          TEXT NOT NULL,      -- JSON: the newest 20 samples as [at, input, cache_write, cache_read, output, kind]
  warned          TEXT NOT NULL       -- JSON: rule -> the time it last fired
);

CREATE TABLE usage_warning (          -- append-only
  id          TEXT PRIMARY KEY,       -- uwn_ + UUIDv7
  agent_id    TEXT NOT NULL REFERENCES agent(id),
  rule        TEXT NOT NULL,          -- 'consumption_acceleration' | 'context_growth' | 'cache_miss'
  detail      TEXT NOT NULL,          -- JSON: the token numbers that tripped it
  created_at  INTEGER NOT NULL,
  notified_at INTEGER                 -- set once, when the local notice was shown
);
```

No per-request row is kept. A row exists only for a window in which the Agent made a request, so an Agent working around the clock costs at most 144 rows per model a day and an idle one costs none. Ten minutes is the resolution of the growth chart and of the acceleration rule (§8, §10); hourly and daily figures are sums over these rows. The rows are never removed, so an Agent's consumption is there for its whole life and after it.

New allowed mutations, to be added to the list in the root `AGENTS.md` and `db/AGENTS.md`: additive usage counters (`agent_usage`, `agent_usage_state`), which only ever grow, and the one-time `usage_warning.notified_at`. Nothing is deleted.

Ledger: one event per sample would be thousands of events a day for a number that is already its own record. As with activity reports, accepting samples writes no event. A warning writes `usage.warning` (actor `system`, subject the Agent, payload rule and numbers) in the same transaction as its row.

## 6. Collection

### 6.1 Adapter side

`@masp/adapter-core` gains `usage.ts`, the same on every host:

- `readAppended(path, cursor, maxBytes)`: reads the complete lines appended since byte `cursor`, at most `maxBytes` (2 MB) a pass. Read-only; it never writes to, locks or renames a host file. `usagePass` turns one read into samples and the next cursor.
- `reportFile(client, cursors, key, agentID, path, parse, { final })`: one pass and one `POST /v1/agents/{id}/usage` (2-second limit); when MainSpace answers with a different cursor it reads again from there, at most three times. No retry queue: a report that fails is simply read again from the same cursor at the next event. Never throws. `UsageCursors` keeps the local hint.

**The cursor lives in MainSpace** (`agent_usage_state.cursor`), not in the adapter's Agent record. The adapter keeps a copy as a hint in a file of its own per session (`<data>/<host>/usage/<session>.json`); MainSpace accepts a batch only when its `cursor` equals the stored one and answers a mismatch with the expected value (§6.3). This is deliberate (§7 A4): the Agent record holds the marks that keep the context block from being given twice, and metering must never write to it.

Per host, a pure parser (core function, one unit test each) turns records into samples:

| Host | Parser | When it runs |
|---|---|---|
| Claude Code | `usageFromTranscript` (`transcript.ts`): assistant records, last record per `message.id`, `<synthetic>` skipped | `Stop`: after the hook's answer has been written to stdout, limited to 3 seconds. `SubagentStop` (with `agent_transcript_path`, attributed to the subagent's Agent) and `SessionEnd`: these hooks are already installed as background (`async`) hooks, which cannot block or answer |
| Codex | `usageFromRollout`: `token_usage_record` rows by `response_id` | `Stop` and `SubagentStop`: after the hook's output has been written, limited to 3 seconds. Not on `SessionEnd`, whose hook has 3 seconds in all and already reads the thread's metadata; the last turn was counted at its `Stop` |
| OpenCode | `usageFromEvent`: `session.step.ended` and `session.compaction.ended`; the cursor is the event's durable `seq` | In the plugin's watcher: samples are collected in memory and sent when the session goes idle or every 30 seconds, never awaited by the event loop; child sessions are their own Agents already |

Metering never runs on `SessionStart`, `UserPromptSubmit`, `SubagentStart` or `PreToolUse`, the events whose hook output the model reads.

A pass that hits the byte limit continues on the next event, so a long history is caught up over a few turns. A half-written last line is left for the next pass (the cursor stops at the last complete line). Claude Code writes one request as several lines, so a pass that was cut by the byte limit, or that reads a file still being written (§6.3), ends before the first line of the last request it saw; that request is read whole by the next pass and is never counted twice. A file shorter than the cursor is first checked against MainSpace with an empty report at the hinted cursor: if MainSpace holds another cursor the local hint was wrong and reading goes on from there; if it holds this one the host replaced or truncated the file. Then nothing is read, the cursor stays, and the replacement is noted in the adapter's cursor file, which `masp-adapter doctor` reports (§14); once the file has grown past the cursor again, reading resumes and the note clears. Only a pass cut by the byte limit counts a lone request at its start rather than stall on it; a pass that stops at a half-written line holds the last request back, because that line could belong to it. Measured on the owner's machine on a 36.6 MB Claude Code transcript: one 2 MB pass, read and parsed, takes 20 to 26 ms; the longest single line is 156 KB, well under the pass size.

Subagents need no special path: every subagent is an Agent (REG-7) with its own transcript, rollout or session, and its samples are stored against its own id. The tree comes from `parent_agent_id`.

### 6.2 During a long turn

Hooks run when a turn ends. A turn can run for an hour and make hundreds of requests, and a runaway loop is exactly such a turn, so reading only at `Stop` would show nothing and warn about nothing until it is over. The adapter's watcher (`masp-adapter watch`, the background process that already checks invitations every five seconds) therefore also reads, once every 30 seconds:

- Claude Code transcripts and Codex rollout files changed in the last 10 minutes, found by modification time in the host's own session directories, and matched to an Agent by the session id in the file name. A file with no registered Agent is skipped.
- Each with the same `readAppended`, the same parser and the same report as the hook.

The watcher is a separate process from every host. It is not a hook, has no channel to any session and cannot print into one. Because the cursor is held by MainSpace (§6.3), the watcher and a `Stop` hook reading the same file at the same moment cannot both be counted: the second report carries a stale cursor and is refused. OpenCode needs no watcher pass: its plugin already sends every 30 seconds.

### 6.3 Server side

`POST /v1/agents/{id}/usage` (adapter credential, same authentication as activity): `{ cursor, next, samples[] }`.

`UsageService.record` (core), in one transaction:

1. A batch whose `cursor` is not the stored one is refused with `409 { error: "USAGE_CURSOR", expected }`; nothing is counted. So a repeated or overlapping batch can never count a request twice, whatever the adapter remembers.
2. Each sample is added to its 10-minute row and the cursor moves to `next`.
3. The state row is updated and the warning rules (§8) are evaluated, on requests of the last 30 minutes only. A sample is stored under the time the host recorded it, so history read late (a first pass after the upgrade, a session caught up after a pause) fills its own past windows in the charts and raises no warning about the past.

The response is `{ cursor }` only. It carries no usage figures back into the host. `record` does not touch `last_seen`, presence, titles, dispatches or any room: an Agent's entry in every roster and every `masp_agents` answer is the same with or without it.

## 7. No effect on the conversation

The requirement is that metering can not break a prompt cache, add input tokens, or cause more model output or more turns. Every way a MASP component can reach a model request was checked against the code and the hosts' documented behaviour (2026-11-16). The provider's cache is a prefix match over tools, then system prompt, then messages, so the audit goes through each of the three, then through turns.

| # | Path by which the model could be affected | Finding | What the design does |
|---|---|---|---|
| A1 | **Tool list** (leads every request) | Metering adds no tool, changes no tool description and sends no `tools/list_changed`. The relay and the OpenCode plugin's tool table are untouched | Nothing to do; I51 asserts the tool list is byte-identical |
| A2 | **System prompt / context block** | `renderContext` reads the roster, whose entries come from `AgentPublic`. No usage field is added to it, and `record` changes no Agent column (§6.3), so the block is the same bytes. The block is given once per context anyway (`nextContext`) | `AgentPublic` unchanged is an acceptance criterion |
| A3 | **Hook output the model reads** | Claude Code adds hook stdout to context only on `SessionStart` and `UserPromptSubmit` (documented), and reads a `Stop` hook's JSON decision. Codex reads the hook's JSON. The MASP hooks print one documented JSON object and nothing else; logs go to `hook.log` | Metering runs on none of the context events, prints nothing, and on `Stop` runs only after the answer is written. Its code path has no access to stdout |
| A4 | **The marks that prevent a second context block** (`meta.contextMark`; OpenCode `meta.contextAnchor`) | Found during this audit: on Claude Code all sessions share one `agents.json`, rewritten whole without a lock, so two hook processes writing at once can lose one update. If metering stored its position there, as first drafted, it would add a write on every `Stop` and raise the chance of losing a mark, which would give the block a second time (extra input) and, on OpenCode, could move the anchor (a cache break) | The cursor is held by MainSpace and hinted in a separate per-session file. Metering never calls `setAgent`. A unit test asserts the Agent record is byte-identical before and after a metering pass |
| A5 | **A failing hook** | Claude Code: exit code 2 on `Stop` or `SubagentStop` continues the model with stderr as input; a timed-out hook has its output discarded. Both MASP hooks end every path in exit 0, and Codex has a 12-second self-limit | Metering is wrapped so that no error changes the exit code or stderr, and is time-boxed (3 s) far inside the hook limits (Claude Code 20 s, Codex 15 s). Because the answer is written first, even a killed pass loses only usage, which is read again next time |
| A6 | **Dispatches and wakes** (what starts turns) | Dispatches are created only by owner sends and room activity. A warning creates none; it is a row, a ledger event and a desktop notice | `usage.warning` is not a dispatch kind. I52 asserts an Agent has no pending dispatch after a warning |
| A7 | **Presence and rosters of other Agents** | A change in an Agent's presence or title changes what other Agents would see on their next pull | `record` does not touch `last_seen` or any roster field |
| A8 | **The host's own files** | The transcript and rollout are opened read-only at a byte offset. Node opens files on Windows with full sharing, so the host's writes are never refused; the Claude Code adapter already reads the transcript head on every `Stop` today | Never opened for writing; no lock, rename or delete |
| A9 | **Time: could a slower hook cost tokens?** | The only effect of time is on the 5-minute cache lifetime between requests. A pass costs about 25 ms plus one loopback request, on an event where the model has already finished | Limited to 3 s in the worst case; no extra hook process is started and no hook event is added to the host configuration |
| A10 | **OpenCode message hooks** | The plugin changes a request only in its `appendText` transform. Metering is in the watcher's event handler and has no reference to messages | Samples are sent off the event loop; the transform code is not touched |
| A11 | **The Agent learning its usage some other way** | No tool result, room, field or notice text reaches an Agent. The desktop notice is shown to the human | P3 |

| A12 | **The dashboard, the Metrics panel and `masp usage`** | They are reads of MainSpace's own tables. They contact no host and no adapter, open no host file, write no Agent row, create no dispatch and do not report activity. The live update is the browser asking MainSpace again; nothing is asked of a session, and a chart refreshing a thousand times costs no token | The usage routes are `SELECT` only apart from `notified_at`. The metrics answer is cached for 5 seconds so open dashboards cannot slow the dispatch and roster reads the adapters make |
| A13 | **The watcher reading mid-turn** (§6.2) | It reads files the host is writing. It opens them read-only with full sharing (A8), holds no handle between passes, and is not started by, or connected to, any host | One pass per changed file per 30 seconds, 2 MB at most; no new process, since the watcher already runs |

What metering does add, all outside the model: one bounded file read and one loopback HTTP request per finished turn and per 30 seconds of a running one, one SQLite transaction per batch, read-only queries from the dashboard, and a desktop notice when a rule fires.

Residual risks, stated plainly:

- **The human reacts.** A notice may lead the owner to type into a thread, which is a turn the owner chose.
- **A host changes its rules.** If a future Claude Code or Codex began feeding `Stop` stdout or stderr to the model, A3 and A5 still hold because metering emits neither; I51 runs on every harness in CI and would catch a change in the request bytes.
- **Existing hazard, not caused by metering.** The shared `agents.json` race in A4 exists today between any two Claude Code hooks that write marks at the same moment (whether the Codex store has the same shape is to be checked with it). Metering avoids adding to it; fixing it (one file per session, as the pending queue already does) is recommended as its own small change.

## 8. Warnings

Evaluated in `UsageService.record` on the Agent's newest 20 samples and its last seven 10-minute rows (summed over models). Pure function `usageWarnings(recent, windows, limits, now)` (core). Each rule fires at most once per Agent per 30 minutes. Every rule is in tokens and judges one thread against its own recent behaviour.

| Rule | Fires when | Default | Why |
|---|---|---|---|
| `consumption_acceleration` | In the newest complete 10-minute window, the Agent's **uncached input** or its **output** is more than the factor times its own average over the windows before it (up to six, at least two with requests), and above a floor so a small thread does not trip it. Checked for each of the two measures; the notice names the one that tripped | factor 3 (`MASP_USAGE_ACCEL_FACTOR`); floors 200,000 uncached and 50,000 output tokens per window (`MASP_USAGE_ACCEL_FLOOR_UNCACHED`, `MASP_USAGE_ACCEL_FLOOR_OUTPUT`) | The thread is consuming much faster than it was a little earlier: a loop, a fan-out of large reads, or a cache that stopped working. Uncached input and output are the two classes a provider charges most for; cache reads are left out of this rule because they rise with every request of a healthy long thread |
| `context_growth` | Over the newest 10 requests with no compaction among them, `context` rose by more than the limit | 60,000 tokens (`MASP_USAGE_GROWTH_TOKENS`) | A thread whose prompt grows this fast is reading large files or tool output into context, or something is adding to it every turn. Every later request carries it again |
| `cache_miss` | A request's `cache_read` is under 50% of the previous request's `context`, the previous request was under 5 minutes earlier, the context did not shrink and neither request is a compaction. Two such requests in the window | on | The signature of a broken prompt cache: the conversation is being sent again as uncached input. This is the bug of 2026-11-10 |

How the owner is told (never the Agent, P3). A warning travels the path an invitation notice does (LLD 10 §10):

1. **Local notice**: the adapter's watcher (`masp-adapter watch`, which already checks invitations every five seconds) asks `GET /v1/usage/warnings?unnotified=1` in the same round, shows the same desktop notice (the window in front plus the entry in the notification list) and marks it with `POST /v1/usage/warnings/{id}/notified`, so each warning is shown once. Text, for example: "MASP: @claude-7f2a is consuming faster. 1.4M uncached input tokens in the last 10 minutes, 180k per 10 minutes before. Open its Usage page." The plan is a pure function (`planUsageNotices`, in the adapter's `notify/usage.ts` beside the worker that uses it). MainSpace remembers what was shown (`notified_at`), so no local state is kept; a warning older than 30 minutes when the worker first sees it is marked without a notice, so starting the worker never shows a pile of stale ones. `masp-adapter notify off` silences both kinds.
2. **Dashboard**: a banner on the Usage overview and a mark on the Agent's row and on its usage page, with the numbers, kept until the owner dismisses it.
3. **Ledger**: `usage.warning`.

`MASP_USAGE_WARNINGS=off` disables evaluation; collection continues.

## 9. Interfaces

| Interface | Caller | Returns |
|---|---|---|
| `POST /v1/agents/{id}/usage` | adapter | `{ cursor }` |
| `GET /v1/usage?from=&to=&group=agent\|model\|platform\|space\|bucket\|hour&root=<agent_id>` | owner | Rows of requests, uncached input, cache write, cache read, output (and reasoning), the cache-hit ratio (`cache_read / context`), and the total. With `root`, the Agent and all its descendants |
| `GET /v1/agents/{id}/usage?period=1h\|6h\|24h\|7d\|all` | owner | The Agent's totals, per-model rows, the 10-minute series, `last_context`, `peak_context`, its warnings, and its subagents rolled up as one line each. The data behind the Agent's usage page |
| `GET /v1/usage/metrics?period=1h\|6h\|24h&measure=total\|uncached\|output&rollup=1` | owner | The data of the Metrics panel (§10) in one answer: `top` (the ten Agents with the highest consumption in the period, each with its four classes) and `growth` (the ten Agents whose consumption rose most, each with its series of 10-minute windows), plus `as_of` |
| `GET /v1/usage/status?platform=` | owner, that host's adapter | `active_agents` (seen in the last day), `reporting_agents` (of them, with a request counted in that day), `last_usage_at`; for `masp-adapter doctor` |
| `GET /v1/usage/warnings` | owner, adapter (unnotified only, its own host's Agents) | Warnings, newest first |
| `POST /v1/usage/warnings/{id}/notified` | owner, adapter (its own host's Agents) | `{ notified }`, true only the first time |
| `masp usage [--since 24h] [--by agent\|model\|space] [--agent <handle>] [--json]` | owner CLI | The same table in the terminal |

No Agent-facing route and no MCP tool. A request with no credential or an Agent's credential is refused (403) on every read. `AgentPublic` is unchanged, so rosters and `masp_agents` carry nothing new.

## 10. Dashboard

Two views in the MainSpace dashboard. Both read the stored rows (§5.2), so the figures survive a restart, an upgrade and the end of the session, and an Agent that went offline months ago still has its page.

**Usage overview**, beside the Agent list. It opens with the **Metrics panel**, two charts over a table, all three from `GET /v1/usage/metrics`:

- **Top ten Agents** (horizontal bar chart): the ten Agents that consumed the most in the chosen period (last hour, 6 hours or 24 hours), one bar each, stacked into uncached input, cache write, cache read and output, labelled with the handle and title. A subagent is its own bar; a switch shows threads with their subagents rolled in instead.
- **Fastest growing** (line chart, one point every 10 minutes): the ten Agents whose consumption rose most over the period, one line each, with time on the horizontal axis in 10-minute steps. Growth is the tokens of the newest complete window minus the Agent's average per window over the rest of the period, so the chart ranks by how much an Agent sped up, not by how big it is. An Agent with a warning is drawn with a mark at the window that tripped it.
- **Metrics table** under the charts: the same Agents, with requests, the four classes, cache-hit ratio, current context, tokens in the last 10 minutes and the change against the 10 minutes before. A row opens the Agent's usage page.
- A measure switch applies to both charts: all tokens, uncached input (with cache writes), or output. Uncached is the default for the growth chart, because cache reads rise on their own in a healthy long thread.

> **Amended by LLD 16 (§7.11, §8; proposed, not built):** A Port (a side session MASP starts for each thread) is metered as an Agent of kind `port` under its thread, shown under its thread and reported apart. Its tokens, the thread wakes it causes and the general-space reads and posts are counted under their own conditions (`port`, `port_wake`, `board_auto`, `board_post`, `board_read`, `board_say`).

**Live updates.** The panel refreshes on the dashboard's existing auto-refresh (the page already polls every 2 seconds while "auto" is on); the metrics request is made every 10 seconds. The figures behind it move when a turn ends and every 30 seconds while one runs (§6.2), so a chart is at most about 40 seconds behind the host. The newest, still open 10-minute window is drawn as partial. The answer is computed from the 10-minute rows of the period with one indexed query, and the server caches it for 5 seconds so several open dashboards cost one query. The panel only reads what is already stored (§7 A12): nothing is pushed to any Agent, no host or session is asked for anything, and no figure is computed by counting tokens again.

Below the panel:

- A period switch (hour, day, 7 days, all time) and the totals: requests, uncached input, cache write, cache read and output.
- A table of threads, each row expandable to its subagents with a rolled-up total on the parent: requests, the four classes, cache-hit ratio, current context and a warning mark. A row opens the Agent's usage page.
- Breakdowns by model, platform and space.

**Usage page of one Agent** (`/ui/agents/{id}/usage`, linked from the Agent's row and from a warning notice):

- Header: handle, title, host, parent thread if it is a subagent, first and last request, and totals for its whole life.
- **Per model**: one row for every model the Agent has used, with requests, uncached input, cache write, cache read and output (reasoning shown as part of it). An Agent that switched models, or a thread whose subagents run a smaller model, shows each one apart.
- **Over time**: a stacked bar of the four classes per 10 minutes (per hour for periods longer than a day), which is where an acceleration is visible.
- **Context**: current and peak context size, and context and uncached input per request for the newest 20 requests. A healthy thread shows context rising slowly with uncached input near the bottom; a broken cache shows the two lines meeting.
- **Subagents**: one line per child with its own totals and a link to its page, and the thread's total with and without them.
- **Warnings**: this Agent's warnings, newest first, with the numbers that tripped each.

Both views show token counts, model names and Agent handles and titles only. Room content stays sealed and is not involved.

## 11. Security and privacy

- A sample holds no content (P2). The request key is the host's opaque id and is used only for de-duplication on the adapter; MainSpace stores a count, not the keys.
- Usage is Agent metadata: visible to the owner like presence and model, not to other Agents and not on the anonymous roster.
- The adapter reads only the transcript or rollout of the session the hook was invoked for, by the path the host supplied, and reads it locally. Nothing but the samples leaves the process.
- A forged report can only inflate the figures of an Agent the adapter credential already controls.

## 12. Verification

Unit tests (T2, one per core function), all passing: `recordUsage.test.ts` (`UsageService.record`: repeated or overlapping reports refused, 10-minute rollup per model, no change to any Agent column, late history fills past buckets without a warning, copied history skipped, warnings as rows and ledger events and never dispatches, notices marked once), `usageWarnings.test.ts`, `usageMetrics.test.ts`, `usageFromTranscript.test.ts` (with adapter-core's `usagePass`, `readAppended` and `reportFile` over a real file: a half-written line, the watcher during a turn, a byte-limit cut, a stale local hint, a repeat that sends nothing), `usageFromRollout.test.ts`, `usageFromEvent.test.ts`, `planUsageNotices.test.ts`, and `setAgent.test.ts` for the Q6 fix. adapter-core is at its unit-test ratio (T3), so its reader is tested through the Claude Code parser's test. Fixtures are trimmed real records with all text removed.

Integration tests, approved by the owner on 2026-11-16 and passing (I50 and I51 on OpenCode, Claude Code and Codex; I52 on the server):

| ID | Exercises | Proves |
|---|---|---|
| I50 | All three harnesses: a session and a subagent each make requests; `GET /v1/agents/{id}/usage` shows each one's tokens under its own id and model, the parent's rollup includes the child, a re-run of the hook or a plugin reload does not count a request twice, and a watcher pass during a turn followed by the `Stop` hook counts each request once | Collection is exact, per subagent, and once-only on every host |
| I51 | All three harnesses, with usage reported after every turn and the watcher pass and the metrics route running throughout: the context block is not given again, the end-of-turn hook prints nothing for metering, the Agent's stored context mark is unchanged, no dispatch is created; on OpenCode, where the request is observable, each model request is a byte-for-byte prefix of the next with the same tools, and exactly one model request is made per prompt (counted, so a run with metering off would show the same number) | P1 and §7: metering cannot break the prompt cache, add input or cause a turn |
| I52 | Server: `POST …/usage` (repeat and overlap refused), `GET /v1/usage` groups, `GET /v1/usage/metrics` (the top ten in order, the growth ranking and its 10-minute series, and a new report visible on the next request), the per-model rows of one Agent after a restart, a `consumption_acceleration`, a `context_growth` and a `cache_miss` warning raised from posted samples, no dispatch is pending for the Agent after a warning, the notice endpoint marks once, an Agent credential is refused on every usage route | The API paths, persistence, the warnings and the owner-only boundary |

## 13. Decisions for the owner

All approved by the owner on 2026-11-16: Q1 and Q7 on the condition that no prompt cache is broken and neither input nor output tokens increase (proved by I51); Q2 to Q6 as proposed ("Now you are good to start implementing"). Q6 shipped first as its own change.

| # | Question | Proposal |
|---|---|---|
| Q1 | May accepting samples skip the ledger, like activity reports? | Yes; only warnings write an event (§5.2). **Approved (owner, 2026-11-16)** on the condition that no prompt cache is broken and neither input nor output tokens increase; that condition is §7 and is proved by I51 before this ships. |
| Q2 | Keep per-request rows? | No; 10-minute rows per model plus the newest 20 requests per Agent. Per-request history stays in the host's own files |
| Q3 | Import usage for old sessions? | A session is read from the start of its file the first time it runs after the upgrade. Sessions that never run again are not imported. An optional `masp-adapter usage import` can be added later |
| Q4 | Default limits | Acceleration: 3 times the thread's own recent pace, with floors of 200,000 uncached and 50,000 output tokens per 10 minutes; 60,000 tokens of context growth in 10 requests; cache-miss rule on. These are starting values to tune against the first weeks of real data |
| Q5 | Should an Agent ever see its own usage (for example to decide to compact)? | Not in this design. It would put changing numbers into context, which is what P1 forbids; it needs its own design if wanted |
| Q6 | Fix the shared `agents.json` write race (§7 A4) as its own change before or with this one? | Yes, before: it removes an existing way to get a second context block |
| Q7 | Read during a turn from the watcher every 30 seconds (§6.2)? | Yes; without it a loop inside one long turn is invisible until it ends. **Approved (owner, 2026-11-16)** on the condition that no prompt cache is broken and neither input nor output tokens increase; that condition is §7 and is proved by I51 before this ships. |

## 14. Implementation notes

- Built in this order: the Q6 fix; shared schema; `UsageService`, schema v8 and routes; adapter-core reader and reporter (no write to the Agent record, §7 A4); the three host parsers in one change (P6); dashboard and CLI; watcher notice; tests; docs (`TESTING.md`, the `AGENTS.md` files, `DEPLOY.md` for the new settings, the document count in `README.md`).
- The adapter and server are upgraded together as usual (LLD 08 §7.2). An older adapter sends no samples; the view shows "no usage reported" for its Agents rather than zero.
- The deferred counter of what MASP itself adds per session (bytes of context and dispatches) fits `agent_usage_state` as two more additive columns and one more dashboard column. It is not part of this document's acceptance.
- Host formats are not a contract. Each parser is pinned to the verified versions in §2, ignores records it does not recognise, and `masp-adapter doctor` reports, per host with an installed credential, a `usage` section (report only; `ok` is unchanged): `reporting`, `idle` (no Agent seen in the last day), `silent` (Agents were active in the last day and none had a request counted, so the host may no longer record usage where the adapter reads it) or `unavailable`, with the counts from `GET /v1/usage/status?platform=` (the owner, or that host's adapter credential) and any record the host replaced (`planUsageHealth`, `replacedRecords`).
