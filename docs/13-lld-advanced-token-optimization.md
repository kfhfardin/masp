# MASP Low-Level Design — Advanced Token Optimization: Warm Window and Close-Out

**Document 13** · proposed 2026-11-17, §7 revised the same day from a deeper reading of both hosts · **approved by the owner 2026-11-18 ("start implementing"), implemented in PR #10, unreleased** (§15 records the build), with the proposals of §13 taken as decided. Host mechanisms wait for their spikes (§12.1); each integration test of §12 still needs the owner's approval before it is written (T6).

This document specifies what MainSpace does when work in a session stops: it **keeps the session's prompt cache warm for ten minutes**, and if the user has not returned by then it **closes the session out**: the Agent saves its place and the conversation is compacted while the cache is still warm, so the next run starts small. It depends on LLD 12 (the cache model, the checkpoint convention, the regrowth measure and the optimization report) and builds on dispatch delivery (LLD 06), self-spaces and the recovery digest (LLD 09) and usage metering (LLD 11).

It keeps the rule that MASP records **tokens only, never money**. Dollar figures below are the host's own recorded cost, quoted as evidence, and are not stored or shown by MASP.

## 1. Problem

A prompt cache expires when a session is idle. The next request then writes the whole conversation to the cache again, at the cache-write price instead of the cache-read price. LLD 12 warns about this and avoids waking a cold session, but it does nothing to prevent the expiry itself, and its compaction floor (half the context window) keeps most sessions large when they go cold.

Two different stops need two different answers:

- **A short break.** The user is back in minutes. The cheapest thing is to stop the cache from expiring at all.
- **A long stop.** The user is gone for hours. No cache lasts that long at a sensible cost, so the cheapest thing is to make the conversation small **before** the cache dies. Compacting after it has died costs as much as the rewrite it was meant to avoid, because the compaction itself has to read the whole conversation uncached.

There is one moment that serves both: the last moment the cache is still warm.

## 2. Findings (measured on the owner's machine, 2026-11-17)

OpenCode, 31 days, from the cost and tokens OpenCode recorded for each request. Dated observations, not promises about any host or provider.

**F1. Expiry is a large cost.** There were 1,014 pauses of over 5 minutes inside a session; 904 were followed by a rewrite of the context, costing $3,700 of the month's $32,400. The average context at the pause was about 480k tokens.

**F2. Most pauses are short.**

| Pause | Count | Rewrite cost |
|---|---|---|
| 5 to 10 minutes | 495 | $1,642 |
| 10 to 20 minutes | 205 | $744 |
| 20 to 30 minutes | 69 | $359 |
| 30 to 60 minutes | 106 | $442 |
| 1 to 4 hours | 55 | $168 |
| Over 4 hours | 84 | $345 |

**F3. A keep-alive is cheap against a rewrite.** One request that re-reads the context costs about $0.15 on the Claude models used through OpenCode and about $0.86 on `gpt-6-astra`; a rewrite of the same context costs about $6 and $10.

**F4. A keep-alive does not pay for a long stop.** Keeping a 480k context warm for 8 hours takes about 120 requests, about $24 on the Claude models, against about $6 to let it expire and rewrite. Compacting while warm and rewriting the small context costs about $1.50.

**F5. The ten-minute policy on last month's data.** One keep-alive at about 4.5 minutes of idle, then a close-out at about 9.5 minutes:

| | Count | Cost | Rewrite cost avoided |
|---|---|---|---|
| Keep-alives | 1,015 | $205 | $1,546 (471 returns inside the window) |
| Close-outs (only where the context is at least half the window, §6.2) | 298 | $138 | $1,579 |
| Left alone (context under half the window) | 246 | $0 | $0 |
| **Net** | | | **$2,782 of $3,700 (75%)** |

**F6. Some users return just after ten minutes.** Of the 520 pauses that reached ten idle minutes, the user was back within the next ten in 206 (40%), within twenty in 275 (53%) and within fifty in 381 (73%). Under this design those sessions return to a compacted conversation. This is the cost of a ten-minute window and is why §8 measures it.

**F7. Hosts differ.** OpenCode's plugin can start a turn in an idle session; Codex cannot, and Claude Code can only through one documented hook mode (§7). Claude Code's cache on this machine lasts one hour and Codex's survives an hour in 95% of cases; the models used through OpenCode behaved as five-minute caches; one model's cache lasted about 30 seconds (LLD 12 §2, the unreliable-cache case). Both Claude Code and Codex compact by themselves only near the top of their windows, and both have a documented setting that lowers that point.

**F8. Both hosts have more than the first draft used** (read 2026-11-17: Claude Code 2.1.325 from its published documentation; Codex engine 0.167 from its own command help, its generated app-server protocol and the configuration keys and messages inside the engine binary). Codex has `PreCompact` and `PostCompact` hooks, a `compact_prompt` setting, a **post-turn compaction** threshold (`model_post_turn_compact_threshold_percent`, 0 to 100: the host compacts after a turn has finished once the context is over that share), a `Stop` hook that can ask the model to continue, and an `asyncRewake` field on hooks. Claude Code's `Stop` hook can ask the model to continue once (`decision: "block"`, guarded by `stop_hook_active`, capped at eight in a row), its `asyncRewake` hook is documented to wake an idle session, and `promptCacheTtl: "1h"` gives an API-key user the one-hour cache. Codex's settings are read from the binary and not documented by the host; each is a lead for a spike, not an observed behavior.

## 3. Principles

| # | Principle |
|---|---|
| A1 | **MASP may start a turn for exactly two purposes here**: one keep-alive, and one close-out, per idle period (**owner decision, 2026-11-17, under strict conditions: no broken cache, no added cost, no runaway token growth**). This is a bounded exception to LLD 06 "Cost rules" and LLD 12 O4. Nothing else in MASP gains the right to start a turn. |
| A1a | **Never a net cost.** An action is taken only when its own cost is below what it saves, worked out from the Agent's recorded token counts before it runs (§5.1). MainSpace then checks the outcome from the samples: if, for an Agent's model on a host, the actions of the last 20 idle periods cost more than the rewrites they avoided, both actions stop for that model on that host until the owner turns them back on. |
| A1b | **Never a broken cache.** Both actions are sent only while the cache is warm, and both only append. An action that would land on a cold or unreliable cache is not sent. |
| A1c | **Never growth.** One idle period can add at most one keep-alive per cache lifetime inside the window and one close-out. Neither can trigger another turn, and a turn MASP started never makes a session eligible again. The tokens they add are linear in the number of idle periods, never in the length of the idle time beyond the window. |
| A2 | **Bounded.** At most the keep-alives needed to cover the warm window, then one close-out, then nothing until the user's next prompt. No loop can form: neither action is repeated, and neither can trigger the other again. |
| A3 | **The user always wins.** A user prompt cancels everything pending. A close-out never starts while the user is typing, a permission prompt is open or a turn is running, and stops if the user arrives before the compaction begins. |
| A4 | **Nothing is lost that the Agent chose to keep.** A close-out compacts only after the Agent has saved its task, state and next step to its self-space; the recovery digest returns them in the next context (LLD 09). |
| A5 | **Only where it pays.** No keep-alive or close-out for a small context, a subagent, a session whose model does not cache reliably, or a session whose last turn failed. |
| A6 | **Appended only.** A keep-alive adds one short message and one short reply at the end of the conversation. Nothing already in the conversation changes before the close-out; the close-out's compaction is the host's own. |
| A7 | **Uniform contract, host-limited delivery.** The same plan is computed for every Agent on every host. Where the host cannot start a turn, the user is told at the same moments instead (§7). |
| A7a | **A host mechanism is used only if it passes the owner's condition (owner decision, 2026-11-17): it does not break a cache, does not significantly raise cache writes, and adds tokens only within a budget of 1% of the tokens consumed (§5.2).** Each mechanism of §7 is judged against it in §7.4; one that fails is recorded there as excluded, with the reason. |
| A8 | **Measured.** Every keep-alive and close-out is a marked usage sample, so the report shows exactly what they cost and what followed (§8). |

