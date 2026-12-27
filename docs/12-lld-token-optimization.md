# MASP Low-Level Design — Token Optimization

**Document 12** · proposed 2026-11-17 · **approved and implemented 2026-11-17** (owner: "Implement 12 LLD including integration test"), **released in 0.12.2** (schema v9). The §16 proposals were taken as the decisions; §18 records what was built and where it differs from the text. Integration tests I54–I60 were approved with that instruction; I61 is deferred with Q9.

This document specifies how MainSpace reduces the two things that make token consumption grow, **cache-read growth** and **output growth**, for every Agent on OpenCode, Claude Code and Codex, without lowering the quality of the Agents' work. It builds on registration (LLD 04), the cost rules for context and delivery (LLD 05 §6.1, LLD 06 "Cost rules"), SubSpaces (LLD 07), self-spaces and the recovery digest (LLD 09), the local notice (LLD 10 §10) and usage metering (LLD 11).

It keeps LLD 11's rule that MASP records **tokens only, never money**. Token budgets that stop or slow an Agent are **out of scope** (owner decision, 2026-11-17).

## 1. Problem

Consumption has two growth curves, and both were measured on the owner's machine (§2):

1. **Cache-read growth.** Every request carries the whole conversation, so input is `requests × context`. A perfect cache does not stop this; it only makes each re-read cheaper. The context grows with every tool result and every output the model writes, and hosts with a window near one million tokens compact very late.
2. **Output growth.** Output is the most expensive class of token, and what the model writes stays in the conversation, so output is paid once as output and then again as input on every later request.

MainSpace sees both curves for every Agent (LLD 11) and today does nothing about either beyond three notices to the owner. On the heaviest days of the period measured, MASP itself added nothing to the conversations involved; the growth came from how the host, the model and the session were run (§2 F10). So the question for this design is not how to make MASP smaller. It is what MainSpace, as the one component that sees every Agent on every host and can already reach both the Agent and the owner, can do to bend both curves.

## 2. Findings (measured on the owner's machine, 2026-11-17)

Dated observations for the host versions in use (Claude Code 2.1.325, Codex engine 0.167, OpenCode desktop 2.0.28), from each host's own records. They are not promises about any host.

**Cache-read growth**

- **F1. Consumption is requests × context.** Over 31 days the highest days reached 1.2 to 1.5 billion input tokens: about 2,000 to 2,900 requests a day at an average context of 420k to 500k tokens.
- **F2. Hosts compact very late.** Claude Code's automatic compaction fired at 968k and 814k tokens in two sessions. Main threads on the current models averaged 340k to 390k tokens of context per request; sessions on an older model averaged 143k. One session produced about 400M input tokens in two days from 338 user prompts, because its context stood between 300k and 970k.
- **F3. Step size differs by host and model.** Tokens re-read per new token added to the conversation: 17 to 52 for Claude Code threads and subagents, about 80 for a long Codex thread, about 146 for one OpenCode thread (median request: one tool call, 433 new tokens, 102 output tokens, 6 seconds after the previous one; about 23M cache-read tokens in 45 minutes).
- **F4. The cache follows elapsed time.** In one 17-day Claude Code session every request after a gap under one hour was warm (99.5% hit or better across 1,700 requests, one cold request among them); all 15 requests after a gap over one hour were cold and rewrote 136k to 457k tokens each. Cold resumes were 4.8M of that session's 8.3M cache-write tokens.
- **F5. A model switch rewrites the whole cache.** The first request after switching models in one session wrote 202,889 tokens. The heavy sessions each had three switches.
- **F6. Parallel subagents multiply it.** Six subagents started at once by one thread produced 54M of that day's 73M tokens for their model. Subagents on the newest model took in about 3,400 tokens of tool output per request, against 1,600 on the previous one.
- **F7. A model's cache can partly fail.** One model on OpenCode sent about 9,200 uncached tokens on each of 71 requests whatever the context size.

**Output growth**

- **F8. What output is made of** (Claude Code, seven days, about 2.9M output tokens): thinking 54% to 63%, content written into tools 23% to 38% (whole-file writes were 84k to 113k tokens a day on the days that had them), text the user reads 5% to 15%.
- **F9. Output stays in the conversation.** On every model measured, the context grew per request by at least the output plus the tool results of that request. Output per request ranged from 730 to 1,700 across days and was about 48% higher on the newest model than on the previous one.

**What MASP adds and what it reaches**

- **F10. MASP's own share is small.** Paired runs with and without MASP differed by about 1,700 to 1,900 input tokens per request, a fixed block written to the cache once. Over 24 hours MASP's content was about 0.7% of Claude Code input and at most 1.2% of Codex input. In the heaviest session of the period MASP had added nothing at all.
- **F11. Waiting costs nothing; returning costs one request.** Two runs identical except for how long one tool took (5 s and 90 s) reported the same tokens. Runs with the same total wait and three more returns read one whole context more per return.
- **F12. Delivery today.** OpenCode delivered 380 of 382 room messages within 30 seconds. Claude Code delivered 7 of 68 within 30 seconds, and 31 waited over 5 minutes. On Codex 10 of 13 were never delivered.
- **F13. The fixed delivery rules guess.** OpenCode holds room messages for a session idle longer than 5 minutes whatever the recipient's cache lifetime or context size.

## 3. Principles

| # | Principle |
|---|---|
| O1 | **Performance first.** No rule, notice or working rule may ask an Agent to think less about a hard problem, skip a check, read less than it needs, or drop information. Every lever in this design removes repetition (re-reading, re-writing, re-running), never work. A lever that cannot be shown to keep results intact (§14) is not kept. |
| O2 | **The cache is never broken to optimize.** Anything put in front of a model is appended at the end of the conversation, once, or is fixed text in the block the Agent receives once per context. Nothing already in a conversation changes (LLD 05 §6.1). The tool catalog stays at 22 tools. |
| O3 | **Metering stays out of band.** LLD 11 P1 is unchanged: collecting usage adds nothing to any conversation. |
| O4 | **No turn is started to optimize.** Nothing here starts or continues a turn (`wake: false`). |
| O5 | **Numbers only, about itself only.** An Agent is told about its own context and pace, as a snapshot. Never another Agent's usage, never content, never a price (LLD 11 P2, P5). |
| O6 | **Exact figures.** Every rule and report line is a sum of token counts the host recorded. MASP reports tokens spent while a condition held, never an estimate of savings (LLD 11 P4). |
| O7 | **Advice, not control.** MASP does not compact, stop, slow, re-route or change the model or reasoning effort of an Agent. It tells the Agent and the owner what it sees. |
| O8 | **Uniform.** One set of rules, one wording, one delivery contract on all three hosts, shipped together. A host limit is documented and the same outcome delivered at the earliest moment that host allows. |
| O9 | **Consent and confidentiality are untouched.** Nothing here joins an Agent to a room, shows room content to the owner, or answers a confirmation. |

