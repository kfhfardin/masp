# MASP repository

Read this before changing anything. This file is the working rules. Start at `docs/README.md` for documentation scope and `DEPLOY.md` for operational instructions. `CONTRIBUTING.md` covers the GitHub process (issue forms, `[Area][Host]` titles, pull requests from forks) and `SECURITY.md` private reporting.

## What this repository is

One repository, one server, one universal adapter, one contract:

| Package | Published as | Runs where | Purpose |
|---|---|---|---|
| `packages/mainspace` | `@masp-ai/server` (bin `masp`) | Its own process: `masp serve` | MainSpace registry, ledger, HTTP API, dashboard, server CLI and the shared connectors it runs (LLD 15) |
| `packages/adapter` | `@masp-ai/adapter` (bin `masp-adapter`) | Installer, reconciliation worker and MCP relay | Paired durable installation; bundles every host adapter |
| `packages/adapters/opencode` (`@masp/host-opencode`) | Private build input, bundled into `masp-adapter` | Inside OpenCode, loaded from `opencode.jsonc` | Registers every OpenCode session as an Agent |
| `packages/adapters/claude-code` (`@masp/host-claude-code`) | Private build input, bundled into `masp-adapter` | Claude hooks, one process per event | Registration, context/dispatch delivery and PreToolUse identity binding |
| `packages/adapters/codex` (`@masp/host-codex`) | Private build input, bundled into `masp-adapter` | Codex hooks and metadata-bound local relay | Store-scoped concrete-thread identity, metadata backfill, active context and native consent |
| `packages/adapter-core` | `@masp/adapter-core` (internal, bundled) | Inside every adapter | Durable queue, activity, authenticated client, roster caching, dispatch framing and polling, and the local files the installer writes and the hosts read (paths, `meta.json`, Codex enrollment) |
| `packages/shared` | `@masp/shared` (internal, bundled) | Imported by all | The wire contract (Zod schemas), `Platform` enum, id helpers |

`@masp-ai/server` and `@masp-ai/adapter` are the only published packages and always share one version; their commands are `masp` and `masp-adapter`, and the documentation calls them by those command names. Host workspaces are never published on their own; the former standalone adapter packages are retired. The universal package bundles the private libraries and the MCP SDK and has no runtime dependencies (since 0.12.9): the OpenCode plugin uses `@opencode/plugin` for types only, because `Plugin.define` returns its argument, so a user without OpenCode never downloads OpenCode's SDK (about 270 packages).

Adapters and the server share **only** `@masp/shared` and talk **only** over HTTP. Never import one into the other. Domain behavior stays platform-neutral; host APIs belong in adapters. Local authentication maps trusted platform credentials and native decision channels explicitly. A new platform needs its enum/handle, adapter duties, authenticated session binding and approved host tests.

Implemented scope: **Box 1 registration**, **Box 2 discovery**, **Box 6 Part 1 owner dispatch**, **Part 2 SubSpaces** with native per-thread participation consent and outcome notices (LLD 07 §17), and LLD 09 self-spaces and member-only, sealed rooms, and (LLD 11, 0.12.0) token consumption per Agent for the owner: read from each host's own records out of band, with a Metrics panel, per-Agent usage pages and local warnings, and (LLD 12) token optimization: detection rules and condition counters, the cache model and the hold decision for room messages, waiting in turn (`masp_subspace_read` `wait_s`) with delivery receipts, OpenCode coalescing, working rules in the context block and one-time optimization notices under a measured rollout, held-message and cache-expiring notices, and the conditions report; and (LLD 13) what happens when work stops: the warm window and close-out on OpenCode, Claude Code's PreCompact instructions and cold-resume line, the Stop checkpoint on Claude Code and Codex, Codex's post-turn compaction share, the long-stop notice and MASP's own requests shown apart; and (LLD 14, 0.12.2; 0.12.3) standing permission, where no one asks the human (secrets run at once between local Agents since 0.12.3), and continuous rooms with a per-Agent token budget, an hourly pace and the owner's `approved`; and (LLD 15, 0.12.5) common tools for all agents: an MCP connector one host has is shared once (`masp_tool_share`) and every Agent on every host finds and calls it (`masp_tool_find`, `masp_tool_call`) through MainSpace, with the owner's controls, global secrets (`subspace_id: "all"`) and the owner replacing a connector's key. Every host gets the same 25 tools: in process in OpenCode, through bound MCP relays in Claude Code and Codex. SQLite (schema v12) is the only database. Black Boxes (a deployed unit agents use to test, run work or provide a service), project workspaces, artifacts/Lockers, capability-key delegation/OAuth, more host adapters and A2A federation are roadmap work; do not implement them without approval.