## 4. Scope

In scope: the idle plan (when to keep alive, when to close out), the keep-alive turn, the close-out turn and compaction on OpenCode, the equivalent notices on Claude Code and Codex, the measurement of both, settings and tests.

Out of scope: keeping a cache warm across hours (F4); changing a provider's cache lifetime (a host setting, not MASP's); handing a task to a new session (LLD 12 §16 Q10); token budgets; prices.

## 5. The idle plan

A pure function in `@masp/adapter-core`, `idlePlan(agent, cache, now, settings)` (core), identical for every host. Inputs: when the Agent's last request finished and how its last turn ended (the adapter knows both), and its cache model from MainSpace (LLD 12 §9.1: `ttl_s`, `cold_cost`, and whether its cache is reliable).

```
idle begins            the turn ended normally and no user prompt followed
keep-alive at          last request + ttl_s − margin, repeated while inside the warm window
close-out at           idle begin + warm window, or ttl_s − margin after the last request if that is later
cancelled by           a user prompt, a new turn for any reason, the session ending
```

| Setting | Default | Meaning |
|---|---|---|
| `MASP_WARM_WINDOW_S` | 600 | How long after work stops the cache is kept warm (**owner decision, 2026-11-17: ten minutes**) |
| `MASP_KEEPALIVE_MARGIN_S` | 30 | How long before expiry a keep-alive is sent |
| `MASP_IDLE_MIN_CONTEXT` | 100,000 | Below this context neither action is taken (A5) |
| `MASP_CLOSEOUT` | on | `off` keeps the warm window and drops the close-out |
| `MASP_ADDED_BUDGET_PCT` | 1 | The most that MASP's own actions may add, as a share of the tokens the Agent has consumed (§5.2; **owner decision, 2026-11-17**) |
| `MASP_KEEPALIVE` | on | `off` drops keep-alives; the close-out then happens at the last warm moment of the Agent's own cache |
| `MASP_CHECKPOINT` | on | `off` drops the Claude Code and Codex `Stop` checkpoint (§7.2) |

Worked for a five-minute cache: the last request is at 0:00; one keep-alive at 4:30 keeps the cache warm to 9:30; the close-out starts at 9:30, inside the window and still warm. So a ten-minute window costs **one keep-alive and one close-out**.

Worked for a one-hour cache: no keep-alive is needed. Waiting costs nothing while the cache is warm, so the close-out is at 59:30, not at ten minutes (§13 Q4).

### 5.1 The cost check (A1a)

With `C` the Agent's context, `r`, `w` and `o` the weights of LLD 12 §8.1 (or the host's own recorded cost per class where the host records one, as OpenCode does), and `p` the share of this Agent's past idle periods in which the user returned inside the window:

- A keep-alive costs about `r × C`. It is sent only if `p × (w − r) × C` is larger, that is, only if returns inside the window are frequent enough for this Agent. Until an Agent has 10 idle periods of its own, the host-wide share is used.
- A close-out costs about `r × C + o × S` and saves `(w − r) × (C − C0)` on the next request. It runs only if that saving is larger and the context is at least half the window (§6.2).

Both are exact arithmetic on recorded token counts; nothing is estimated from text.

### 5.2 The added-token budget (A7a)

**Everything MASP adds on top of an Agent's own work stays within 1% of the tokens that Agent has consumed (owner decision, 2026-11-17).** "Added" means every token of a request MASP caused: keep-alives and close-outs (§6), `Stop` checkpoints (§7.2), and the keep-instructions given to a compaction. "Consumed" means every token of every request the Agent's usage samples record (LLD 11), MASP's own included.

- **Before each action.** The adapter sends an action only if the tokens added so far, plus this action's expected tokens (its cached read of the context, plus the short message and reply), stay within `MASP_ADDED_BUDGET_PCT` of the Agent's consumed tokens. If not, the action is skipped and recorded as `skipped`, reason `budget`. The budget applies alongside the cost check of §5.1, never instead of it: an action must both pay for itself and fit the budget.
- **After the fact.** From the `keepalive` and `closeout` samples (§8), the report shows each Agent's and each host's added share over the last 7 days. If a host's share passes the budget, MainSpace stops the action types on that host whose saving was lowest, until the share is back under, and tells the owner.
- **What it means in practice.** A cached read of a 480k context is about 480k tokens, so on its own a session must have consumed about 48M tokens before one action fits. This is deliberate: an action pays off only in a long session with a large context, and the budget keeps MASP's actions out of short sessions, where they cannot. Whether the F5 policy fits 1% on the owner's data is to be measured in tokens before the build; F5 gives only the host's recorded cost.

Not eligible (A5): a subagent; a context under `MASP_IDLE_MIN_CONTEXT`; a last turn that ended in an error or was aborted by the user; a turn MASP itself started; a model whose cache is flagged unreliable by LLD 12, because neither action can land on a warm cache there.

## 6. The two turns (OpenCode)

Both are started the way the OpenCode adapter already delivers a dispatch to an idle session (`opencode.synthetic`), with fixed wording, identical wherever a host can run them.

### 6.1 Keep-alive

```
[MASP keep-alive] Your user has stepped away. This message only keeps this session's
cache warm. Do nothing and reply with the single word: ok
```

One request: the whole conversation is read from the cache, and about 40 tokens (this message and the reply) are appended. The adapter aborts the turn if the model starts a tool call instead of replying, and counts that keep-alive as failed; a failed keep-alive is not retried.

Whether OpenCode offers a way to send a request whose result is not appended to the conversation is to be checked by spike; if it does, that is used instead and nothing is appended.

### 6.2 Close-out

Two steps, in one turn and then one host action:

1. **Checkpoint.**

```
[MASP close-out] Your user has been away for ten minutes and this session will be compacted
so the next run starts small. Save your current task, state and next step to your private
memory now (subspace "self": fields task, state, next; decisions as notes). Do not start
new work. Reply with the single word: saved
```

   The Agent's calls are the existing `masp_field_set` and `masp_subspace_say` on its own self-space; no confirmation form is involved (LLD 09). If the reply is not `saved`, or the turn fails, the close-out stops and nothing is compacted (A4).