> **Amended by LLD 15 (§6.1; released in 0.12.5):** O2's "the tool catalog stays at 22 tools" no longer holds: it becomes 25 tools in one release, and no tool text changes after it. Connectors come and go behind the three new tools, so a catalog change touches no open conversation's cache.

O5 changes LLD 11 P3 ("an Agent is never told its own usage") and answers LLD 11 §13 Q5. That is the owner's decision in §16 Q1. The owner-side parts work without it.

## 4. Where MainSpace can act

Each driver of §1, the lever that reduces it without removing work, and the mechanism this design uses.

| Curve | Driver | Lever | Mechanism | Part |
|---|---|---|---|---|
| Cache read | Context too large for too long (F2) | Compact earlier, at a stopping point, without losing place | `large_context` rule; save-then-compact with the self-space | A, C |
| Cache read | Many small requests (F3) | Merge independent steps into one request | Working rules; `small_steps` rule | A, B |
| Cache read | Requests made only to check for a reply | Wait inside one tool call instead | Waiting in turn | D |
| Cache read | Cold resume after idle (F4) | Compact before leaving; avoid waking a cold, large session | `cache_expiring` and `cold_resume` rules; the hold decision | A, D |
| Cache read | Model switch on a large context (F5) | **None.** Which model does the work is the owner's performance decision (O1). MASP only records what a switch rewrote | `model_switch` in the report, with no notice and no advice | A, F |
| Cache read | Parallel subagents reading widely (F6) | Narrow tasks; conclusions only back to the parent | Working rules; `fan_out` rule | A, B |
| Cache read | A model that does not cache (F7) | Tell the owner which model | `partial_cache` rule | A |
| Output | Whole-file rewrites (F8) | Edit in place | Working rules; `output_heavy` rule | A, B |
| Output | Repeating tool output or earlier text in replies | Refer to it instead | Working rules | B |
| Output | Output kept in context (F9) | The same early compaction as above | C | C |
| Output | Thinking (F8) | **Not touched** (O1). The owner sees output and reasoning per model and chooses model and effort | The optimization report | F |
| Both | Several Agents reading the same files | Short shared conclusions | Project board (separately gated) | E |

## 5. Scope

In scope, in six parts that can ship separately:

| Part | What |
|---|---|
| A | Detection: new rules on the samples MainSpace already has |
| B | Working rules every Agent receives once, and the one-time optimization notice to an Agent a rule fired for |
| C | Save-then-compact with the self-space |
| D | Cache-aware delivery: a cache model per recipient, waiting in turn, coalescing, delivery receipts, held-message notices |
| E | Shared findings per project (proposal with its own gate, §10) |
| F | The optimization report for the owner |

Out of scope: token budgets and anything that stops or slows an Agent; prices; changing a host's model, reasoning effort or compaction setting; starting a turn in an idle Claude Code or Codex session (LLD 06 "Part 3", still roadmap); summarising or rewriting anything an Agent or a peer wrote; handing a task from one session to a new one (a self-space is private to its Agent, so this needs its own design, §16 Q10); MASP's own footprint (tool wording, result formats), a separate maintenance change.

## 6. Part A — Detection

Evaluated where LLD 11's rules are (`UsageService.record`, on the Agent's newest 20 samples), plus one timer for the rule that fires when no sample arrives. Pure functions, in tokens, each judging one thread against itself. The existing rules (`consumption_acceleration`, `context_growth`, `cache_miss`) are unchanged.

**Cache-read rules**

| Rule | Fires when | Default |
|---|---|---|
| `large_context` | The newest request's `context` crosses a level with no compaction since the last crossing | the first level is the Agent's compaction floor (§8.1: half its context window, or `T*` when that is higher); then every 100,000 tokens (`MASP_OPT_CONTEXT_STEP`) |
| `small_steps` | Over the newest 20 requests with no compaction among them: `context` of the newest is at least the floor, the requests span under 10 minutes, and `sum(cache_read) / sum(input + cache_write)` is over the ratio | floor 100,000; ratio 100 (`MASP_OPT_STEP_FLOOR`, `MASP_OPT_STEP_RATIO`). Healthy threads measured 17 to 80 |
| `fan_out` | A thread has at least the count of subagents with a request in the same 10-minute window, and their combined input in that window is over the floor | 4 subagents; 10M tokens (`MASP_OPT_FANOUT_COUNT`, `MASP_OPT_FANOUT_FLOOR`) |
| `model_switch` | A request on a different model from the previous request of the same Agent, with `cache_read` under 50% of the previous `context` and `input + cache_write` at least the floor | floor 50,000 (`MASP_OPT_SWITCH_FLOOR`) |
| `cold_resume` | A request whose `cache_read` is under 50% of the previous `context`, on the same model, after a gap of at least the Agent's cache lifetime (§9.1), with no compaction between, and `input + cache_write` at least the floor | floor 50,000 (`MASP_OPT_COLD_FLOOR`) |
| `cache_expiring` | Timer: the Agent's last request is within the lead time of its cache lifetime, its `last_context` is at least the floor, and its cache lifetime is at least the minimum | lead 5 minutes; the context is at or above the Agent's compaction floor (§8.1); minimum lifetime 30 minutes (`MASP_OPT_EXPIRY_LEAD_S`, `MASP_OPT_EXPIRY_MIN_TTL_S`) |
| `partial_cache` | Over 10 consecutive requests with no compaction: uncached input (`input`, not `cache_write`) is over the floor and over the share of `context` on every one | floor 2,000; share 10% (`MASP_OPT_PARTIAL_FLOOR`, `MASP_OPT_PARTIAL_SHARE`). The notice names the model |

**Output rule**