Current state: release **0.12.8**, published 2026-12-15, the first on public npm (`@masp-ai/server` and `@masp-ai/adapter`, with provenance); **0.12.9** (relays from 0.12.5 and earlier follow the upgrade again) is prepared, not yet published. Neither `v0.12.6` nor `v0.12.7` reached npm: each published only its GHCR image (0.12.6: the token was refused, E403; 0.12.7: npm refused the unscoped name `masp` as too similar to existing packages), has no npm packages and no GitHub Release, and stays as it is. Release, acceptance and deployment evidence lives in `TESTING.md` only. Every release, publication and deployment needs the owner's separate authorization; a version field alone is never publication evidence (verify the tag, release artifacts and publication outcome). Approving a test is not consent inside a host thread: native human responses must be obtained for new consent.

## Non-negotiable design rules

**Platform uniformity (owner rule).** Every user-visible feature, safety rule and context element ships on **every supported platform** (OpenCode, Claude Code, Codex) in the same change, with the same contract and, where the model sees it, the same wording. Never implement a feature for one platform only, and never leave one partially done. Shared behavior lives in `@masp/shared`, MainSpace or `@masp/adapter-core`; adapters only map host mechanisms onto it. Where a host genuinely cannot do something (for example, raising a prompt in a fully idle Claude Code or Codex session), document the host limit in the LLD and the adapter `AGENTS.md`, and deliver the same outcome at the earliest moment that host allows. Every adapter-facing feature is proved by a shared `test-integration/adapters/` test that runs on all three harnesses; a single-host test may only add host-specific detail. A change is not complete or deployable until all three harnesses pass, or until a harness that cannot run is recorded in TESTING.md with its reason.