2. **Compact.** The adapter asks the host to compact the session. On OpenCode this needs a host API for compaction, **to be verified by spike** (§13 Q5). The adapter reports `compacted: true` as it does for any compaction, so the next context carries the recovery digest once (LLD 09).

**A close-out compacts only when the context is at least half the model's window (owner decision, 2026-11-17).** This is LLD 12's floor, unchanged: below it the session is left exactly as it is. The warm window still applies to such a session; when the window ends its cache is simply allowed to expire, and the next request rewrites it. On last month's data 298 of 544 idle periods that outlasted the window were above the floor (F5).

### 6.3 What stops either turn (A3)

- A user prompt at any time before the compaction begins: pending timers are cancelled, a running keep-alive or checkpoint turn is aborted, and the user's prompt runs on the still-warm, uncompacted conversation.
- A pending permission or confirmation prompt, or a running turn: the action is skipped, not queued.
- The session is no longer idle for any other reason.

Once the host has begun compacting, it runs to completion; the user's prompt then starts on the compacted context with the recovery digest.

## 7. Claude Code and Codex

MASP cannot reach the running conversation of a Claude Code or Codex session the way the OpenCode plugin can. But both hosts have their own compaction, cache and hook mechanisms, and those reach the outcomes of §6 with **no MASP-started turn**. So on these two hosts the design works through the host's own mechanisms, set once at install with the owner's approval, and adds MASP's part only where the host has none. Every mechanism is judged against the owner's condition (A7a) in §7.4; only those that pass are in the plan.

Sources, read 2026-11-17: Claude Code 2.1.325 against its published documentation (hooks, settings, environment variables, prompt caching, headless use); Codex engine 0.167 against its command help, the app-server protocol it generates (`codex app-server generate-json-schema`), the configuration keys and messages in the engine binary, and the owner's own session records. Codex documents few of these; **every host mechanism named here is to be confirmed by the spikes of §12.1 before anything is built on it**.

### 7.1 What each host offers

| | Claude Code (2.1.325) | Codex (engine 0.167) |
|---|---|---|
| Cache lifetime, main conversation | 1 hour on a subscription, 5 minutes on an API key or cloud provider unless `promptCacheTtl` is `"1h"`; subagents 5 minutes (`subagentPromptCacheTtl`) | Measured here: under 1% missed up to 5 minutes, 3% to 5% up to an hour, 15% at 1 to 4 hours, 100% after 4 hours |
| Compaction near the top of the window | Observed at 353k to 968k of a window near 967k | Observed at 443k to 465k of a 475k window, about 95% |
| Lowering that threshold | `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE`, 1 to 100, can only lower; may fire mid-work | `model_auto_compact_token_limit`, a token count; may fire mid-work |
| **Compaction at a pause** | None | **`model_post_turn_compact_threshold_percent`** (0 to 100): after a turn has finished, the host compacts if the context is over that share. A failed post-turn compaction keeps the completed turn (the binary's message: "Post-turn compaction failed; preserving the completed turn") |
| Compaction when idle | `idleCompaction` (default on, 2.1.290 and later): about an hour after the last request on the 1-hour cache, when the context is at least `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS` (default 200,000, never below 100,000). It reaches hooks as `PreCompact` with trigger `auto`. **Not yet observed** here: this machine's 52 compactions are `auto` (43) or `refusal` (9) | None |
| **Steering the summary** | `PreCompact` hook: its stdout, up to 10,000 characters, becomes instructions for the summary; exit 2 or `decision: "block"` blocks compaction | **`PreCompact` hook** (its output shape `PreCompactCommandOutputWire` exists; fields to be read by spike) and **`compact_prompt`** in `config.toml` |
| After a compaction | `PostCompact`, `SessionStart` with source `compact` | **`PostCompact`** |
| **Continuing at the end of a turn** | `Stop` hook with `decision: "block"` and a `reason`; `stop_hook_active` marks a continuation; at most eight in a row | **`Stop` hook** continuation (the binary: "Stop hook requested continuation without a prompt; ignoring the block") |
| Knowing a resume will be cold | `SessionStart` on `resume` or `fork` carries `seconds_since_last_response`, `context_tokens`, `prompt_cache_likely_expired` (2.1.251 and later); `systemMessage` shows the user a line without adding to the model's context | Not in the hook input; MainSpace's cache model (LLD 12 §9.1) |
| The context window | Not in the transcript; the largest context seen before a host compaction (LLD 12 §8.1) | Recorded in the session log (`model_context_window`) |
| Starting a turn in an idle session | `asyncRewake: true` on a command hook: it runs in the background and, on exit code 2, "wakes Claude immediately even when the session is idle". Subject to `timeout` (default 600 s, no documented maximum) | `asyncRewake` is accepted on a hook (whether it wakes an idle session is unknown); `codex queue --thread … --resume` and the app-server's `turn/start` and `thread/compact/start` reach only an app-server that has the thread loaded |

### 7.2 The plan for each

**Claude Code**

1. **Saving the Agent's place, at no cost.** A `PreCompact` hook prints the keep-instructions: keep the Agent's current task, state and next step, as saved in its self-space, verbatim in the summary. It adds a few hundred characters to a compaction that is happening anyway and covers every compaction: automatic, idle or typed by the user. MASP already reports the compaction and gives the recovery digest afterwards (LLD 09).
2. **Close-out before a long stop, by the host.** Claude Code's idle compaction is the close-out, at about the last warm moment of the 1-hour cache, which is what §13 Q4 proposes. The installer sets `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS` to half the window (A7a: this raises the host's 200,000 default for a large window, so the host compacts less, never more).
3. **Half-window compaction while working, by the host.** The installer sets `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` in the `env` block so the host compacts no later than the chosen share (Q8). Claude Code has no post-turn compaction, so this one can fire mid-work.
4. **A checkpoint by the Agent, only where it pays.** A `Stop` hook may continue the turn once with the checkpoint wording of §6.2 when all of these hold: the context is within 5% of the threshold of step 3, so the next request is likely to compact; the Agent's `task`, `state` and `next` have not been set since its last compaction; the cost check shows that this Agent's regrowth after compactions it entered unsaved is larger than one cached read of its context (§5.1, A1a); and the read fits the added-token budget (§5.2). Otherwise step 1 alone stands. It runs while the turn is live, so the cache is warm; it is at most one per compaction.
5. **A cold resume.** When `SessionStart` reports a resume with `prompt_cache_likely_expired` and a context at least half the window, the adapter shows the user one line through `systemMessage` ("this session is 480k tokens and cold; `/compact` first if you do not need the detail"). Nothing reaches the model.

**Codex**