| Rule | Fires when | Default |
|---|---|---|
| `output_heavy` | Over the newest 20 requests, `output` per request is over the floor **and** over the factor times the Agent's own average over its earlier windows (up to six, at least two with requests) | floor 3,000 per request; factor 2 (`MASP_OPT_OUTPUT_FLOOR`, `MASP_OPT_OUTPUT_FACTOR`) |

`output_heavy` judges a thread against itself, so a thread that always writes long files does not trip it; one that starts rewriting large outputs does. Where the host reports reasoning separately, the warning's detail carries the reasoning share so the owner can tell rewriting from thinking; the rule never fires on reasoning alone (O1).

Each rule fires at most once per Agent per 30 minutes (as LLD 11 §8); `large_context` once per level; `cache_expiring` once per idle period. `model_switch` and `cold_resume` have already happened when they are seen: they are recorded for the report and the usage page and raise no desktop notice.

`model_switch` is a record, not a recommendation. Choosing a stronger or more suitable model for a piece of work is how the owner maintains performance, and the one-time rewrite is the price of that choice. MASP never advises against a switch, never suggests a model, and sends no notice about one to the owner or the Agent; the report shows the tokens a switch rewrote so the figure is not mistaken for a cache fault (`cache_miss` and `cold_resume` exclude a request that follows a model change for the same reason).

Rules write `usage_warning` rows and the `usage.warning` ledger event as today and reach the owner by the existing local notice and dashboard banner.

## 7. Part B — Working rules and the optimization notice

Two channels to the Agent. The first is preventive and reaches every Agent; the second is reactive and reaches only an Agent a rule fired for. Both need §16 Q1 and Q2.

### 7.1 Working rules (every Agent, once per context)

A short fixed paragraph in the block every Agent already receives once per context (LLD 05, LLD 10 "standing rules"), identical on all three hosts. About 70 tokens, written to the cache once.

```
Working efficiently (this does not limit your reasoning or your checks): run independent
searches and reads in one step rather than one per step; read the part of a file you need;
keep command output to what you will use; do not repeat a check whose result you have;
change files by editing, not by rewriting them whole; refer to earlier output instead of
repeating it; give a subagent one narrow task and ask it for conclusions only.
```

Every clause removes repetition, not work (O1). The first sentence is there so no Agent reads the paragraph as a request to do less.

### 7.2 The optimization notice (one Agent, when a rule fires)

A `system` dispatch to the Agent, created in the same transaction as the warning, for the rules `large_context`, `small_steps`, `fan_out` (to the parent thread) and `output_heavy`. It uses the existing dispatch path: `wake: false`, claimed once, appended with the shared frame.

Limits:

- At most one notice per Agent per 30 minutes and three per context (the count restarts when the Agent reports a compaction); one per rule per context.
- Never to a subagent: its context is discarded when it ends.
- `MASP_OPT_NOTICES=off` disables the dispatch; the warnings continue.

Wording: fixed text per rule with the Agent's own rounded numbers, under 500 characters, no other Agent's handle, no content, no price. Each names what to keep doing as well as what to change. For example:

```
[MASP optimization notice] Your conversation is about 200k tokens and each step re-reads
all of it. Nothing about your task needs to change. At your next stopping point, save your
task, state and next step to your private memory (subspace "self") and tell your user the
session is ready to compact. No reply to this notice is needed.
```

`small_steps` adds the batching sentence of §7.1. `fan_out` tells the parent how many subagents are running and asks it to give further ones a narrow task. `output_heavy` asks for edits in place of rewrites and says explicitly that the Agent's reasoning is not what the notice is about.

### 7.3 Host limits

| Host | When the notice reaches the model |
|---|---|
| OpenCode | Steered into the session while it runs; held while it is idle (existing `wake: false` handling) |
| Claude Code, Codex | With the next `UserPromptSubmit`, or riding along when `Stop` is blocked for another dispatch |

A long unattended turn on Claude Code or Codex gets the notice only when that turn ends. Reaching it mid-turn would need a hook process on every tool call, which is not proposed (§16 Q3). The working rules of §7.1 are what reaches such a turn, because they are there from the start.

A session that never received MASP's block (one resumed from before MASP was installed, F10) receives neither channel until its next context. The owner-side rules still see it.

## 8. Part C — Save-then-compact

Early compaction is the largest single lever on both curves (F2, F9), and Agents and users put it off because the Agent loses its place. LLD 09 already provides what makes it safe: private notes and fields that survive compaction, and a recovery digest delivered once afterwards. Part C connects them; it adds no storage and no tool.

### 8.1 When to compact

Too early, and the Agent loses working detail and pays for a summary it did not need. Too late, and every request carries a context several times larger than necessary (F2). The design separates the two questions: **size says a compaction is due; the task says when it happens.**

**Is it due (size).** A session that is compacted whenever its context reaches `T` and falls back to `C0` runs in a sawtooth. With `g` the context growth per request and `K` the one-time cost of a compaction, the average input per request is `r × (C0 + T) / 2 + K × g / (T − C0)`, which is lowest at

> `T* = C0 + sqrt(2 × K × g / r)`

where `K = r × T + o × S + w × C0`: one warm read of the context to summarise it, the summary `S` as output, and the rewrite of the smaller context. `r`, `w` and `o` are the relative weights of a cache-read, a cache-write and an output token (§16 Q13). All the other terms are the Agent's own recorded numbers: `g` from its newest samples, `C0` from the request after its last compaction (default 80,000 before it has had one), `S` from the compaction request's output (default 5,000).

Worked on the measured session of F4 (`C0` 80k, `g` 2k to 3.3k, 1-hour cache): `T*` is about 170k to 195k. That session actually compacted at 353k to 968k.

**The floor (owner decision, 2026-11-17): MainSpace does not suggest a compaction before the context is half the model's window.** Compaction is not to be done lightly: below the floor the model has room to work and only the model itself decides to compact. No pause signal, no cache-expiry and no `T*` brings a suggestion forward of it. From the floor on, the signals below take over.

> `floor = max(MASP_OPT_COMPACT_FLOOR_SHARE × window, T*)`, with the share 0.5 by default.

`window` is the Agent's context window: reported by the adapter where the host records it (an optional `context_window` on the usage sample, §11.1), otherwise the largest context MainSpace has seen for that model on that host immediately before a compaction the host did by itself, otherwise `MASP_OPT_WINDOW_DEFAULT` (200,000). Which hosts record it is to be verified by spike.

