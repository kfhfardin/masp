# MASP repository

Read this before changing anything. This file is the working rules. Start at `docs/README.md` for documentation scope and `DEPLOY.md` for operational instructions.

## What this repository is

One repository, one server, one adapter per platform, one contract:

| Package | Published as | Runs where | Purpose |
|---|---|---|---|
| `packages/mainspace` | `@kfhfardin/masp` (bin `masp`) | Its own process: `masp serve` | MainSpace: registry, ledger, HTTP API, UI, `masp setup` / `doctor` / `service`; bundles every adapter under `dist/adapters/` |
| `packages/adapters/opencode` | `@kfhfardin/opencode-masp` | Inside OpenCode, loaded from `opencode.jsonc` | OpenCode adapter: registers every OpenCode session as an Agent the moment it is created |
| `packages/adapters/claude-code` | `@kfhfardin/claude-code-masp` | Spawned by Claude Code hooks, one process per event | Registration, backfill, context/dispatch delivery and PreToolUse identity binding; tools use MainSpace MCP |
| `packages/adapter-core` | `@masp/adapter-core` (internal, bundled) | Inside every adapter | Durable queue, activity, authenticated client, roster caching, dispatch framing and polling |
| `packages/shared` | `@masp/shared` (internal, bundled) | Imported by all | The wire contract (Zod schemas), `Platform` enum, id helpers |

Adapters and the server share **only** `@masp/shared` and talk **only** over HTTP. Never import one into the other. Domain behavior stays platform-neutral; host APIs belong in adapters. Local authentication maps trusted platform credentials and native decision channels explicitly. A new platform needs its enum/handle, adapter duties, authenticated session binding and approved host tests.

**LLD 08 checkout override (unreleased):** the owner selected two user-facing packages: `packages/mainspace` (`@kfhfardin/masp`, server-only) and `packages/adapter` (`@kfhfardin/masp-adapter`, universal installer/host bundles/optional Claude relay). The two host workspaces are now private build inputs; the historical three-package table above describes released 0.8.0. Future release workflow checks pair the server and universal-adapter versions, publish those two tarballs and GHCR, and require LLD 08 acceptance. The universal package bundles its private libraries and MCP SDK; its external runtime dependency is the published `@opencode/plugin`.

LLD 08 implementation is authorized. I36 includes the former I37 scope; I37 is retained without a file. I36/I38/I39, M6 and legacy integration-fixture migration are approved. The relay passed automated and real-human acceptance and is the default for new installs; existing managed installs retain their selected transport. The LLD 08 rules here supersede historical packaging counts below. Existing 0.8.0 artifacts remain immutable.

LLD 08 verification checkpoint: the migrated Windows suite passed 67 integration cases and 97 unit cases. M6 passed with the user's native approvals, ordinary conversation and Claude recovery without manual MCP reconnection. Config no-op formatting and Windows CIM port-ownership fixes are included. POSIX native-manager variants remain explicitly qualified. See TESTING.md for final candidate/CI/publication/deployment gates rather than treating local acceptance as publication.

Current authorization, 2026-10-31: the owner selected **0.9.0**, approved M6 and migration of existing integration fixtures, and requested sequential publication and deployment after all remaining validation passes. Earlier statements that M6/fixture migration lack approval are superseded. Native human responses must still be obtained; approval to perform M6 is not consent inside a host thread. Preserve every backup/CI/publication gate and immutable 0.8.0 artifacts.

Implemented scope: **Box 1 registration**, **Box 2 discovery**, **Box 6 Part 1 owner dispatch**, **Part 2 SubSpaces**, and the approved native-consent/notification extension in LLD 07 §17. The checkout has 22 tools, served in process in OpenCode and over stateful `/mcp` in Claude Code. SQLite is the only database. Explicit project workspaces, artifacts/Lockers, capability-key delegation/OAuth, more host adapters, completely idle Claude wake-up and A2A federation remain roadmap work. Do not implement those later features without approval.

## Non-negotiable design rules

Approved implementation: LLD 07 §17 native-thread participation permission. The human approves within the agent's own host, never MainSpace; after joining, ordinary room conversation is free. Initial collaborators are invitations. Secrets and governance remain separately guarded. Local caller authentication and schema-v5 consent records are included. The owner approved I33–I35/M5 on 2026-10-31, including private approval-outcome notifications; outcomes are recorded in TESTING.md. This work is released and locally deployed as 0.8.0.

The historical local 0.7.0 build introduced LLD 07 SubSpaces: messages, fields, encrypted secrets, admission workflows, persistent membership and Shared file locations. Released 0.8.0 adds native consent, authentication and outcome notifications. I28–I35/M4/M5 are approved. No inactivity removal or domain deletion. A package version is not a published release until its tag workflow completes.

