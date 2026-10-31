# test-integration

The only place integration tests live. An integration test is anything that runs more than one package, a real process, or real I/O (database file, network, an agent platform).

## Rule (T6)

Do not create a file here unless its id has `status: approved` in `TESTING.md`. Propose first: add a row with id, file name, what it exercises, why it must exist, what it proves, status `pending`. Wait for the owner. For a file under `adapters/`, the row also lists which harnesses it runs on; adding a harness to an existing row needs approval too.

## Layout (LLD §9.1, §13.2)

| Directory | Holds | Runs |
|---|---|---|
| `server/` | Platform-agnostic tests of `masp serve`, the HTTP API, the dashboard, the CLI and the login service | once |
| `adapters/` | **One file per adapter duty** (live registration, subagent, backfill, backfill across projects, activity and title, retry, setup and doctor), written against the `AdapterHarness` interface | once per harness: `I9 [opencode]`, `I9 [claude-code]`, … |
| `opencode/`, `claude-code/` | Only behaviour that one platform alone has | once |
| `harness/` | `harness.ts` (the interface), one file per platform, `index.ts` (the list; `MASP_HARNESSES=a,b` selects) | — |
| `helpers/` | `server.ts` (masp serve on a temp dir, HTTP, `waitFor`), `opencode.ts` (an isolated OpenCode service) | — |

Shared behaviour is tested once. If a test you are about to write for platform B asserts the same thing an `adapters/` test asserts for platform A, it is not a new test: it is the same test with harness B.

OpenCode harness model traffic goes to a loopback deterministic SSE stub; do not let tests depend on a hosted/free default model. `modelContext` exposes the captured model request, while `modelInputs` exposes synthetic host messages. I31 checks a batch within one input, avoiding a race against whichever notice happened to arrive last. I28–I31 and M4 have owner approval recorded in `TESTING.md`.

## Naming

`I<n>-<slug>.test.ts`, matching the `TESTING.md` row exactly. Ids are global and permanent across directories. One file per approved id.

## Running

`npm run test:integration` (vitest project `integration`, 60 s timeout), or `npx vitest run --project integration test-integration/<dir>`. Tests must start what they need (a `masp serve` on a temp data dir, a platform rig) and stop it, leaving nothing behind. A harness whose platform is absent on the machine reports `available() === false` and its runs are skipped, not failed.

## Do not

- Put helpers that core code could import here; nothing under `src/` may import from this directory.
- Hit the network beyond `127.0.0.1`.
- Fold a new path or operation into an existing test to avoid an approval. Each unique path or operation is covered by exactly one approved test, as recorded in the coverage matrix.
- Put platform knowledge anywhere but `harness/<platform>.ts` and that platform's own directory.
