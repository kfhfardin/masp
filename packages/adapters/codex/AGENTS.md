# adapters/codex (Codex hooks and relay binding)

## Purpose
The Codex adapter: lifecycle normalization, metadata-only backfill, per-store/per-thread state and reserved-MCP-metadata caller binding. Private build input (workspace `@masp/host-codex`, never published); its bundle ships inside `masp-adapter`. Supported runtime: Codex desktop on Windows with engine 0.165.0 or newer, up to the major of the newest verified engine (`HOST_SUPPORT` with `maximumMajor`, and `codexAccepted`, in `@masp/shared`; `identity.ts` `VERSION` is the newest verified engine). Older, unparsable or newer-major engines fail the installer's compatibility gate and every call (`CODEX_VERSION_UNSUPPORTED`): a new major is verified and added to the tested list before its metadata is trusted (R2-5). Each call is still checked for the exact reserved metadata shape.

Shared behavior (platform uniformity): the active table is added once per context (`SessionStart` unless a resume, or first sight of a thread) and nothing afterwards (`nextContext`, `meta.contextMark`); `Stop` is blocked only when a pending dispatch may wake (`wake` not false, LLD 06 Cost rules), or once per compaction for the LLD 13 checkpoint (`checkpointStep`, adapter-core; the newest response read from the rollout's tail, with the window Codex states; `source: compact` clears `meta.checkpointed`). `postTurnShare` reads Codex's post-turn compaction share from `config.toml`; when it is set below 85%, the checkpoint comes at that share, just before the compaction Codex makes after the turn. Codex takes no summary instructions from MASP (S2: `PreCompact` output and `compact_prompt` are ignored), and no host setting is changed; the adapter never reports prompt text; a new user turn forces a text-free activity report; `SessionStart` with source `compact` reports `compacted: true` so the next context carries the recovery digest once (I45). Invitations arrive at the next hook with the shared frame, and the agent joins with `masp_subspace_accept` or declines; joining needs no confirmation (LLD 14 §4.8, I46). A fully idle thread receives them on its next turn (host limit, LLD 10 §9); meanwhile the universal adapter's watcher shows a local desktop notice (LLD 10 §10, I48) that decides nothing.

LLD 14 §13.4: on `UserPromptSubmit`, a prompt that is exactly `approved` (`parseRoomApproval`) calls `continueRooms` for the thread's Agent; the prompt is not blocked, and when rooms continued the `[MASP]` line is added to the prompt's `additionalContext` (I73).

## Token usage (LLD 11)
`src/usage.ts`: `usageFromRollout` (**core**, `test/usageFromRollout.test.ts`) turns the thread's rollout records into samples (`token_usage_record` per response; cached input taken out of `input_tokens`; reasoning inside output; the model from the turn's `turn_context`); `findRollout` looks only in the day folders around the thread's start; `meterEvent` runs after the hook's output is written on `Stop` and `SubagentStop` (3 s; not on `SessionEnd`, whose hook has 3 s in all) and prints nothing, except after a `Stop` that blocked for a checkpoint (the next `Stop` reads both, so the responses after the `<hook_prompt>` user message are counted as `checkpoint`, up to that turn's `task_complete`: Codex 0.167 records no user message for the user's own prompt, so the turn's end is the only reliable close); `sweepUsage` (`codex-hook <store> --usage-sweep`, from the watcher) reads the rollouts, changed in the last 10 minutes, of threads that had a hook event in the last 12 hours (the thread's own folder is touched by every event). It does not list Codex's day folders: a rollout stays under the day its thread was created, so that missed every thread older than yesterday. The cursor hint lives in `<thread>/usage/`, never in the Agent record.

