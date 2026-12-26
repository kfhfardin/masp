# test-integration

The only place integration tests live. An integration test is anything that runs more than one package, a real process, or real I/O (database file, network, an agent platform).

## Rule (T6)

Do not create a file here unless its id has status `approved` in `TESTING.md`. Propose first: add a row with id, file name, what it exercises, why it must exist, what it proves, status `pending`. Wait for the owner. For a file under `adapters/`, the row also lists its harnesses; adding a harness to an existing row needs approval too.

## Layout

| Directory | Holds | Runs |
|---|---|---|
| `server/` | Platform-agnostic tests of `masp serve`, the HTTP API and MCP, the dashboard, the CLI, the login service, managed upgrade and self-spaces | once |
| `adapters/` | Shared registration, discovery, delivery, conversation, consent, outcome-notification, compaction-recovery and invitation duties through `AdapterHarness` | once per harness (OpenCode, Claude Code, Codex) |
| `opencode/`, `claude-code/`, `codex/` | Only behaviour that one platform alone has | once |
| `harness/` | `harness.ts` (the interface), one file per platform, `index.ts` (the list; `MASP_HARNESSES=a,b` selects) | — |
| `helpers/` | Isolated servers/hosts, the loopback package registry, authenticated domain fixtures, uncollected-outcome setup and the manual-acceptance drivers | — |

Shared behaviour is tested once. If a test for platform B asserts what an `adapters/` test asserts for platform A, it is the same test with harness B. Under the platform-uniformity rule every adapter-facing feature is proved here on all three harnesses; a single-host directory only adds host-specific detail.

