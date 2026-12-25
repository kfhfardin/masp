# masp (MainSpace server)

## Purpose
The MainSpace server (`masp`): authenticated adapter registration/activity, discovery, owner dispatch, SubSpaces and self-spaces, native-consent enforcement, private outcome notifications, room confidentiality, token usage (LLD 11 to 13), the common-tool catalog and global secrets (LLD 15) and the dashboard. SQLite schema v12; loopback by default. It does not bundle host adapters; those ship in `masp-adapter`.

## Layout
- `src/cli.ts`: `masp serve | setup | doctor | service | send | dispatches | usage | connector | secrets | keys | verify-state | protect-rooms`; env parsing, bind guard, wiring. Not core.
- `src/protect.ts`: `masp protect-rooms --backup-dir`, the LLD 09 §15.6 one-time migration for rooms created before 0.11.0 (service stopped; verified backup with keys; `sealExistingRooms`; `verify-state` against the backup). Not core.
- `src/keys.ts`: `masp keys export --to`, the encryption keys (`secret.key`, `connector.key`) as plain files from the system key store, for a move to another machine or Windows user. Not core.
- `src/connector-cli.ts`: `masp connector list | shares | inventory | tools | share | off | on | retire | restore | override | limit | restrict | secret` (LLD 15 §6.7; `secret` replaces one sealed value, prompted for, phase 2 step 2) over the owner's HTTP routes. No command takes a raw command line or URL. Not core (I74).
- `src/send.ts`: `masp send` / `masp dispatches` over the same HTTP the dashboard uses: handle resolution (active first, then the directory; ambiguity is an error), `--wait` follow; also `masp usage` and `masp usage conditions` (`listUsage`, `listConditions`). Not core (I27).
- `src/embed.ts` (LLD 17 §8.5, I119): `masp embed install [--manifest <file>] [--registry <url>] [--weights <url or folder>]` and `masp embed status`. The embedding runtime is installed with npm into `<data>/embed` (install scripts off) and the model's files are fetched once, each checked against the SHA-256 the manifest pins (`EMBED_MANIFEST`); `loadEmbedder` loads the library from that folder with remote models off. **The model and the runtime are never a dependency of this package and never in the repository**: only their names, the pinned revision and the checksums are. Core: `checkedWeights` → `test/checkedWeights.test.ts`. `node:module` is imported whole there, because the bundle's banner already declares `createRequire`.
- `src/library-cli.ts`: `masp rule list | show | add | confirm | block | unblock | retire`, `masp skill list | show | confirm | revert | block | unblock | retire` and `masp conflict list | settle` (LLD 17 §9.4) over the owner's HTTP routes. `rule confirm` alone shows every waiting proposal with its exact text and takes one answer; `--carried-by <agent id>` records the Agent that carried its user's yes. No command takes a credential or runs anything an entry names. Not core (I117).
- `src/secrets-cli.ts`: `masp secrets list | retire <name>` (LLD 15 §9.3), the owner's view of the global secrets over `/v1/secrets`: names, short ids, who put and who took each; never a value. Not core.
- `src/setup/`: server-side `setup` (delegates to the universal adapter), server-only `doctor`, `service`; see its AGENTS.md. **Core:** `unsafeWindowsArg`, `isServeCommandLine`, `windowsPowerShell`. The server holds no host-configuration code; that lives in `packages/adapter`.
- `src/server.ts`: `createApp(deps)`, the Hono app factory, with the browser guard on every route: a non-loopback `Host` (DNS rebinding, skipped only with `MASP_ALLOW_REMOTE=1`), `Sec-Fetch-Site: cross-site|same-site` and a foreign `Origin` are refused with 403. CLI and adapter clients send none of those headers. Not core.
- `src/config.ts`: `MASP_*` environment, with every default that has a variable in one `DEFAULTS` object (services' constructor defaults point at it). Not core.
- `src/crypto.ts`: `mintKey()`, `sha256hex()`. Not core.
- `src/routes/`: thin HTTP and MCP handlers and the dashboard; see its AGENTS.md.
- `src/services/`: business rules; see its AGENTS.md. **Core functions live here.**
- `src/db/`: schema, Repository interface, SQLite implementation, `verify.ts`; see its AGENTS.md.

## Core functions (the only unit-test targets)
- `RegistryService.register` → `test/register.test.ts`
- `RegistryService.list` → `test/list.test.ts`
- `SqliteRepository.linkWaitingChildren` → `test/linkWaitingChildren.test.ts`
- `RegistryService.touch` (and the derived presence it relies on) → `test/touch.test.ts`
- `SqliteRepository.migrate` → `test/migrate.test.ts`: every start re-runs every migration step, so a database holding a replaced vault secret must migrate again without error (a unique index from schema v4 once made such a server unable to restart)
- `unsafeWindowsArg` (with `safeBrowserUrl`, `src/setup/safe.ts`) → `test/unsafeWindowsArg.test.ts`: the characters that must never reach a Windows shell, batch file or script, and the only URLs handed to `start`
- `isServeCommandLine` (`src/setup/safe.ts`) → `test/isServeCommandLine.test.ts`: the check before `uninstallService` kills a process on Windows
- `windowsPowerShell` (`src/setup/safe.ts`) → `test/windowsPowerShell.test.ts`: the system's own `powershell.exe` by absolute path, or nothing; never a bare name through PATH
- `DiscoveryService.describe` → `test/describe.test.ts`; `DiscoveryService.active` → `test/active.test.ts`
- `forViewer` (`src/services/viewer.ts`) → `test/forViewer.test.ts`: the owner and anonymous callers never see a host session title (privacy P1)
- `DispatchService.create` → `test/dispatchCreate.test.ts`; `DispatchService.markDelivered` → `test/markDelivered.test.ts`
- SubSpace, self-space, confidentiality, file-reference, authentication and approval core functions: the complete list and file mapping are in `src/services/AGENTS.md`.

## Boundaries
- Depends on `@masp/shared`, `hono`, `@hono/node-server`, `better-sqlite3`, `zod`, `jsonc-parser`, `@modelcontextprotocol/sdk`. Everything but `better-sqlite3` is bundled; the published package has one runtime dependency.
- Never imports from an adapter package and ships no host adapter.
- No SQL `DELETE`. Allowed conditional state updates are enumerated in `src/db/AGENTS.md`; every domain transition commits its ledger event in the same transaction.
- Presence is derived at read time from `last_seen` and the active window (`RegistryService`); the `presence` column is a write-time snapshot only and must not be read as truth.
- Every state change and its ledger event commit in one transaction.
- The agent key is returned once from `register` and exists nowhere else: not in events, logs, or list output.
- Defaults to `127.0.0.1`; a configured non-loopback `MASP_HOST` also requires `MASP_ALLOW_REMOTE=1`. This does not implement multi-user/remote credential provisioning.

## Testing
- Unit tests in `test/`, one file per core function above, against a temp SQLite file (`:memory:` is fine). No approval needed; list each in `TESTING.md`.
- Routes, CLI, UI, and migrations are covered by approved integration tests only (`TESTING.md` coverage matrix).

## Run
`npm run -w packages/mainspace dev` uses `MASP_*` environment/defaults. Use an isolated data directory and unused port alongside the installed service. Runtime state includes credentials and encryption keys as well as `masp.db`.

## Do not
- Add fixtures or test helpers under `src/`.
- Add unapproved roadmap features: Black Boxes, capability-key delegation/OAuth, artifacts, project-workspace tables, federation or alternative databases.
- Add any path that lets the owner read or post room content.