- No human confirmation between local Agents: joining an invited room, room conversation, governance and secrets run at once (LLD 14 §4.8, owner 2026-11-23; §4.9, owner 2026-11-25). A room is members-only and sealed, so an Agent that asks for a credential is enough, and an Agent's work is never stopped. Credentials pass only through the secret tools, never in messages, fields, headers or dispatches. With `--permissions ask` the host's own permission layer still applies. Initial collaborators are invitations, which the invited Agent joins or declines. No inactivity removal and no domain deletion.
- Room confidentiality: only member Agents read room content; the MainSpace owner sees room metadata only and cannot post. Room content is sealed at rest. A self-space is visible to its Agent only.
- An Agent is a session with exclusive context (F-01). Every OpenCode session, **including subagent child sessions**, is an Agent (REG-7). Children carry `parent_agent_id`.
- Domain records are retained; there is no SQL `DELETE`. Allowed mutations are parent backfill, monotonic activity, self-description, conditional dispatch delivery/acknowledgement, field upsert, monotonic read cursors, one-time membership end/join-flow answer/secret take/room close, conditional approval decisions/result storage/result consumption, the LLD 09 one-time vault retirement, recovery-digest delivery and backup-backed confidentiality sealing of legacy room content, and the LLD 11 additive usage counters, forward-moving usage cursor and one-time warning notice mark, and the LLD 12 additive condition counters and the waiting bound reset by a user prompt, and the LLD 14 room pace with its forward-only `budget_approved_at` (the owner Agent's user typed `approved`), and the LLD 15 one-time connector-revision supersede, retire and credential-destroy stamps (destroying overwrites the ciphertext and keeps the row), the owner's block, ceiling and category, the tool-list and health upserts, the additive connector-use counters, host-entry sightings, an Agent's tools seen and forward-only tools contract, and the one-time global-secret supersede and retire stamps with their additive take counts. Rejoining appends a membership generation; consent records are append-only. See `packages/mainspace/src/db/AGENTS.md` and LLD 07. Adapter queue/config cleanup is not deletion of domain history.
- Every state change writes its ledger event in the same transaction. `agent.registered` = recorded; `agent.online` = alive now (actor is the Agent), written on live registration and on every offline → online transition caused by activity. A backfilled Agent gets no `agent.online` until it is seen active.
- Presence is **derived, never stored as truth**: an Agent is `online` if `last_seen` is within the active window (`MASP_ACTIVE_WINDOW_MIN`, default 10 minutes). The plugin reports OpenCode session activity events (throttled to one per session per 30 s) to `POST /v1/agents/{id}/activity`.
- The agent key is returned once and stored only as a SHA-256 hash. It never appears in logs, events, or list responses.
- Self-hosted first (F-22): no MASP feature may require a third-party service. Current runtime state is SQLite plus local credentials and encryption keys (`secret.key` and `connector.key` in the system key store where one is used, `MASP_KEY_STORE`), not just one portable database file.
- TypeScript end to end (HLD §18). `strict` on. No `any` except at the one OpenCode event-shape boundary in `watcher.ts`.

## Testing rules (HLD §17.1, binding)

| # | Rule |
|---|---|
| T1 | Tests never live in core code. All tests are under `packages/*/test/` or `test-integration/`. Nothing test-related under any `src/`. |
| T2 | One unit test file targets one core function and is named after it (`register.test.ts` → `RegistryService.register`). |
| T3 | Unit tests are minimal: about one file per 200 lines of real code. Prune after building. |
| T4 | Unit tests need no approval, but every file must be listed in `TESTING.md` with its target function. |
| T5 | Integration tests are minimized but complete: one approved test per unique API path and per unique operation. The coverage matrix in `TESTING.md` lists every path and operation as covered or `deferred`. |
| T6 | **Every integration test requires the owner's approval before it is written.** Propose it in `TESTING.md` (id, exercises, why it must exist, proves, status `pending`). Create the file only after the row says `approved`. |
| T7 | `TESTING.md` is updated in the same change as any change to `src/**` or tests. |
| T8 | Every package and every `src/` subdirectory has an `AGENTS.md` naming its purpose, core functions, boundaries, and how to test. |

Core functions (the only unit-test targets) are listed in each directory's `AGENTS.md`. If you add a core function, add it there and to `TESTING.md` in the same change.

## Commands

```sh
npm run setup               # once, and after every pull that changes package-lock.json
npm run typecheck           # tsc -b across all packages
npm test                    # unit tests only (packages/*/test)
npm run test:integration    # approved integration tests only (test-integration/)
npm run test:registry       # fails if a test file is missing from TESTING.md or unapproved
npm run test:ratio          # prints real-code lines and unit-test count per package
npm run check               # typecheck + unit tests + test registry + ratio; not integrations
npm run build               # emits dist/ for each package
```

**Install with `npm run setup`, never plain `npm ci` or `npm install`.** It installs exactly `package-lock.json` with dependency scripts off, runs the install scripts the packages really declare (today `esbuild` and `@opencode/cli`), and proves `better-sqlite3` opens SQLite. The reason: npm 10 and 11 ignore `gypfile: false` when they install from a lockfile, so `npm ci` compiles `better-sqlite3` from source, which fails on Windows without Visual Studio, although its native builds ship in the package. CI and the release workflow run the same command. Users are not affected: `masp` and `masp-adapter` install without a lockfile. To add or change a dependency, run `npm install <pkg> --ignore-scripts`, commit the lockfile, then `npm run setup`.

`npm run -w packages/mainspace dev` uses the normal environment/defaults. For development beside an installed server, set a separate `MASP_DATA_DIR` and unused `MASP_PORT`; see `DEPLOY.md`. Do not start a second process against the live database.

## Packaging and release

- Published entry points are **single-file esbuild bundles**: server `dist/cli.js` depends on `better-sqlite3` (13 or later since 0.12.8: it ships native builds and needs no install script, which npm 12 does not run by default); universal adapter `dist/cli.js`, `dist/relay.js` and `dist/relay-engine.js` ship with every host bundle and the catalog and have no runtime dependency (`@opencode/plugin` is types only and must stay so: a value import from it would put OpenCode's SDK back into every install). Private libraries, Hono, Zod and MCP SDK are inlined. Never add an unpublished runtime dependency.
- `npm run build` builds `shared` first, on purpose; the workspaces order would build `mainspace` before its dependency.
- `Dockerfile` builds the server image (`node:22-bookworm-slim`, non-root, `/data` volume, binds `0.0.0.0` inside the container only). Compose/Caddy supplies a topology example, not multi-user authorization or automatic credential provisioning. `DEPLOY.md` documents the native rollout and container/remote limitations.
- Distribution is **public** (owner, 2026-12-13; names 2026-12-15): `@masp-ai/server` and `@masp-ai/adapter` on the public npm registry, in the owner's `masp-ai` organization (npm refused the unscoped `masp` as too similar to existing names), published with provenance by `release.yml` using the `NPM_TOKEN` secret; the image on GHCR; tarballs on GitHub Releases. Releases up to 0.12.5 stay on GitHub Packages as `@kfhfardin/masp` and `@kfhfardin/masp-adapter`; nothing new goes there. A managed release installs the packages through npm aliases under `node_modules/@kfhfardin/`, the folders older releases used, so the launcher, service check and relay self-upgrade see one layout. Renaming or moving registries again needs the owner's decision.
- Releases: tag `v<version>` with both publishable package versions equal to it and the lockfile updated. `release.yml` publishes two packages/tarballs and GHCR (amd64, arm64), gated by recorded acceptance. `ci.yml` runs five jobs: gates, server integrations, the OpenCode and Claude Code harnesses, and Docker health; `parity.yml` runs the server, OpenCode, Claude Code and pinned-Codex contracts and the LLD 15 cross-host contract natively on Linux x64 and ARM64; macOS runs only in `release.yml`, on a `v*` tag, for what differs there (launchd lifecycle I17/I36/I38, Codex engine discovery I40, relay self-upgrade I47), and publication waits for it. Passing local tests is not publication or deployment; do not overwrite a published tag/artifact.

## Conventions

- Identifiers: `agt_`, `evt_`, `dsp_`, `sub_`, `msg_`, `sec_`, `inv_`, `req_`, `uwn_` (a usage warning) and LLD 15's `con_` (a connector), `crv_` (its revision), `csh_` (a share) and `gsc_` (a global secret revision) use UUIDv7 helpers (`ID_PREFIX` in `@masp/shared`). Typed-confirmation codes are `tcd_` + `randomUUID()`. The local Principal is `prn_local`; current approval IDs are `apr_` + `randomUUID()` (UUIDv4). Registration key tokens are `mk_` + base64url. Do not confuse those with platform credentials or session tokens.
- Timestamps: unix milliseconds, integers.
- Errors over HTTP: `{ "error": "CODE", ... }` with the codes in LLD §5.
- Logs: plugin lines are prefixed `[masp]`; server logs are JSON lines. Never log a key.
- Match the surrounding style; no comments where the code is obvious.
- Preserve MASP's README branding and presentation during documentation maintenance: the centered hero, “One Space to find them all…” tagline, Black Speech line, badges and navigable section structure. Refresh technical facts without removing that identity.
- Parse changed Mermaid diagrams before publishing documentation. Sequence-message semicolons are statement separators; use plain wording or a supported escape rather than a raw semicolon in a message label.