## Fixtures and harnesses
- `fixtureFetch` authenticates existing domain fixtures; `consentedRequest` and `consentedTool` explicitly approve their fixture actions. I33's negative checks use raw fetch with explicit credentials, never those wrappers. I34 asserts that no host permission request appears. Since LLD 14 §4.9 no tool creates an approval; `approval-outcome.ts` stands in for one left from before: `prepareLegacy` writes the pending secret approval an older MainSpace would have (I33, I35, I72), and `recordOutcome` records a committed native decision without collecting it, after which I35 reconnects the real host to verify durable notification.
- OpenCode: model traffic goes to a loopback deterministic SSE stub (it also answers compaction with OpenCode's summary template); never depend on a hosted model. `modelContext` exposes the captured model request, `modelInputs` the synthetic host messages. The loopback model can hold a marked request to prove a busy recipient and releases held requests on cleanup (I43). LLD 13 (I62–I64, `helpers/idle.ts`): it can also answer requests matching given texts with scripted replies, including tool calls (a Code Mode `execute`), fail them with a 400, and report usage chosen per request; the idle fixture shortens the warm window through MainSpace's settings only.
- Claude Code: the harness uses the built hook (including PreToolUse) and an MCP client, not the interactive Claude executable. `armRewake` spawns the background `hook --rewake` as Claude Code runs an `async` + `asyncRewake` Stop handler (I69, I71). I39 uses `claude-code/relay-fixture.ts` for relay protocol evidence.
- Codex: `codex/native.ts` launches the real pinned local Codex app-server with an isolated home and a loopback Responses stub. `harness/codex.ts` uses real native metadata and MCP calls with direct built-hook invocation. I40/I41 contain explicit fixture-only trust/answer code; they are not human acceptance. I40 owns Codex onboarding (I16 does not run on Codex); run Codex shared duties with I16/I36 excluded.
- Universal installer: `helpers/universal.ts` serves a loopback-only registry of checkout artifacts and installed dependencies, isolates HOME/config/cache/startup paths and disables npm lifecycle scripts so the target-platform SQLite addon is reused without downloads. On Windows it packs with the system's own `tar.exe`, never a `tar` found on PATH: Git Bash's GNU tar reads `C:\…` as a remote host. I36 (includes the former I37; never create an I37 file) owns real package bootstrap; other rigs use prepared universal runtimes.
- Manual drivers (`helpers/manual-*.ts`) prepare isolated fixtures for M5, M6, M7 and similar acceptance and never trust hooks or answer native prompts. Keep human evidence distinct from automated results.

## Naming

`I<n>-<slug>.test.ts`, matching the `TESTING.md` row exactly. Ids are global and permanent across directories (retired I32 and merged I37 keep their numbers). One file per approved id.

## Running

`npm run test:integration` builds first, then runs the integration project; use `-- --maxWorkers=3` to bound parallel host processes. A direct `npx vitest run --project integration test-integration/<dir>` requires an up-to-date build. Default timeout is 60 s, with explicit longer host-case timeouts. Fixtures start/stop their own processes and clean up. An unavailable host reports `available() === false` and its cases are skipped, not passed.

`.github/workflows/parity.yml` runs native Linux (ARM64, x64) lanes with every contract and `release.yml` runs native macOS (ARM64, Intel) lanes with only I17/I36/I38, I40 and I47, on a release tag only; every lane rejects skipped cases. I17/I36/I38 use `MASP_NATIVE_SERVICES=1` only on disposable hosted-runner users, run sequentially and exercise special-character paths; never set this flag in an ordinary user's service-manager domain, because HOME/XDG redirection alone does not isolate launchd/systemd. I40 proves POSIX engine discovery; I41 can retain synthetic metadata in `MASP_PARITY_EVIDENCE`. These are protocol tests, not desktop human acceptance. I42/M8 are deferred until external guest control and interactive access exist.

## Do not

- Put helpers that core code could import here; nothing under `src/` may import from this directory.
- Hit the network beyond `127.0.0.1`.
- Fold a new path or operation into an existing test to avoid an approval. Each unique path or operation is covered by exactly one approved test, as recorded in the coverage matrix.
- Put platform knowledge anywhere but `harness/<platform>.ts` and that platform's own directory.

## LLD 16: the Port in the harnesses

- `Rig` gained `portRound(serverUrl)` (one round of the worker's Port duty through this rig's installed CLI; asynchronous, because the Codex and OpenCode loopback models live in the test process), `portRuns()`, `endSession(s)` and `toolStep(s, kind, target)`.
- No test depends on what a real model would say. `helpers/fake-host-port.mjs` reads what the model is to do from the text a test sends (`[[port:call TOOL {json}]]`, `[[port:item KIND|NEED]]`, `[[port:item-if HANDLE KIND|NEED]]`, `[[port:digest TEXT]]`, `[[port:fail]]`, and for a woken or resumed thread `<<thread:call TOOL {json}>>`, `<<thread:step KIND TARGET>>`). The fake `claude` of the Claude Code harness runs the plan itself; the Codex and OpenCode harnesses turn the same plan into their loopback models' replies, so the real engines make the calls.
- `helpers/port.ts` stands in for the worker and a Port over HTTP (server tests); `helpers/port-rig.ts` `openCase` gives an adapter test a MainSpace with the Port on, a rig, sessions and rooms.
- `helpers/server.ts` starts MainSpace with `MASP_PORTS=off`; a Port test passes `PORT_ENV`.

## LLD 17: rules and skills in the harnesses

- `Rig` gained `toolAttempt(s, kind, target, content?)`: one tool call the thread is about to make (a command, an edit that writes `content`, a read), answered with whether the host refused it and what the host put in front of the model with it. Claude Code and Codex: MASP's built hooks before and after the call, through the installed launcher (Codex: `apply_patch` for an edit; `preToolUseApproved = false` stands for a user who has not approved the new hook). OpenCode: one real tool call in a real turn against the loopback model, read from that turn's second request.
- `Rig.watchFolders(serverUrl, seconds)` (I120): the adapter worker's folder watch through this rig's installed CLI (`masp-adapter folders --for <seconds>`), for that long; no session of the host takes part.
- `helpers/library.ts`: requests as an Agent's own host adapter sends them (the manifest, the upload, the keys, the texts, `masp_tool_find` over HTTP) and the text of a rule or skill file. `attemptOf(rig)` is `toolAttempt` without the one task line a context's first edit or command gets while no task was stated (LLD 17 §8.1), for a test of what one rule or skill gives; which attempt is a context's first differs by harness. A test writes the files into the rig's project (`.agents/rules`, a host's skill folder) or home; rules are proposals until the test confirms them as the owner.
- `Rig.withoutCheckBefore(during)` (optional; Codex): runs `during` as on a machine whose user has not approved the hook before a tool call yet.
- On OpenCode each `toolAttempt` is a whole turn, so the turn's verifications follow it at once; a shared test reads them from `modelInputs`.
