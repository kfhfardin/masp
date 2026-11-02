# test-integration

The only place integration tests live. An integration test is anything that runs more than one package, a real process, or real I/O (database file, network, an agent platform).

## Rule (T6)

Do not create a file here unless its id has `status: approved` in `TESTING.md`. Propose first: add a row with id, file name, what it exercises, why it must exist, what it proves, status `pending`. Wait for the owner. For a file under `adapters/`, the row also lists which harnesses it runs on; adding a harness to an existing row needs approval too.

## Layout

| Directory | Holds | Runs |
|---|---|---|
| `server/` | Platform-agnostic tests of `masp serve`, the HTTP API, the dashboard, the CLI and the login service | once |
| `adapters/` | Shared registration, discovery, delivery, conversation, consent and outcome-notification duties through `AdapterHarness` | once per approved harness |
| `opencode/`, `claude-code/` | Only behaviour that one platform alone has | once |
| `harness/` | `harness.ts` (the interface), one file per platform, `index.ts` (the list; `MASP_HARNESSES=a,b` selects) | — |
| `helpers/` | Isolated servers/hosts, authenticated domain fixtures, uncollected-outcome setup and the separate M5 manual driver | — |

Shared behaviour is tested once. If a test you are about to write for platform B asserts the same thing an `adapters/` test asserts for platform A, it is not a new test: it is the same test with harness B.

Consent revision: I33/I34/M5 and I35 were approved on 2026-10-31. `fixtureFetch` authenticates existing domain fixtures; `consentedRequest` and `consentedTool` explicitly approve their fixture actions. I33's negative checks use raw fetch with explicit credentials and never those convenience wrappers. I34's shared scenario waits for a real host permission request before replying through each harness. Claude's harness uses the built PreToolUse hook and an MCP client, not the interactive Claude executable. I35's `approval-outcome.ts` fixture records a committed native decision without collecting it, then reconnects the real host to verify durable notification; it does not replace I34's decision-path checks. `helpers/manual-consent.ts` prepares isolated M5 fixtures and a real Claude launcher; it never answers native prompts. Keep the manual result distinct from automated results.

OpenCode harness model traffic goes to a loopback deterministic SSE stub; do not let tests depend on a hosted/free default model. `modelContext` exposes the captured model request, while `modelInputs` exposes synthetic host messages. I31 checks a batch within one input, avoiding a race against whichever notice happened to arrive last. I28–I31 and M4 have owner approval recorded in `TESTING.md`.

## Naming

I43/M9 were approved on 2026-11-02. I43 owns automatic OpenCode invitation prompting without model/tool initiation, idle/busy/child and cross-location routing, concurrent invitations, explicit acceptance races, unrelated delivery and closed/stale refusal. The loopback model helper can hold a marked request to prove a busy recipient; it releases held requests on cleanup. I31's invitation fixture now permits the native answer before expecting the model-facing outcome. M9 checks the installed popup with an actual human after a backup-backed local build update; automated permission replies are never M9 evidence.

LLD 08: I36 (former I36/I37), I38, I39, M6 and legacy fixture migration are approved. `helpers/universal.ts` serves a loopback-only registry of checkout artifacts and installed dependencies, isolates HOME/config/cache/startup paths, and disables npm lifecycle scripts so the target-platform SQLite addon is reused without external downloads. The migrated rigs use prepared universal runtimes; I36 owns actual package bootstrap. I38's native service replacement targets Windows, with POSIX manager variants qualified separately. I39 uses `claude-code/relay-fixture.ts` for protocol evidence. M6's manual helpers never answer native prompts; retain its human evidence separately. Do not create an I37 file or expand unrelated test scopes without approval.

`I<n>-<slug>.test.ts`, matching the `TESTING.md` row exactly. Ids are global and permanent across directories. One file per approved id.

## Running

Codex I40/I41, M7 and the listed shared duties were approved on 2026-10-31. `codex/native.ts` launches the real pinned local Codex app-server with an isolated home and loopback Responses stub. I40/I41 prove native hooks/MCP and contain explicit fixture-only trust/answer code; these are not human acceptance. `harness/codex.ts` uses real native metadata and MCP calls with direct built-hook invocation for shared duties. I16 remains the old-host setup scope; I40 owns Codex onboarding. `helpers/manual-codex.ts` never trusts hooks or answers participation prompts and prepares the real CLI plus OpenCode/Claude for M7. Run Codex-only shared duties with I16/I36 excluded.

`npm run test:integration` builds first, then runs the integration project; use `-- --maxWorkers=3` to bound parallel host processes. A direct `npx vitest run --project integration test-integration/<dir>` requires an up-to-date build. Default timeout is 60 s, with explicit longer host-case timeouts. Automated fixtures start/stop their own processes and clean up; the M5 manual driver retains isolated evidence and requires its stop signal. An unavailable host reports `available() === false` and its cases are skipped, not passed.

Linux/macOS parity scopes (I42/M8 and existing-test extensions) are approved. `.github/workflows/parity.yml` enrolls native macOS ARM64/Intel and Linux ARM64/x64. Required lanes reject skipped cases. I17/I36/I38 use `MASP_NATIVE_SERVICES=1` on disposable hosted-runner users, run sequentially and exercise special-character paths; this flag must not be set in an ordinary user's service-manager domain. HOME/XDG redirection alone does not isolate launchd/systemd. I40 proves POSIX engine discovery with native-binary symlinks and OS-correct hooks; I41 can retain synthetic metadata in `MASP_PARITY_EVIDENCE`. These are protocol tests, not desktop human acceptance. The owner selected automated checks for now; I42/M8 remain deferred until external guest control and interactive access exist.

## Do not

- Put helpers that core code could import here; nothing under `src/` may import from this directory.
- Hit the network beyond `127.0.0.1`.
- Fold a new path or operation into an existing test to avoid an approval. Each unique path or operation is covered by exactly one approved test, as recorded in the coverage matrix.
- Put platform knowledge anywhere but `harness/<platform>.ts` and that platform's own directory.