1. **Close-out at a pause, by the host.** The installer sets `model_post_turn_compact_threshold_percent` to the larger of 50 and the host-wide T* of LLD 12 §8.1 as a share of the window. The host then compacts **after a turn has finished**, while the cache is warm, once the context is over that share: LLD 12's floor carried out at the pause it wants, never mid-work. `model_auto_compact_token_limit` is left at the host's default as the mid-work backstop.
2. **Saving the Agent's place, at no cost.** A `PreCompact` hook gives the same keep-instructions as on Claude Code, if the spike shows Codex takes them from the hook. Otherwise `compact_prompt` is set to Codex's own compaction prompt with the MASP paragraph added, never replaced. MASP already observes the compaction and gives the recovery digest.
3. **A checkpoint by the Agent, only where it pays.** The same `Stop` rule as Claude Code step 4, keyed on the post-turn threshold: when the turn about to end will be followed by a post-turn compaction and the self-space is stale, the hook continues the turn once to save; the compaction then follows on the same warm cache. At most one per compaction, only under the cost check and within the added-token budget (§5.2).
4. **No keep-alive.** Codex's cache survives a ten-minute break and usually an hour (§7.1).
5. **Notice for a long stop.** Only where step 1 has not already compacted (the context is under the threshold or the spike shows post-turn compaction does not run), the watcher shows the local notice at the plan's close-out moment. It decides nothing.

### 7.3 Same contract, three deliveries

| Outcome | OpenCode | Claude Code | Codex |
|---|---|---|---|
| Nothing compacts below half the window | MASP's close-out rule (§6.2) | Host settings at half the window | Host settings at half the window |
| Cache kept warm through a short break | MASP keep-alive | Host (1-hour cache) | Host (long-lived cache) |
| Compaction at a pause, warm | MASP close-out | Host idle compaction (at about an hour) | **Host post-turn compaction** |
| Compaction while working | LLD 12 notice at a pause | Host, at the threshold, can be mid-work | Host default near the top, as a backstop |
| The Agent's place survives the compaction | Checkpoint turn, then recovery digest | `PreCompact` instructions, `Stop` checkpoint where it pays, recovery digest | `PreCompact` or `compact_prompt` instructions, `Stop` checkpoint where it pays, recovery digest |
| Turns MASP starts | Keep-alive and close-out (A1) | None | None |

Editing a host's settings is something the installer already does for hooks and the MCP entry (LLD 08), inside a marked MASP-managed block and with a backup. These values are added to that block, shown in `setup --plan` before anything is written, and removed by uninstall. They apply to every session of that host on the machine, not only to Agents MASP watches; that is part of what the owner approves in Q8.

### 7.4 Each mechanism against the owner's condition (A7a)

| Mechanism | Breaks a cache? | Adds tokens? (budget 1%, §5.2) | Adds cache writes? | Decision |
|---|---|---|---|---|
| `PreCompact` / `compact_prompt` keep-instructions | No: runs inside a compaction already happening | A few hundred tokens of instructions in that compaction | No | **Included** (both hosts) |
| Codex post-turn compaction at max(50%, T*) | No: runs at the end of a turn, on the warm cache | No: the compaction's one cached read and summary are paid back by every later request reading a smaller context, which is what T* means (LLD 12 §8.1) | One small write of the compacted context, instead of growth toward a near-full mid-work compaction | **Included** |
| Claude Code idle compaction at half the window | No: runs before the 1-hour cache expires | No: replaces a full rewrite on a cold return with a small one | Fewer: a small write in place of a full rewrite; and half the window is above the host's default minimum, so fewer idle compactions | **Included** |
| Lowered mid-work thresholds (`CLAUDE_AUTOCOMPACT_PCT_OVERRIDE`) | No: mid-turn, warm | No at or above T* | One small write per extra compaction | **Included at max(50%, T*)**; the mid-work timing is Q8 |
| `Stop` checkpoint | No: inside a live turn | Yes: one cached read of the context per use, counted against the budget | No | **Included** under the cost check and within the budget: at most one per compaction, only when regrowth shows it pays; otherwise the free keep-instructions stand alone |
| `SessionStart` cold-resume line, Codex watcher notice | No | No: shown to the user only | No | **Included** |
| `promptCacheTtl: "1h"` for an API-key Claude Code user | No | No | **Yes**: every cache write is weighted 2× base instead of 1.25× (60% heavier), whether or not a break follows | **Excluded by default**; the report shows when it would pay (Q10) |
| `asyncRewake` keep-alive or checkpoint turn, either host | No, if timed while warm | Yes: a full cached read per turn; it could fit the budget in a long session, but on Claude Code it also holds a hook process for up to an hour | No | **Excluded, as redundant rather than over budget**: the keep-instructions, the `Stop` checkpoint and the host's own compactions reach the same outcomes for fewer tokens (Q9) |
| Codex `queue --resume`, app-server `turn/start`, `thread/compact/start` | **Yes, risk**: the TUI and the desktop app each run their own app-server; loading the same thread in a second one would fork the conversation and its cache | Yes | Yes | **Excluded** |