Release checkpoint: 0.8.0 publication and installation are complete. The private release is tagged at verified commit `e86309a`; the existing 8787 login service runs 0.8.0/schema v5 with matching adapters. The pre-upgrade 0.7.0 state and rollback tarball are retained outside the live data directory. The authorized OpenCode upgrade is running 2.2.5; live native participation and ordinary message/field/read checks passed. Live cross-host conversation and deferred-notification checks remain pending. See TESTING.md. Future releases/deployments remain separate authorized operations; preserve each verification gate and backup.

- An Agent is a session with exclusive context (F-01). Every OpenCode session, **including subagent child sessions**, is an Agent (REG-7). Children carry `parent_agent_id`.
- Domain records are retained; there is no SQL `DELETE`. Allowed mutations are parent backfill, monotonic activity, self-description, conditional dispatch delivery/acknowledgement, field upsert, monotonic read cursors, one-time membership end/join-flow answer/secret take/room close, and conditional approval decisions/result storage/result consumption. Rejoining appends a membership generation; consent records are append-only. See `packages/mainspace/src/db/AGENTS.md` and LLD 07. Adapter queue/config cleanup is not deletion of domain history.
- Every state change writes its ledger event in the same transaction. `agent.registered` = recorded; `agent.online` = alive now (actor is the Agent), written on live registration and on every offline → online transition caused by activity. A backfilled Agent gets no `agent.online` until it is seen active.
- Presence is **derived, never stored as truth**: an Agent is `online` if `last_seen` is within the active window (`MASP_ACTIVE_WINDOW_MIN`, default 10 minutes). The plugin reports OpenCode session activity events (throttled to one per session per 30 s) to `POST /v1/agents/{id}/activity`.
- The agent key is returned once and stored only as a SHA-256 hash. It never appears in logs, events, or list responses.
- Self-hosted first (F-22): no MASP feature may require a third-party service. Current runtime state is SQLite plus local credentials/encryption keys, not just one portable database file.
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
npm install                 # once
npm run typecheck           # tsc -b across all packages
npm test                    # unit tests only (packages/*/test)
npm run test:integration    # approved integration tests only (test-integration/)
npm run test:registry       # fails if a test file is missing from TESTING.md or unapproved
npm run test:ratio          # prints real-code lines and unit-test count per package
npm run check               # typecheck + unit tests + test registry + ratio; not integrations
npm run build               # emits dist/ for each package
```

`npm run -w packages/mainspace dev` uses the normal environment/defaults. For development beside an installed server, set a separate `MASP_DATA_DIR` and unused `MASP_PORT`; see `DEPLOY.md`. Do not start a second process against the live database.

## Packaging and release

- Published packages are **single-file esbuild bundles**: `packages/mainspace/dist/cli.js` (runtime dependency: `better-sqlite3` only), `packages/adapters/opencode/dist/index.js` (runtime dependency: `@opencode/plugin` only), and `packages/adapters/claude-code/dist/hook.js`. `@masp/shared`, `hono`, `zod` and the server MCP SDK are inlined. Never add a runtime `dependencies` entry that is not on npm; `@masp/shared` is private.
- `npm run build` builds `shared` first, on purpose; the workspaces order would build `mainspace` before its dependency.
- `Dockerfile` builds the server image (`node:22-bookworm-slim`, non-root, `/data` volume, binds `0.0.0.0` inside the container only). Compose/Caddy supplies a topology example, not multi-user authorization or automatic credential provisioning. `DEPLOY.md` documents the native rollout and container/remote limitations.
- Distribution is **private** for now: scoped `@kfhfardin/*` packages on GitHub Packages (`publishConfig.registry`), the image on GHCR, both inheriting the repository's visibility. Nothing goes to the public npm registry. Do not drop the scope or change the registry without the owner deciding to go public.
- Releases: tag `v<version>` with all three publishable package versions equal to it and the lockfile updated. `release.yml` publishes three packages/tarballs and GHCR (amd64, arm64) using `GITHUB_TOKEN`. `ci.yml` runs gates, server integrations, both host harness jobs and Docker health on pushes to `main` and pull requests. Passing local tests is not a published release or an authorized live deployment.

## Conventions

- Identifiers: `agt_`, `evt_`, `dsp_`, `sub_`, `msg_`, `sec_`, `inv_`, `req_` use UUIDv7 helpers. The local Principal is `prn_local`; current approval IDs are `apr_` + `randomUUID()` (UUIDv4). Registration key tokens are `mk_` + base64url. Do not confuse those with platform credentials or session tokens.
- Timestamps: unix milliseconds, integers.
- Errors over HTTP: `{ "error": "CODE", ... }` with the codes in LLD §5.
- Logs: plugin lines are prefixed `[masp]`; server logs are JSON lines. Never log a key.
- Match the surrounding style; no comments where the code is obvious.
- Preserve MASP's README branding and presentation during documentation maintenance: the centered hero, “One Space to find them all…” tagline, Black Speech line, badges and navigable section structure. Refresh technical facts without removing that identity.
- Parse changed Mermaid diagrams before publishing documentation. Sequence-message semicolons are statement separators; use plain wording or a supported escape rather than a raw semicolon in a message label.