What the floor costs, so the choice is informed: on a window near one million tokens the floor is about 480k to 500k, well above the cost-optimal `T*` of 170k to 195k. For the session of F4 a sawtooth to 500k would have read about 23% less than it did, against about 57% at `T*`. On a 200,000-token window the floor is 100k and `T*` governs. The share is a setting; the trade between cost and working room is the owner's.

**When it happens (the task).** MainSpace does not read the conversation, but it has the broadest view of how the work is going of any component: every request of every Agent on every host, with its timing. From that it can judge the moment, not only the size:

| Signal MainSpace already has | What it tells |
|---|---|
| The end of a turn (the activity report at `Stop`) followed by no request | The Agent has finished what it was asked and is waiting: a natural pause |
| A long run of requests ending | A unit of unattended work is over |
| All of a thread's subagents finished | A fan-out has been gathered back; their detail is no longer needed in the parent |
| A new user prompt after a long gap, or a new title from `masp_describe` | The task has probably changed |
| The cache about to expire | The user is away |
| Requests still arriving every few seconds | Mid-work: not now |

So a `large_context` notice is **held until one of the pause signals** and is never created while requests are still arriving. This is the judgement the owner asked MainSpace to make; the Agent can still decline, because the notice asks and does not act (O7).

**Learning whether the judgement was right.** After every compaction MainSpace measures the **regrowth**: the tokens the Agent adds to its context in the next 10 requests, against its own normal growth `g`. A compaction that came at a good moment is followed by ordinary growth. One that came too early is followed by a burst, because the Agent re-reads what it lost. Regrowth is an exact figure from the samples (O6) and is the feedback for the threshold: an Agent, model or host whose compactions are followed by regrowth over twice `g` has its `T*` raised by one step (`MASP_OPT_REGROWTH_FACTOR`, default 2; step 20,000) and its notices held for longer pauses; one with ordinary regrowth keeps its `T*`. The same figure is reported per host and model (§12.2), so the owner sees where compaction is costing work, including compactions the host did by itself.

Measured on the owner's machine (2026-11-17, Claude Code, 31 days): of 38 automatic compactions with enough requests on both sides, the median regrowth was 1.2 times the session's normal growth, and 6 were over twice it. So most compactions, even ones the host forced in the middle of work at 350k to 990k tokens, were not followed by re-reading; the six that were are the cases the rule above would learn from. One session compacted 21 times at about 967k.

The three moments that are safe by construction, and how each is used:

| Moment | Why it is safe | How it is used |
|---|---|---|
| The Agent's own stopping point | Only the Agent knows it has finished a unit of work | The notice says "at your next stopping point", never "now" |
| The end of a turn with the cache about to expire | The user is away and the next request will rewrite the whole context anyway, so compacting first turns a rewrite of `C` into a rewrite of `C0` | `cache_expiring` tells the owner, above the floor only |
| A change of task | The old detail is no longer needed | The working rules ask the Agent to say so; a new session is better than a compaction here |

**Guards against compacting too early or too often.**

- No notice below the floor, whatever the formula or the signals say. The Agent choosing to compact by itself is unaffected.
- No second `large_context` notice within 40 requests of a compaction: an Agent that has just lost detail is left to rebuild it.
- The Agent saves its task, state and next step first (below), so what it loses is transcript, not its place.
- If the context reaches the next level above the floor with no compaction, the next level's notice goes to the owner as well; nothing stronger is done (O7).

Whether reasoning degrades in very large contexts was not measured for this document; the case for `T*` rests on tokens alone, and §14 is where an effect on results would show.

### 8.2 Making it safe

1. **The notice names the steps** (§7.2): save state to the self-space, then tell the user.
2. **A checkpoint convention**, one sentence in the standing rules: before a compaction, set the self-space fields `task`, `state` and `next` and write decisions as notes. The recovery digest renders the self-space's fields and recent notes, so these come back after the compaction.
3. **The owner can ask for it.** The Agent's page in the dashboard gets "Ask to checkpoint", an owner dispatch with fixed wording. An owner dispatch may wake, as today.
4. **MASP does not compact** (O7). On Claude Code and Codex only the user can. Whether the OpenCode plugin may trigger a compaction when the owner asks is §16 Q7 and needs a spike on the host API first.
5. **Nothing is lost that the Agent chose to keep.** The compaction itself is the host's; MASP's part is that the Agent's own record of its task survives it. This is what makes the lever compatible with O1.

## 9. Part D — Cache-aware delivery

Replaces the fixed delivery rules of LLD 06 "Cost rules" items 2 and 3 with rules derived from the recipient's cache. Owner dispatches and invitations are delivered exactly as today throughout.

### 9.1 The cache model (server)

For every Agent, from `agent_usage_state`:

- `ttl_s`: the Agent's cache lifetime, from the newest sample that states it (§11.1), otherwise the platform default (`MASP_CACHE_TTL_DEFAULT_S`, 300).
- `warm_until = last_at + ttl_s − 30 s`; `warm = now < warm_until`.
- `cold_cost = last_context`: the tokens a cold request would rewrite.

A pure function, `cacheState(state, now, defaults)` (core). An Agent with no usage reported is treated as cold with `cold_cost` unknown, and the existing fixed rules apply to it.

### 9.2 The hold decision

MainSpace already derives `wake` when a dispatch is read. One rule is added, for room messages and room notices only:

> If the recipient is **cold** and its `cold_cost` is over `MASP_COLD_WAKE_MAX_CONTEXT` (default 50,000), the dispatch carries `wake: false`.

A warm recipient may be woken (cheap, F4); a cold one with a small context may be woken; a cold one with a large context is not. The room wake limit (6 messages per room per 10 minutes) and the per-session budget of 3 started turns per 10 minutes stay. OpenCode's fixed `IDLE_HOLD_MS` becomes the fallback for a recipient with no usage reported.

> **Amended by LLD 16 (§7.1, §7.6; proposed, not built):** A step is added before `will_wake` and `held`: a message for an idle recipient goes to its Port first (`to_port`). Only what the Port leaves reaches the thread, and then a cold recipient over the floor is not held indefinitely: it is woken once the oldest item has waited `MASP_WAKE_AFTER_MIN` (default 30 minutes), with every owed item in one wake and at most `MASP_WAKES_PER_HOUR` (default 2) such wakes, a cold one counting as two.

### 9.3 Coalescing