> **Amended by LLD 16 (§7.10, §14 S10; proposed, not built):** The exclusion is revisited for one case: `turn/start` through the app-server that already holds the thread (the desktop's own, never a second one), to wake an idle Codex thread for what its Port leaves. It is used only if that design's spike S10 shows the thread is not forked and its cache is kept. `queue --resume` and a second app-server stay excluded.

## 8. Measuring it

`UsageSample.kind` (LLD 11 §5.1) gains two values, `keepalive` and `closeout`, set by the adapter for the requests of those turns. With them the optimization report (LLD 12 §12) shows, per Agent, host and model:

| Figure | What it answers |
|---|---|
| Keep-alives: count and tokens | What the warm window cost |
| Keep-alives followed by a user request inside the cache lifetime | How many actually saved a rewrite |
| Close-outs: count and tokens | What closing out cost |
| Context before and after each close-out | What the next run started from |
| **Early returns**: close-outs followed by a user request within 10, 20 and 60 minutes | How often the window was too short (F6) |
| **Regrowth after a close-out** (LLD 12 §8.1) | Whether the Agent had to re-read what was compacted away |

Early returns with high regrowth are the signal that the ten-minute window is costing work for this owner; the window is then lengthened (a setting), not the mechanism changed. Whether MainSpace may adjust the window itself from these figures is §13 Q6.

## 9. Data design

- **Wire** (`@masp/shared`): `UsageSample.kind` gains `keepalive`, `closeout` and `checkpoint`. No new tool; the catalog stays at 22.
- **Server**: `POST /v1/agents/{id}/idle` (adapter only) records an idle action for the ledger: `{ action: "keepalive" | "closeout" | "checkpoint", outcome: "done" | "skipped" | "aborted" | "failed", reason? }`. It writes one ledger event, `agent.kept_warm`, `agent.closed_out` or `agent.checkpointed`, with the outcome and no content. No new table: the counts come from the usage samples and the ledger.
- **Adapter state**: the pending plan (timers) lives in the long-lived OpenCode plugin's memory and is rebuilt from the session's last activity on restart; the watcher keeps the notice mark in the store, as for other notices.
- **Optimization report**: three more rows per Agent in `usage_condition` (`keepalive`, `closeout`, `checkpoint`), additive counters as in LLD 12 §11.2.

> **Amended by LLD 15 (§6.1; built on the LLD 15 branch, not released):** "The catalog stays at 22" no longer holds: it becomes 25 tools with `masp_tool_find`, `masp_tool_call` and `masp_tool_share`.

Allowed mutations: unchanged from LLD 12 (additive counters). Nothing is deleted. A compaction is the host's operation on the host's own conversation; MASP's domain records are untouched by it.

## 10. Effect on conversations and caches

| # | Path | What reaches the model | Cache effect |
|---|---|---|---|
| W1 | The idle plan, the server record, the report | Nothing | None |
| W2 | Keep-alive | About 40 tokens appended; one request | The whole conversation is read from the cache and its lifetime is renewed. This is the purpose |
| W3 | Close-out checkpoint | One message, the Agent's self-space calls and a one-word reply; one or two requests | Read from the warm cache |
| W4 | Close-out compaction | The host's compaction request | One warm read of the conversation; the conversation is replaced by the host's summary; the next request writes the small context |
| W5 | Notices on Claude Code and Codex | Nothing | None |
| W6 | `PreCompact` / `compact_prompt` keep-instructions | A few hundred characters of instructions to the host's own compaction | None beyond the compaction itself |
| W7 | Codex post-turn compaction, Claude Code idle compaction (host settings) | The host's compaction request, at a turn end or before the cache expires | One warm read; the next request writes the small context |
| W8 | `Stop` checkpoint (under the cost check and the budget only) | One continuation message, the Agent's self-space calls and a short reply, inside a live turn | Read from the warm cache |

LLD 11's I51 and LLD 12's cache tests must keep passing with `MASP_KEEPALIVE=off` and `MASP_CLOSEOUT=off`, which must restore today's behavior exactly.

## 11. Risks and how the design answers them

| Risk | Answer |
|---|---|
| The user returns at eleven minutes to a compacted session (F6) | The Agent's saved task, state and next step come back in the recovery digest; early returns and regrowth are measured (§8); the window is a setting |
| The model does real work on a keep-alive | Fixed wording; the adapter aborts a keep-alive that starts a tool call |
| The Agent does not save before the compaction | The close-out stops unless the reply is `saved` (A4) |
| A keep-alive or close-out on a model with a broken cache costs a full-price read | Not eligible (A5), from LLD 12's unreliable-cache flag |
| MASP-started turns grow without bound | A2: one keep-alive per expiry inside the window, one close-out, then nothing until a user prompt |
| The compaction lowers the quality of the next run | Same exposure as any compaction; LLD 12 §14's owner judgement and the regrowth figure cover it |
| A turn started with nobody watching does something unsafe | Both prompts forbid new work; the keep-alive is aborted on any tool call; the checkpoint may call only the Agent's own self-space tools, and the adapter aborts it on any other tool call |

## 12. Verification

Unit tests (T2, no approval needed, listed in `TESTING.md` when written):

| Core function | Target |
|---|---|
| `idlePlan` (`adapter-core`, pure) | Five-minute and one-hour lifetimes, the window, every not-eligible case, cancellation, both switches off |
| `withinBudget` (`adapter-core`, pure) | An action fits the 1% added-token budget (§5.2) or is skipped with reason `budget`; the budget counts keep-alives, close-outs and `Stop` checkpoints together |
| `closeOutSteps` (OpenCode adapter) | Checkpoint then compaction; stops on a reply other than `saved`, on a foreign tool call, on a user prompt before compaction |
| `planIdleNotices` (adapter `notify/`) | One notice per idle period on hosts that cannot start a turn; metadata only |

Integration tests. **Each needs the owner's approval before its file is written (T6)**; none is approved by this document.

| ID | Exercises | Proves |
|---|---|---|
| I62 | OpenCode harness, shortened timers: a session goes idle with a large context | Exactly one keep-alive is sent before the cache lifetime ends; the model request is the previous request plus one appended message; a second idle period after a user prompt gets its own; a small context, a subagent and a failed last turn get none |
| I63 | OpenCode harness: the window passes with no user prompt | The checkpoint turn runs, the self-space holds `task`, `state` and `next`, the session is compacted, and the next context carries the recovery digest once; with a reply other than `saved` nothing is compacted |
| I64 | OpenCode harness: a user prompt arrives during the keep-alive, during the checkpoint, and after compaction has begun | The first two are aborted and the prompt runs on the uncompacted conversation; the third completes and the prompt runs on the compacted one |
| I65 | Claude Code and Codex harnesses | No turn is started by MASP; the installer's plan lists the host compaction settings (§7.2) and writes them only inside the MASP-managed block, and uninstall removes them; on both hosts the built hook answers `PreCompact` with the keep-instructions and nothing else; the `Stop` checkpoint continues a turn at most once per compaction and never when the cost check fails or the self-space is current; a resume reported as cold above half the window produces one user notice and no model context; on Codex the watcher's notice appears only where no post-turn compaction has run |
| I66 | Server: samples of kind `keepalive` and `closeout`, and `POST …/idle` | They are counted apart in the report, early returns and regrowth are computed, the ledger has one event per action, and an Agent's credential is refused |

### 12.1 Spikes before the build (§7)

Each runs a real model session under a separate host data directory (a throwaway `CODEX_HOME`, a separate Claude Code config directory), never in the owner's sessions. Each spends a few thousand tokens and needs the owner's go-ahead.

| # | Host | Question |
|---|---|---|
| S1 | Codex | Does `model_post_turn_compact_threshold_percent` compact after a finished turn, on a warm cache, and how is it recorded in the session log? |
| S2 | Codex | What does `PreCompact` receive, does its output steer the summary, and can it block? What is the default prompt that `compact_prompt` would extend? |
| S3 | Both | Does a `Stop` block continue the turn exactly once, and does the order on Codex put the `Stop` hook before the post-turn compaction? |
| S4 | Claude Code | Is idle compaction observed at about an hour with the minimum set to half the window, and what trigger does the transcript record? |
| S5 | Both | Only to close Q9: does `asyncRewake` wake a fully idle session, and does a timeout near 3,600 s hold? |

Manual acceptance (M-numbered, to be assigned): on OpenCode, stop work in a session of over 300k tokens; confirm one keep-alive, then the close-out, then that the next prompt hours later starts from a small context and the Agent continues its task from its saved state without being told what it was doing.

## 13. Decisions for the owner

| # | Question | Proposal |
|---|---|---|
| Q1 | **Decided (owner, 2026-11-17):** MASP may start a turn in an idle session for a keep-alive and for a close-out, strictly on condition that no cache is broken, no cost is added and no token growth can run away | Recorded as A1 to A1c and the cost check of §5.1. Amends LLD 06 "Cost rules" and LLD 12 O4 for these two purposes only |
| Q2 | **Decided (owner, 2026-11-17):** the warm window is ten minutes, then the session is closed out | Recorded as `MASP_WARM_WINDOW_S` = 600. F6 (40% of users who reach ten minutes are back within the next ten) is the known cost |
| Q3 | **Decided (owner, 2026-11-17):** a close-out compacts only when the context is at least half the model's window; otherwise the session is left as it is | Recorded in §6.2. No exemption from LLD 12's floor |
| Q4 | For a cache that lasts longer than the window (Claude Code, one hour), close out at ten minutes or at the last warm moment? | The last warm moment. Waiting is free while the cache is warm |
| Q5 | May the OpenCode adapter compact a session? | Yes if the host offers a supported API; spike first. Without one, OpenCode gets the checkpoint turn and a notice asking the user to compact |
| Q6 | May MainSpace lengthen or shorten the window by itself from the early-return and regrowth figures? | Not in this design. It reports them; the owner changes the setting |
| Q7 | Keep-alive and close-out for a model whose cache is unreliable | Neither. The owner is told which model it is (LLD 12) |
| Q8 | **Revisited for Codex (owner, 2026-11-19): yes, the post-turn share only** (§15). For Claude Code the 2026-11-18 decision stands. **Decided (owner, 2026-11-18): no.** The installer changes none of the hosts' own compaction settings; revisit if needed. Codex's post-turn threshold is one percentage for every thread on the machine and every model, and Claude Code's idle-compaction minimum one token count for windows from 200k to 1M; the host defaults stand, and the `Stop` checkpoint saves the Agent's place before whichever compaction the host makes. The original question: may the installer set the hosts' own compaction settings (§7.2): `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` and `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS` in Claude Code's settings; `model_post_turn_compact_threshold_percent` and, if S2 needs it, `compact_prompt` in Codex's `config.toml`? They apply to every session of that host on the machine. At what share? | Yes, in the MASP-managed block, shown in the plan first. The larger of 50% and T*. On Codex this compacts only at a pause; on Claude Code it can be mid-work, so raise Claude Code's share if the regrowth figure shows mid-work compactions costing work |
| Q9 | Use `asyncRewake` on either host for a keep-alive or a checkpoint turn in an idle session? | No (§7.4): it adds a cached read per turn, and the keep-instructions with the host's own compactions reach the same outcomes at no cost. S5 records whether it would work, for LLD 06 "Part 3" |
| Q10 | Set `promptCacheTtl: "1h"` for a Claude Code user on an API key? | Not by default (§7.4): it makes every cache write 60% heavier. The report shows, per host, the share of 5-to-60-minute pauses followed by a rewrite; the owner turns it on where that figure pays for it |
| Q11 | May a `Stop` hook continue an Agent's turn once to checkpoint before a compaction (§7.2)? | Yes, only under the cost check and within the added-token budget, at most once per compaction, never when the self-space is current |
| Q12 | **Amended (owner, 2026-11-19): the close-out is exempt** when it passes its cost check (§15). **Decided (owner, 2026-11-17):** MASP's own actions may add tokens only within 1% of the tokens consumed | Recorded as A7a and §5.2 (`MASP_ADDED_BUDGET_PCT` = 1), applied per Agent before each action and per host over 7 days. Applies to OpenCode's keep-alive and close-out as well as the Claude Code and Codex mechanisms |

## 14. Implementation notes

- Requires LLD 12 steps 2 (the cache model and report) and 5 (the checkpoint convention) to be in place first.
- A `Stop` continuation (§7.2) extends a turn the user started; it is not a MASP-started turn under A1, but it is bounded the same way (A1c) and counted as a `checkpoint` sample.
- Order: the spikes of §6.1, §6.2 and §12.1; `idlePlan` and the sample kinds; the keep-alive; the close-out; the notices; the report rows. Each ships on all three hosts together, with the host limits of §7.
- The OpenCode adapter already tracks session status and starts synthetic turns (LLD 06); both turns reuse that path and its abort handling.
- `DEPLOY.md` gains the settings of §5; the root and directory `AGENTS.md` files gain the new core functions; `TESTING.md` gains the unit rows and the approved integration rows, in the same change as the code (T7, T8). LLD 06 "Cost rules" and LLD 12 O4 are amended by reference when this ships, not before.

## 15. Implementation record (2026-11-18 to 2026-11-21)

**Built** on `feat/lld-13-warm-window` (on top of LLD 12, PR #9):

- Wire: `SampleKind` with `keepalive` and `closeout`; conditions `keepalive`, `closeout`, `pause_return`, `pause_late`; `AgentIdle`, `IdleSettings`, `IdleAction`.
- MainSpace: the settings of §5 and §5.2; `GET /v1/agents/{id}/idle` (the owner, or the adapter credential of the Agent's host) and `POST /v1/agents/{id}/idle` (that adapter only), with the ledger events `agent.kept_warm` and `agent.closed_out`. MASP's own requests are counted in the totals and as `keepalive`/`closeout` conditions, renew the cache model, and are kept out of the LLD 12 rules. No schema change.
- `idlePlan` in `@masp/adapter-core`, with the cost check and the budget, and the fixed wording of both turns and of the keep-instructions.
- OpenCode: `IdleController` runs the plan: keep-alive and checkpoint through `session.synthetic`, compaction through `session.compact` (Q5: the host offers it, `@opencode/plugin` 2.2.0), `session.interrupt` when the user overtakes a MASP turn or it calls a tool it may not. Its requests are marked `keepalive`/`closeout`.
- Claude Code: `PreCompact` (now a synchronous hook) prints the keep-instructions for a MASP Agent; `SessionStart` on a resume the host reports as cold at or above the Agent's floor adds one `systemMessage` line for the user.

**Where the build differs from the text so far**

- **The returns share `p`** is measured from recorded requests, not from idle actions: every own request after a pause of at least the cache lifetime less the margin is counted as a return inside the window (`pause_return`) or after it (`pause_late`).
- **The keep-alive / close-out boundary.** On a five-minute cache, the close-out comes at the second warm deadline (9:00), not at 9:30: a deadline whose renewal would outlast the window is used for the close-out instead of one more keep-alive.
- **The close-out's cost** in the plan is two cached reads of the context (checkpoint and compaction) plus the summary; only the checkpoint's requests are recorded as `closeout`, since the host records its compaction as `compaction`.
- **Eligibility after a close-out** uses the newest request's kind from MainSpace (`last_kind`): after a compaction or a MASP request no plan starts until the Agent's own next request.
- **A checkpoint's tools** are allowed by name (`masp_field_set`, `masp_subspace_say`); the event does not carry the input, so the room is not checked. OpenCode 2.2.0 offers plugin tools only through Code Mode (the model calls `execute` with code such as `await tools.masp.masp_field_set({…})`, observed in I63), so an `execute` call is judged by its complete input (`session.tool.input.ended`): allowed only when the code calls nothing but those two tools.
- **"Saved" is checked, not taken on trust (A4).** Before compacting, the plugin reads the Agent's self-space and requires `task`, `state` and `next` to have been written during the checkpoint. I63 showed why: a model can reply `saved` after its saves failed.
- **When the idle period starts.** OpenCode 2.2.0 sends no `session.idle` after a turn (I62); the plan starts at the turn's end (`session.execution.succeeded`, `.failed` or `.interrupted`), after the turn's usage has been reported, so the plan reads the context that turn left.
- **A plugin restart** drops a pending plan instead of rebuilding it; the next idle period plans again. The safe direction.
- **The keep-alive uses `session.synthetic`**, which appends. OpenCode also has `session.generate` (a request on the session's context that appends nothing); whether it reads the same cache, and whether its tokens are recorded, is a spike before it replaces the synthetic keep-alive.

**The `Stop` checkpoint on Claude Code and Codex (after S1–S4; owner decision Q8, 2026-11-18)**

- `checkpointStep` in `@masp/adapter-core`, the same on both hosts. A turn ending with the newest request's context at 85% or more of the window (the one the host states, as Codex does, else MainSpace's) is continued once with `CHECKPOINT_TEXT` (§6.2 wording, marked `[MASP checkpoint]`), when no dispatch continues it. The follow-up `Stop` checks the saves (`savedSince`, the same check as the OpenCode close-out) and records `agent.checkpointed` done, failed (`not_saved`), aborted (`interrupted`) or skipped (`budget`). At most one per compaction (the mark clears on `SessionStart` with source `compact`).
- **No host setting is changed** (Q8): neither Codex's post-turn threshold nor Claude Code's auto-compaction or idle-compaction minimum. The host compacts when it always does; the save is already there. So Codex step 1 and Claude Code steps 2 and 3 of §7.2 are not built, and the checkpoint is keyed on the host's own compaction point (Codex about 95%, Claude Code near the top), not on a MASP threshold.
- **Codex takes no summary instructions** (S2): `PreCompact` output and `compact_prompt` are both ignored, so Codex step 2 is dropped. The checkpoint and the recovery digest carry the Agent's place.
- **The cost check is the budget alone.** §7.2 step 4 asks also that this Agent's regrowth after unsaved compactions exceed one cached read; MainSpace does not record that figure yet, so only the 1% budget (two cached reads of the context) gates the checkpoint, plus the 85% share and the once-per-compaction rule.
- **"Current" is ten minutes.** The self-space counts as current, and no checkpoint is made, when `task`, `state` and `next` were all set in the last ten minutes.
- **Its requests are recorded as `checkpoint`** (a new sample kind and condition, counted in the added tokens): Claude Code records the continuation as a `Stop hook feedback` user record, Codex as a `<hook_prompt>` user message (S3); the requests after the checkpoint's, up to the next user message, are its own. The `Stop` that blocks does not read usage, so the next one reads the continuation and its requests together.

**The long-stop notice (Codex step 5, 2026-11-18)**

- Built in MainSpace, not as `planIdleNotices` in the watcher: the sweep that raises `cache_expiring` already holds each Agent's last request, context, floor and cache lifetime, and the watcher already shows every usage warning as a local notice, so the long stop is one more warning rule, `long_stop` (`longStopDue`), with no per-Agent polling by the watcher.
- The same rule on every host: once per idle period, when work stopped for longer than the warm window after the Agent's own turn (not a compaction, nothing MASP caused after it), at or above the compaction floor, on a cache shorter than 30 minutes (a longer one gets `cache_expiring` before it expires). In practice Codex always (it records no cache lifetime and has no close-out or idle compaction), OpenCode only when its close-out did not run, Claude Code only on a five-minute cache. Owner channels only; it reaches no model and decides nothing. Off with `MASP_USAGE_WARNINGS=off`, as every usage warning.
- Integration test I67 (approved 2026-11-18) passes: one `long_stop` warning and notice per idle period, in tokens only, nothing reaching the Agent, none after a compaction or on a one-hour cache.

**The close-out is not held to the budget (owner decision, 2026-11-19; amends §5.2 and Q12)**

- **Why.** §5.2 says the budget "keeps MASP's actions out of short sessions, where they cannot" pay. For a close-out that is wrong: it pays most in a young session that is growing fast. Observed: an OpenCode session reached 210k in 42 minutes, paused 70 minutes, resumed cold and reached 460k; each close-out was skipped with reason `budget` (two reads of 210k against 9M consumed is 4.6%), a 460k keep-alive later fitted, and the owner received a notice in place of a compaction. Compacted at the pause, the next 97 requests would have read about 15M tokens, not about 32M (an estimate from the recorded growth).
- **What.** `idlePlan` no longer applies `withinBudget` to a close-out. The cost check of §5.1 and the half-window floor still decide it. Keep-alives and `Stop` checkpoints stay within the budget, and a close-out's tokens are still counted as added, so they use up budget the others would have had.
- **The long-stop notice** is measured from the Agent's own last turn, so it still comes when a keep-alive was sent and no close-out followed.

**Codex post-turn compaction (2026-11-19, Q8 revisited for Codex)**

- **Why.** One day of the owner's four Codex threads: 1,606 requests, 346M tokens read, an average context of 210k, one shell command per request, and Codex compacting only at 445k to 456k of a 475k window. Nothing MASP had built for Codex makes a conversation smaller. Replaying the recorded context sizes with a compaction after any turn that ends above half the window gives 215M read (38% less) with 9 compactions against the 8 that happened; at 35%, 194M (44% less) with 15.
- **What.** §7.2 Codex step 1 as first designed, with a fixed default: the installer writes `model_post_turn_compact_threshold_percent = 50` in its own block at the head of `config.toml`. `setup --codex-compact <percent|off>` changes or removes it; the choice is kept in the install state. A value the user set is left alone. It applies to every Codex thread on the machine and is one percentage for every model, which is what Q8 first declined; the measured saving is the reason to accept it.
- **The checkpoint moves with it.** On Codex the checkpoint comes at the post-turn share (read from `config.toml`), so the Agent saves in the turn Codex is about to compact (S1 and S3: `Stop`, then the compaction, inside the same turn). At about nine compactions a day a checkpoint each costs near 2% of the Agent's tokens, so the 1% budget skips some; a skipped one is recorded.
- **Codex rewrites its own config.** The Codex app re-serializes `config.toml` when a setting changes there; it moved MASP's MCP entry and dropped one of its marker comments, and the installer then refused to upgrade. The installer no longer relies on markers to know what is its own (the entry by its launcher, the key by the value it last wrote), so a rewrite by Codex cannot block an upgrade or orphan the setting.
- **Not T*.** The first design used the larger of 50% and T*; T* moves with every request (see the `large_context` fault below), so a fixed share is used.

**Found on the live deployment (2026-11-19)**

- **OpenCode's compaction request left out the MASP context block.** OpenCode 2.2.0 builds a compaction request (and a `session.generate` request) without calling the plugin's `context` hook. The request was the conversation byte for byte except for the block on its first user turn, so the provider's cache missed there and the whole conversation was written again: 670k tokens in the first real close-out, against the cached read §5.1 assumes. This held for every compaction of a MASP session on OpenCode, the host's own included, and broke A7a. The plugin now repeats the stored block on its turn through OpenCode's `compaction` and `generate` hooks; the request is then the conversation plus the appended messages. The cost model stands as written.
- **`large_context` fired at every request** once the context passed the floor, because levels were counted from a floor (T*) that is recomputed on each request. A level is announced once; the next is a full step above it.
- **Codex usage stopped arriving for older threads.** The sweep listed Codex's session folders for today and yesterday, but a rollout stays under the day its thread was created. A four-day-old thread was never swept, so its long turn was invisible and the first real Codex checkpoint's requests went unreported. The sweep now follows the threads that had a hook event in the last 12 hours.
- **A Codex checkpoint of 3 requests was counted as 8.** The reader closed a checkpoint at the next user message; Codex 0.167 records none for the user's own prompt, so the next turn was counted too. A checkpoint now ends with its turn.
- **`long_stop` fired on a working session** for the same reason: usage was 15 minutes behind. It is not due while the Agent's activity is newer than its last recorded request.
- **A compaction was recorded twice** on OpenCode (its request, and a zero-token marker from the activity report). One record is kept.

**The dashboard rows (2026-11-18)**

- `GET /v1/usage/conditions` gains `masp`: over the period, the tokens of MASP's own requests, everything consumed, the budget, and the pauses after which the user came back inside the warm window or after it. Exact sums of recorded tokens.
- The Usage view ("Where tokens went") and each Agent's usage page show MASP's own requests in their own block, kept out of the LLD 12 conditions: keep-alives, close-outs and checkpoints with their requests and tokens and the Agents behind them, the share added against the budget, and the returns inside the window. The Agent page shows its share without the budget, which its usage answer does not carry.
- Not built from §8: the context before and after each close-out, early returns at 10, 20 and 60 minutes, and the regrowth after a close-out. They need per-action records MainSpace does not keep (no schema change in this design); the returns inside and after the window stand in for the early-return figure.

**Integration tests** I62–I66 (approved 2026-11-18): I62, I63 and I64 pass on OpenCode 2.2.0, I65 on Claude Code and Codex 0.167 (with the `Stop` checkpoint on both since Q8), I66 on the server. TESTING.md records the run.

**Review fixes (2026-11-21, before merge).** A code review of PR #10 found three defects, fixed on this branch:

- **Codex `config.toml` (blocker).** When MASP's settings markers were found together, everything between them was removed, and the "nothing unrelated changed" check ran after that cut. Codex re-serializes the file itself, so a setting the user changed in the app, or a whole table, could land between the markers and be deleted silently on the next reconcile, a new share or uninstall. Now only MASP's own key line leaves with the markers, and the settings step is checked against the file as it was read. The owner's machine was checked: only MASP's key was between the markers, so nothing had been lost.
- **Claude Code checkpoint mark.** Any user record that contained `[MASP checkpoint]` started a checkpoint, including a tool result from reading a file that quotes the mark. That work was then counted as tokens MASP added, against the 1% budget. Only the Stop feedback record itself now starts one.
- **OpenCode warm deadline.** The first keep-alive or close-out was timed from when the plugin saw the turn end. A long final generation could push it past MainSpace's `warm_until`, so the step would land on a cold cache. The first deadline is now held to `warm_until`.

## 16. Spike results (2026-11-18)

Run on the owner's approval ("yes") in throwaway host folders with the owner's login copied in and no MASP hooks or MCP, so nothing reached the live MainSpace or the owner's host history. Codex 0.167.0-alpha.3.2 (the owner's default model, low reasoning effort), Claude Code 2.1.325 (Haiku), OpenCode 2.2.0 (loopback model, no tokens).

| # | Host | Result |
|---|---|---|
| S1 | Codex | `model_post_turn_compact_threshold_percent` compacts **inside the same turn**, after the `Stop` hooks and before `turn/completed` (`contextCompaction` item, hook `trigger: "auto"`). On this account the compaction runs on the server: the rollout's `compacted` record keeps the user messages verbatim and replaces the rest with one encrypted `compaction` item. |
| S2 | Codex | `PreCompact` receives `session_id`, `turn_id`, `transcript_path`, `cwd`, `model`, `trigger` (`auto` or `manual`), and nothing else. Its stdout is not recorded and has no output field for summary instructions; exit 2 is reported as a failed hook and **does not block** the compaction. `compact_prompt` does not reach the server-side compaction either (a required marker was absent afterwards). Nothing MASP sends can shape a Codex summary. |
| S3 | Codex | A `Stop` block (`{"decision":"block","reason":…}`) continues the turn exactly once with the reason as a `hookPrompt` item; the follow-up `Stop` has `stop_hook_active: true`. Order: `Stop` → `Stop` (active) → `PreCompact` → compaction → `PostCompact` → `turn/completed`. A `Stop` checkpoint therefore runs before a post-turn compaction. |
| S3 | Claude Code | The same: one continuation, the follow-up `Stop` has `stop_hook_active: true`. |
| — | Claude Code | `PreCompact` stdout **does** reach the summary (a manual `/compact`: the required marker was in `compact_summary`), so the shipped keep-instructions work. `PreCompact` input: `trigger`, `custom_instructions`; `PostCompact` carries `compact_summary`. A resume's `SessionStart` carries `seconds_since_last_response`, `context_tokens`, `prompt_cache_likely_expired` and an estimated cost (ignored: tokens only). |
| S4 | Claude Code | Idle compaction runs only in an interactive session, on the one-hour cache, at or above `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS` (default 200,000, floor 100,000), about an hour after the last request (documented). **Not observed in a run, settled from the 2.1.325 code instead** (the owner asked for a wait of 10–20 minutes at most; the code shows that is impossible). The timer is armed when a turn ends, in an interactive session only (`unattended` otherwise), and only when that turn's request used the one-hour cache (`not_one_hour` for five minutes, `no_cache_record` for a resumed session that has not made a request of its own, which is why the spike window never compacted). It fires at the last activity plus 0.9 of the cache lifetime, about 54 minutes, with no setting to shorten it. It skips when the context is below `max(100000, CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS ?? 200000)`, when the cache has lapsed, when the conversation's prefix changed, when a newer request exists, or near the usage limit. The undocumented `CLAUDE_CODE_IDLE_THRESHOLD_MINUTES` (default 75) and `CLAUDE_CODE_IDLE_TOKEN_THRESHOLD` (default 100,000) belong to a different feature: a notice shown on return to a large idle conversation, not a compaction. Haiku 5.5's window is 1,000,000 tokens, so one absolute minimum covers very different windows (Q8). |
| — | OpenCode | `session.generate` (`POST /api/session/{id}/generate {prompt}`) sends the session's last request byte for byte (system, 12 tools, messages) with the reply and the prompt appended, returns only text, and adds nothing to the transcript. A provider cache would serve it and the conversation stays untouched: a better keep-alive than `session.synthetic`. The host records no message for it, so the plugin would report its tokens itself. |