## Core functions (the only unit-test targets)
- `normalizeThread` (store-scoped identity, parents, timestamp units) → `test/normalizeThread.test.ts`
- `callerThread` (reserved native call metadata validation) → `test/callerThread.test.ts`
- `staleLock` (`src/state.ts`, for `withThread`) → `test/staleLock.test.ts`: a lock whose holder ended, that stayed empty for 5 s, or older than 60 s, is removed; `drain` skips a busy thread rather than failing the hook's own event
- `usageFromRollout` (with `findRollout`, `src/usage.ts`) → `test/usageFromRollout.test.ts` (LLD 12: `context_window` from the turn's `model_context_window`)
- `withHookApprovals` (`src/binding.ts`) → `test/withHookApprovals.test.ts`: the approval of MASP's hooks as Codex's config.toml records it.
- `CodexAdapter.handle` (lifecycle/context) is core but has no unit file; it is covered by I40/I41 and the shared `test-integration/adapters/` duties on the Codex harness.

## Boundaries
- Never import MainSpace or another host adapter. Reuse adapter-core for registration, activity, context and dispatch.
- Tokens exist only on the upstream relay request.
- No transcript parsing beyond the token counts in the thread's own rollout (LLD 11, read-only, after the hook's output), no idle wake, hook auto-trust or permission synthesis. Codex's trust of MASP's hooks is the user's answer: `approveHooks` records it only when the user has said yes (LLD 16 §19.7, D7), for this store's own `codex-hook` entries and nothing else.

## Testing
Unit tests in `test/`, listed in `TESTING.md`. Real I/O: I40 (onboarding), I41 (invocation and consent) and the shared adapter tests with `MASP_HARNESSES=codex`; M7 is human acceptance on the Windows desktop.

## LLD 16

- `steps.ts`: `turnFromRollout` (**core**, `test/usageFromRollout.test.ts`): the steps and the text of the last turn from the rollout's tail. Host limit: Codex has no hook for a tool call, so a turn's steps are known at its end.
- `adapter.ts`: `handle` reports the turn's start at `UserPromptSubmit` and, at `Stop`, what the rollout shows since the last report (`trail.json` in the thread's directory keeps the offset), with the turn's end unless the Stop is held open. `hook.ts`: in a Port session the hook answers `{}` and does nothing.
- Host limit: an idle open Codex thread cannot be woken; its work order waits for its next prompt (`held: host_cannot_wake`). A closed thread is resumed by the worker. Codex itself refuses a second writer on a thread.

## LLD 16 phase 2

- `adapter.ts` `handIn`: the hook inside a turn (`PostToolUse`). It reports nothing of the tool call; it asks MainSpace whether the thread is owed a hand-in (`reportStepsTake`) and returns it as `additionalContext`. Only a thread whose context block told it its mark (`contextMark.midturn`). `hook.ts` takes this path before anything else, because Codex waits for the hook on every tool call.
- `binding.ts`: `inspectStore` reports the hook inside a turn apart (`midturn`), so the seven others alone decide `lifecycle`. `hooksAwaiting` and `approveHooks` are the one approval (above).

## LLD 17: rules and skills (being built)

`adapter.ts`: `handleEvent` runs the start catalogue at `SessionStart` before the block is built and adds the prompt's rules at `UserPromptSubmit`; `verified` blocks `Stop` once with the turn's verifications; `check` is the new `PreToolUse` hook (a rule or pointer as `additionalContext`, or `permissionDecision: "deny"` with it as the reason); `afterTool` is `PostToolUse`: it catalogues a write, hands a work order in as before, and when the hook before the call did not run (`takeChecked`) it runs the check late, with nothing held back. `hook.ts` takes both tool hooks before anything else, because Codex waits for them. The installer registers `PreToolUse` (`packages/adapter/src/hosts/codex.ts`); it is a new MASP command, so its user approves it through `masp-adapter approve-hooks` like the others, and `inspectStore` reports it apart (`check`), never as part of `lifecycle`. Records are in the thread's own `library/` folder. Proved by I113. Not yet measured on the real engine: the deny reason and added context of `PreToolUse` (spike S2).