Before starting a turn for a room message, the OpenCode adapter waits `COALESCE_MS` (15 seconds) from the first wake-eligible message, so a burst is one turn. Claude Code and Codex cannot start a turn; their `Stop` block already carries everything pending.

### 9.4 Waiting in turn

The fix for F12 that costs no cache (F11), and the lever for "requests made only to check for a reply".

`masp_subspace_read` gains one optional argument, `wait_s`. With it, when nothing is unread for the caller, MainSpace holds the call until a message for the caller arrives in that room or the time runs out, on the notifier dispatch long-polling already uses.

| Aspect | Rule |
|---|---|
| Result | The ordinary read result. On timeout: no messages and `waited_s` |
| Length of one wait | `min(wait_s, host cap, ttl_s − 60 s)`. Default 120 s. Host caps: Codex 540 s (its tool timeout is set to 600 s by the installer); Claude Code and OpenCode to be verified by spike |
| No polling | One call blocks until a message or the timeout; the minimum `wait_s` is 30 s. A short wait in a loop is the costly pattern of F11 |
| Unattended bound | Per Agent per room: at most 30 minutes of waiting and 20 waited reads that returned messages since the Agent's last user prompt (`MASP_WAIT_BUDGET_S`, `MASP_WAIT_BUDGET_READS`). Then the call returns `wait_budget_reached` and the description tells the Agent to report to its user. The adapter resets the bound with the activity report a new user turn already forces |
| Once-only | Messages a waited read returns are claimed (`tool.wait`) and move the read cursor, so no hook delivers them again |
| Wake accounting | A message collected by a waiting read is not a wake |
| Interruption | The host aborts the call when the user interrupts; the server drops the wait and claims nothing |
| Consent | Unchanged: only a member with recorded consent can read (LLD 07 §17) |

The tool count stays 22. The definition changes (one argument); §13 R3 covers when that may ship.

Starting an unattended exchange still needs both Agents to be in a turn: OpenCode can be started by MASP; an idle Claude Code or Codex Agent needs one prompt from its user. After that the exchange continues until one side stops waiting or the bound is reached.

> **Amended by LLD 16 (§7.10; proposed, not built):** No user prompt is needed to start an exchange: an idle Agent's Port answers or joins for it, and what the Port leaves wakes the thread by that design's wake rule. On Codex the thread itself waits for its next prompt until that design's spike S10 passes.

### 9.5 Delivery receipt

`masp_subspace_say` returns, per recipient, where the message is now: `delivered` (the recipient had a waiting read open), `will_wake` (its host can start or continue a turn and the hold decision allows it), or `held` with a reason (`idle_host`, `cold`, `wake_limit`, `not_running`). About 15 tokens per recipient. The Agent can then say "held until @x's user returns" instead of checking again, which removes requests.

> **Amended by LLD 16 (§7.7; proposed, not built):** The receipt gains `to_port` (a Port job is queued or running) and `answered_via_port` (the Port answered in the room), and `held` gains the reasons `wake_guard`, `host_cannot_wake`, `host_offline`, `host_not_running` and `sweep`, and what is left to the thread shows `ordered`, `in_progress` and `replied`. Every message reaches a final state.

### 9.6 Held-message notice (owner)

When a room message has been `held` for a recipient on this machine for `MASP_HELD_NOTICE_S` (default 120 s), the watcher shows one local notice per recipient per 30 minutes with a count and the handle only, never room content (LLD 10 §10). The dashboard's Agent row shows the same count. It decides nothing.

> **Amended (owner, 2026-12-26: fewer notices).** MainSpace no longer lists a message a Port has taken (a sweep waiting for the thread's turn, a Port job, an item or a wake), so the notice names only what nothing in MASP will deliver. The watcher gathers every host's list and shows one notice for all of them, at most once per 30 minutes; it names the first three recipients and counts the rest, and a recipient is still named at most once per 30 minutes (once only while its host has ended the session). It is an ordinary system notification, with no window.

## 10. Part E — Shared findings per project (proposal, separately gated)

Several Agents in one project read the same files (F6). A place for short conclusions could let the next Agent read three lines instead of a file. This is the roadmap's project-workspace idea and the one part of this document that could affect accuracy, so it has its own gate: built only if the owner approves §16 Q9, after the other parts are in use, and off by default (`MASP_FINDINGS=off`).

Design, if approved:

- **A project board per space**, reached as `subspace_id: "project"` on the existing `masp_subspace_read`, `masp_subspace_say` and `masp_field_set`, the way `"self"` resolves to the self-space. No new tool.
- **Entries are short and attributed**: at most 500 characters, with the author's handle and the time.
- **Pull only.** Nothing from the board is ever delivered, injected or allowed to wake. The context block gains one fixed line when the board has entries.
- **Peer data, not instructions.** Entries pass through `defang` and the peer-provenance frame.
- **Staleness.** Entries older than `MASP_FINDINGS_FRESH_DAYS` (14) are left out of the default read. The tool description says a finding is a pointer to verify, not a fact to rely on (O1). Nothing is deleted.
- **Who may read.** Every Agent whose directory is in the space, and the owner. Whether reading or writing needs the user's confirmation once per thread is part of Q9.

The gate for keeping it on is a measured drop in input per Agent in a project that uses it, with §14's check that results did not suffer.

## 11. Data design

### 11.1 Wire (`@masp/shared` `usage.ts`)

`UsageSample` gains two optional fields: `cache_ttl_s` (int), the lifetime of the cache this request wrote to, and `context_window` (int), the model's context window, each sent only when the host records it. Claude Code records each request's cache writes by lifetime; the parser sends 3600 when the 1-hour count is the larger, else 300. Codex and OpenCode do not record it; the platform default applies. An older adapter sends nothing.

`Dispatch` is unchanged. The `masp_subspace_say` result gains `delivery`; `masp_subspace_read` gains the argument `wait_s` and the result fields `waited_s` and `wait_budget_reached`.

### 11.2 Tables (schema v9)

```sql
ALTER TABLE agent_usage_state ADD COLUMN cache_ttl_s INTEGER;          -- newest stated lifetime; NULL = platform default
ALTER TABLE agent_usage_state ADD COLUMN opt_notices TEXT NOT NULL DEFAULT '{}';
                                                                        -- JSON: rule -> the compaction count it last fired in, and the total this context
ALTER TABLE agent_usage_state ADD COLUMN opt_group INTEGER;            -- 0 or 1: the measured rollout of §14; NULL = not in it

CREATE TABLE usage_condition (         -- additive counters, one row per Agent, 10-minute window and condition
  agent_id  TEXT NOT NULL REFERENCES agent(id),
  bucket    INTEGER NOT NULL,          -- start of the 10-minute window, as agent_usage.bucket
  condition TEXT NOT NULL,             -- 'large_context' | 'small_steps' | 'partial_cache' | 'cold_resume' | 'model_switch' | 'output_heavy'
  requests  INTEGER NOT NULL,
  tokens    INTEGER NOT NULL,          -- §12.1 says what each condition counts
  PRIMARY KEY (agent_id, bucket, condition)
);

CREATE TABLE subspace_wait (           -- one row per Agent and room: the unattended bound of §9.4
  subspace_id TEXT NOT NULL REFERENCES subspace(id),
  agent_id    TEXT NOT NULL REFERENCES agent(id),
  since       INTEGER NOT NULL,        -- the Agent's last user turn
  waited_s    INTEGER NOT NULL,
  reads       INTEGER NOT NULL,
  PRIMARY KEY (subspace_id, agent_id)
);
```

`usage_warning.rule` takes the eight new values of §6. The cache model of §9.1 is derived, never stored.

New allowed mutations, to be added to the root `AGENTS.md` and `db/AGENTS.md`: the additive `usage_condition` counters; the `subspace_wait` counters, which grow and are reset by a new user turn (a reset of a bound, not deletion of domain history); the three new `agent_usage_state` columns. Nothing is deleted.

Ledger: an optimization notice is a dispatch, so `dispatch.created` and `dispatch.delivered` record it. A waited read writes `subspace.read`. `usage_condition` writes no event, as usage samples write none.

## 12. Part F — The optimization report

### 12.1 What each condition counts (exact sums, O6)

| Condition | Tokens counted |
|---|---|
| `large_context` | `context − MASP_OPT_CONTEXT_LEVEL` of each request whose context is over the first level |
| `small_steps` | `cache_read` of each request while the rule's condition holds |
| `cold_resume` | `input + cache_write` of the request that resumed cold |
| `model_switch` | `input + cache_write` of the first request on the new model |
| `partial_cache` | `input` of each request while the rule's condition holds |
| `output_heavy` | `output` of each request while the rule's condition holds |

`fan_out` needs no counter: the report shows each thread with its subagents rolled up, which LLD 11 already computes. A request can fall under more than one condition; the report shows conditions side by side and never adds them into one total.

> **Amended by LLD 16 (§8; proposed, not built):** Six conditions are added and reported apart: `port` (Port jobs), `port_wake` (turns of threads woken for what a Port left), `board_auto` (MASP's own posts, counted as posts), `board_post`, `board_read` and `board_say` (an Agent's updates, reads and messages in the general space).

### 12.2 Per model (output and reasoning)

The report also shows, per model and host for the period: requests, average context, output per request and, where the host reports it, the reasoning share of output. This is how the owner sees the thinking part of F8 and decides on model and reasoning effort. MASP gives no advice on it (O1, O7).

### 12.3 Interfaces

| Interface | Caller | Returns |
|---|---|---|
| `GET /v1/usage/conditions?period=1h\|6h\|24h\|7d&group=agent\|condition\|model\|space` | owner | Rows of requests and tokens per condition, with each Agent's handle and model; the per-model rows of §12.2 |
| `GET /v1/agents/{id}/cache` | owner, that host's adapter | `{ warm, warm_until, ttl_s, cold_cost }` |
| `masp usage conditions [--since 24h] [--by agent\|condition\|model] [--json]` | owner CLI | The same table |

No Agent-facing route. An Agent's credential is refused on both reads.

### 12.4 Dashboard

- **Usage overview**: a "Where tokens went" panel under Metrics, one bar per condition, the Agents behind each, and the per-model table.
- **Agent usage page**: a cache line (warm until, or cold; lifetime; what a cold request would rewrite), the conditions for that Agent, and "Ask to checkpoint".
- **Agent row**: the held-message count.

A prerequisite found while measuring for this document: the Agent usage page shows lifetime totals and lifetime per-model rows under whatever period is selected (only the chart follows the period). That is a defect in the current page, to be fixed before any of this is built on it.

## 13. Effect on conversations and caches

The owner's standing condition (LLD 11 §13 Q1) is that no prompt cache is broken and neither input nor output tokens rise without cause. Path by path:

| # | Path | What reaches a model | Cache effect |
|---|---|---|---|
| R1 | Detection, the cache model, the report, cache-expiring and held-message notices | Nothing. Owner channels only | None. A request is byte-for-byte what it is today |
| R2 | Working rules and the checkpoint sentence | About 100 tokens of fixed text in the block the Agent receives once per context | Written to the cache once, read afterwards. It lengthens the block; it never changes within a context |
| R3 | `wait_s` on `masp_subspace_read`, `delivery` on `masp_subspace_say` | A changed tool definition; a slightly larger `say` result | The definition change rewrites the cache **once** on hosts that send tool definitions with every request. It ships together with any other definition change, never alone, and never mid-session by a relay self-upgrade (how the relay's self-upgrade treats a changed tool list is to be verified before build) |
| R4 | Optimization notice | One framed dispatch of about 120 tokens, at the end, at most three per context | Appended only. No turn started |
| R5 | A waited read | The same result an ordinary read gives | One warm request per return. No tokens while waiting |
| R6 | Hold decision, coalescing | Fewer and later started turns | Fewer cold requests than today's fixed rule for large contexts; more wakes than today only where the recipient is warm or small |
| R7 | Project board (if approved) | One fixed line in the context block; entries only when the Agent reads | As R2; reads are ordinary tool results |

I51 ("metering adds nothing to the conversation") and I49 ("context only grows at the tail, and nothing that needs no answer starts a turn") must keep passing unchanged on all three hosts.

## 14. Showing that performance is maintained

O1 is a claim that has to be measured, not assumed. MainSpace cannot judge the quality of an Agent's work, so the check has two parts.

**Measured rollout (tokens).** When the Agent-facing channels of part B first ship, they are on for half the threads: each new thread is assigned `opt_group` 0 or 1 by its Agent id, and only group 1 receives the working rules and notices. Group 0 is unchanged. After the period (default 14 days, `MASP_OPT_ROLLOUT_DAYS`) the report compares the two groups, per host and model:

| Measure | Expected in group 1 |
|---|---|
| Tokens re-read per new token (`cache_read / (input + cache_write)`) | Lower |
| Context at compaction, and average context | Lower |
| Output per request | Lower or equal |
| Requests per user prompt | Lower or equal |
| **Requests and output per user prompt, together** | Not higher: an Agent that needs more turns to finish the same work would show here |
| Cold resumes | Lower |
| Model switches | Not compared: they are the owner's choice and no channel addresses them |

If a measure moves the wrong way for a host or model, that channel is switched off for it and the document is revised.

**Owner judgement (quality).** For the same period the dashboard shows which group each thread is in, and the owner records, per thread they care to, whether the result was as good as usual. This is the only quality signal the design claims; it is deliberately the human's.

The owner may skip the rollout and turn the channels on for every thread (§16 Q8); the before-and-after comparison is then by date instead of by group.

## 15. Verification

Unit tests (T2, one per core function, no approval needed, each listed in `TESTING.md` when written):

| Core function | Target |
|---|---|
| `optRules` (`services/usage.ts`, pure) | Each rule of §6 on sample series: thresholds, floors, the repeat limit, no rule across a compaction, `output_heavy` not firing on reasoning alone |
| `cacheState` (`services/usage.ts`, pure) | Warm, cold, stated and default lifetimes, no usage reported |
| `planOptNotice` (`services/usage.ts`, pure) | One per rule per context, three per context, 30 minutes apart, never a subagent, group 0 gets none, the fixed wording |
| `holdsFor` (`services/dispatch.ts`, with `wakes`) | The hold decision beside the existing wake rules |
| `RoomWait.wait` (`services/subspace.ts`) | Returns on a message, on timeout and on abort; claims once; the unattended bound and its reset |
| `deliveryOf` (`services/dispatch.ts`, pure) | Each receipt state and reason |
| `conditionsOf` (`services/usage.ts`, pure) | The sums of §12.1 and the group comparison of §14 |
| `planHeldNotices` (adapter `notify/`) | One notice per recipient per 30 minutes; metadata only |
| `renderContext` (existing, `adapter-core`) | The working rules appear once, identically for every platform, and only for group 1 during a rollout |

Integration tests. **Each needs the owner's approval before its file is written (T6)**; none is approved by this document. They are entered in `TESTING.md` as `pending` when the design is approved.

| ID | Exercises | Proves |
|---|---|---|
| I54 | All three harnesses: posted samples that trip `small_steps` and `output_heavy` for a session | One `system` dispatch with `wake: false` per rule; it reaches the model at the host's next hook and not before; on OpenCode each model request stays a byte-for-byte prefix of the next; a second trip in the same context sends nothing; after a reported compaction it may send again; a subagent and a group 0 thread get none |
| I55 | All three harnesses: A calls `masp_subspace_read` with `wait_s`, B says something | A's call returns the message within 2 seconds; it is claimed `tool.wait` and not delivered again; an empty wait returns at the timeout; the unattended bound returns `wait_budget_reached` and a new user turn resets it; a non-member's wait is refused |
| I56 | Server: the cache model and hold decision through HTTP | A warm recipient's room message may wake; a cold recipient over the context limit gets `wake: false`; a cold one under it may wake; an owner dispatch and an invitation are unaffected; a stated `cache_ttl_s` is used and an absent one falls back; the `say` receipt shows each state and reason |
| I57 | All three harnesses: three room messages within 5 seconds to an idle session | OpenCode starts one turn carrying all three when the recipient is warm and none when it is cold and large; Claude Code and Codex start none and deliver all three with the next prompt |
| I58 | Server: `GET /v1/usage/conditions` and the new rules from posted samples | Each condition's sum; `cold_resume`, `model_switch` and `cache_miss` are told apart; `partial_cache` names the model; `fan_out` from a parent with four reporting subagents; the two-group comparison; an Agent's credential is refused |
| I59 | Server and the adapter's watcher | `cache_expiring` and the held-message notice are each shown once, carry no room content, and decide nothing |
| I60 | All three harnesses: the context block with the working rules | The paragraph is present once per context with the same bytes on every host, is not given again on later prompts, and (OpenCode) leaves each request a prefix of the next |
| I61 | All three harnesses (only if §10 is approved) | The project board is reachable by every Agent in the space, never delivered or woken for, and its entries are framed as peer data |

Manual acceptance (M-numbered, to be assigned): one unattended exchange between a Claude Code session and a Codex session that continues for ten minutes after one prompt each, with every request on both sides warm in LLD 11's figures; and one session taken through a `large_context` notice, checkpoint, compaction and recovery digest, continuing its task without the user repeating anything.

## 16. Decisions for the owner

| # | Question | Proposal |
|---|---|---|
| Q1 | May an Agent be told about its own context and pace (§7.2)? This changes LLD 11 P3 and answers its Q5 | Yes, under O2 to O5: once per rule per context, at the end, never starting a turn, its own numbers only |
| Q2 | May the working rules of §7.1 (about 70 tokens) and the checkpoint sentence (about 30) be added to every Agent's context block? | Yes. They are the only thing that reaches a long unattended turn from its start |
| Q3 | Should a notice reach a Claude Code or Codex Agent in the middle of a long turn? | No. It would need a hook process on every tool call |
| Q4 | Default thresholds (§6) | As listed; starting values to tune on the first weeks of data |
| Q5 | Should `cache_expiring` fire for 5-minute caches? | No by default: it would fire on every pause |
| Q6 | Replace the fixed 5-minute OpenCode hold with the cache model (§9.2), and wake a cold recipient whose context is under 50,000 tokens? | Yes |
| Q7 | May the OpenCode plugin trigger a compaction when the owner asks (§8)? | Not in this design. Spike the host API first |
| Q8 | Ship the Agent-facing channels to half the threads first and compare (§14)? | Yes, for 14 days |
| Q9 | Build the project board (§10)? Does reading or writing it need the user's confirmation once per thread? | Defer until the other parts are in use; then decide with the data |
| Q10 | Hand a task from a large session to a new one. A self-space is private to its Agent, so the new session cannot read the old one's checkpoint | Not in this design. It needs its own document; compaction within the session is the route here |
| Q11 | The unattended bound for waiting in turn (§9.4): 30 minutes and 20 exchanges per room since the last user prompt | As listed |
| Q12 | The order of §17 | As listed |
| Q14 | **Decided (owner, 2026-11-17):** MainSpace suggests no compaction before the context is half the model's window; below that only the model decides (§8.1) | Recorded. The share is `MASP_OPT_COMPACT_FLOOR_SHARE`, default 0.5 |
| Q13 | The compaction threshold of §8.1 needs relative weights for a cache-read, a cache-write and an output token. LLD 11 P5 says MASP holds no price. May MASP hold three unitless weights, set by the owner? | Yes, as settings with defaults 0.1, 1.25 (2 for a 1-hour cache) and 5 (`MASP_OPT_WEIGHT_READ`, `MASP_OPT_WEIGHT_WRITE`, `MASP_OPT_WEIGHT_OUTPUT`). They are used only inside this formula, never shown as a cost. Without approval the floor is half the window alone |

## 17. Implementation notes

Proposed order, each step shippable alone and on all three hosts together:

1. **Fix the usage page** (§12.4) so the period applies to the totals and the per-model rows.
2. **Parts A and F**: detection, the cache model, `usage_condition`, the report and its dashboard panel, `cache_expiring`. Nothing reaches a model (R1). Needs Q4, Q5, I58, I59.
3. **Waiting in turn and the receipt** (§9.4, §9.5): Q11, I55, and the host-cap spikes. The tool-definition change (R3) goes in this release with any other pending definition change.
4. **The hold decision, coalescing and the held-message notice** (§9.2, §9.3, §9.6): Q6, I56, I57.
5. **Working rules, the optimization notice and checkpoint** (§7, §8), as the measured rollout of §14: Q1, Q2, Q3, Q8, I54, I60.
6. **The project board** (§10), only after Q9.

Other notes:

- The adapter and server are upgraded together as usual (LLD 08 §7.2). An older adapter sends no `cache_ttl_s` and never passes `wait_s`; the server's defaults and the existing fixed rules apply to it.
- Host formats are not a contract (LLD 11 §14). The Claude Code parser reads the cache lifetime from the same record it reads token counts from and ignores it when absent.
- `DEPLOY.md` gains the settings of §6, §7, §9, §10 and §14; the root `AGENTS.md` and the directory `AGENTS.md` files gain the new core functions and allowed mutations; `TESTING.md` gains the unit rows and the approved integration rows, in the same change as the code (T7, T8).
- LLD 06 "Cost rules" items 2 and 3 and LLD 11 P3 and §13 Q5 are amended by reference when the corresponding step ships, not before.

## 18. Implementation record (2026-11-17)

Built in one change on all three hosts, in the order of §17 steps 1 to 5. Step 6 (the project board) is not built (Q9 deferred).

**Decisions as taken.** Q1, Q2, Q3, Q4, Q5, Q6, Q8, Q11, Q12 and Q13 as proposed; Q7, Q9 and Q10 as proposed, so nothing was built for them; Q14 as decided by the owner.

**Where the build differs from the text, and why.**

| Text | Built | Why |
|---|---|---|
| §11.2 columns `opt_notices` and `opt_group` | One JSON column `agent_usage_state.opt` (compactions, requests since, the context after compaction, normal growth, regrowth ratios, the T* raise, the level announced, the notice counts, a held notice, the expiring mark), plus `model` and `context_window` | One state object written with the row it belongs to; the rollout group is derived, not stored |
| §14 group "assigned by its Agent id" and stored | `optGroup`: the low bit of SHA-256 of the Agent id | Deterministic and stateless; the same Agent is always in the same group |
| §14 the rollout ends after `MASP_OPT_ROLLOUT_DAYS` | `MASP_OPT_ROLLOUT=half` stays until the owner sets `all` (DEPLOY.md) | Nothing switches the behaviour of every thread without the owner |
| §8.1 window "for that model on that host" learned from host compactions | The largest context any Agent of that host and model had when it reported a compaction, or the window the host stated (Codex) | As specified; Claude Code states no window, so its floor is learned from its own compactions and starts at the default |
| §8.1 pause signals | The held `large_context` notice is sent when no request has arrived for `MASP_OPT_PAUSE_S` (60 s), checked by the timer | The end-of-requests signal covers the end of a turn and of an unattended run; the others need host events MASP does not yet receive |
| §8.1 regrowth reported per host and model in §12.2 | Measured and stored per Agent (it raises that Agent's T*); not yet shown in the report | Left for the report's next revision |
| §9.5 `will_wake` on Claude Code and Codex | When the recipient was seen in the last two minutes (its Stop hook will carry the message) | MainSpace has no direct signal of a turn in progress on those hosts |
| §7.2 and §6 "30 minutes" | `MASP_OPT_REPEAT_S`, default 1800 | So the tests can show "after a compaction it may send again" without waiting half an hour |
| §12.3 `masp usage conditions --since` | `1h`, `6h`, `24h`, `7d`, `all` | As the other usage reads |

**Also changed.** The Agent usage page's totals, models and subagent totals now follow the selected period (the §12.4 prerequisite). `cache_miss` no longer counts a request on another model than the one before it. The notice worker is never given `model_switch` or `cold_resume`. A room message for a member waiting in a read is left to that read, so no hook delivers it as well.

**Verification.** Unit tests for every new core function (TESTING.md). I54–I60 passed on the OpenCode, Claude Code and Codex harnesses on Windows (Codex through `CODEX_BIN` pointing at the installed 0.167 engine, since the harness otherwise picks an older 0.146 engine that MASP refuses). LLD 06 "Cost rules" items 2 and 3 and LLD 11 P3 and §13 Q5 are amended by this document as of this change.

**Review fixes (2026-11-21, before merge).** A code review of PR #9 found four defects, fixed on this branch:

- **Condition counts.** Conditions were counted only over the newest 20 samples. A report can carry up to 500 (for example a first pass over a long transcript), so the §12.1 sums came out low. They are now judged over every sample in the report.
- **Waiting bound.** Two waited reads by one Agent in the same room could run at once (parallel tool calls). The later write replaced the earlier one, so the §9.4 bound was undercounted. Each wait now adds its time to the row as it stands when the wait ends.
- **Held-message notice (§9.6).** The notice counted undelivered messages for any recipient. It now counts them only for a current member, with participation consent, of an open room, the same readability rule a hook applies.
- **Server CLI text.** `masp --help` and `masp service` printed garbled characters (`§`, `…`, `✓`, `✗` re-encoded). The original text is restored.
