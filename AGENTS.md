# MASP repository

Read this before changing anything. The design lives in `docs/`; this file is the working rules.

## What this repository is

One repository, one server, one adapter per platform, one contract:

| Package | Published as | Runs where | Purpose |
|---|---|---|---|
| `packages/mainspace` | `@kfhfardin/masp` (bin `masp`) | Its own process: `masp serve` | MainSpace: registry, ledger, HTTP API, UI, `masp setup` / `doctor` / `service`; bundles every adapter under `dist/adapters/` |
| `packages/adapters/opencode` | `@kfhfardin/opencode-masp` | Inside OpenCode, loaded from `opencode.jsonc` | OpenCode adapter: registers every OpenCode session as an Agent the moment it is created |
| `packages/adapters/claude-code` (0.4.0, designed in LLD Part C) | `@kfhfardin/claude-code-masp` | Spawned by Claude Code hooks, one process per event | Claude Code adapter: registers on `SessionStart` / `SubagentStart`, backfills from transcripts |
| `packages/adapter-core` (0.4.0) | `@masp/adapter-core` (internal, bundled) | Inside every adapter | Shared adapter logic: durable queue, activity reporter, client, handles |
| `packages/shared` | `@masp/shared` (internal, bundled) | Imported by all | The wire contract (Zod schemas), `Platform` enum, id helpers |

Adapters and the server share **only** `@masp/shared` and talk **only** over HTTP (registration, activity, discovery, dispatch and subspace routes). Never import one into the other. The server never branches on agent platform: a new platform is one enum value, one handle prefix and one adapter (LLD §1.2).

Shipped scope is **Box 1** (`docs/04-lld-box1-registration.md`, registration on every supported platform), **Box 2** (`docs/05-lld-box2-discovery.md`, agent discovery: the identity line and the active table in every session's context, the full directory and `masp_whoami` / `masp_agents` / `masp_describe`, self-set handle and summary, the live `working_on` line) and **Box 6 Part 1** (`docs/06-lld-box6-part1-dispatch.md`, dispatch: the Principal sends work to one agent, it reaches the model inside the session through the host channel, adapter duty D8, `masp_inbox` / `masp_ack`, every dispatch kept with a derived state). Tools run in process in OpenCode and over `/mcp` in Claude Code. No agent → agent messaging yet (Part 2), no waking an idle Claude Code session (Part 3), no spaces table, no keys beyond the agent key, no auth, loopback only, SQLite only. Do not add features from later boxes or parts.

## Non-negotiable design rules

Current local version 0.7.0 adds LLD 07 subspaces (Box 6 Part 2): messages, typed fields, encrypted one-time secrets, owner invitations/access requests, persistent membership, the dashboard and shared local-file locations. I28–I32 and M4 are approved. Additional mutations are the documented subspace lifecycle transitions; no inactivity-based removal and no deletion. A package version is not a published release until tagged through the release workflow.

- An Agent is a session with exclusive context (F-01). Every OpenCode session, **including subagent child sessions**, is an Agent (REG-7). Children carry `parent_agent_id`.
- Nothing is ever deleted. There is no `DELETE` statement in this codebase. The only `UPDATE`s are `linkWaitingChildren` (parent backfill), `touchAgent` (activity: `last_seen` moves forward, never back; mirrors `title` and `working_on`), `describeAgent` (the agent's own handle and summary, with `agent.described`) and the two conditional dispatch transitions `markDelivered` / `acknowledgeDispatch` (each only while its timestamp is NULL: once-only delivery is a database rule, not adapter memory).
- Every state change writes its ledger event in the same transaction. `agent.registered` = recorded; `agent.online` = alive now (actor is the Agent), written on live registration and on every offline → online transition caused by activity. A backfilled Agent gets no `agent.online` until it is seen active.
- Presence is **derived, never stored as truth**: an Agent is `online` if `last_seen` is within the active window (`MASP_ACTIVE_WINDOW_MIN`, default 10 minutes). The plugin reports OpenCode session activity events (throttled to one per session per 30 s) to `POST /v1/agents/{id}/activity`.
- The agent key is returned once and stored only as a SHA-256 hash. It never appears in logs, events, or list responses.
- Self-hosted first (F-22): no feature may depend on a third-party service. Box 1 depends on nothing but Node and a local file.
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
npm run check               # all of the above
npm run build               # emits dist/ for each package
```

Run the server locally: `npm run -w packages/mainspace dev` (listens on http://127.0.0.1:8787, data in `~/.masp`).

## Packaging and release

- Published packages are **single-file esbuild bundles**: `packages/mainspace/dist/cli.js` (runtime dependency: `better-sqlite3` only), `packages/adapters/opencode/dist/index.js` (runtime dependency: `@opencode/plugin` only), and `packages/adapters/claude-code/dist/hook.js`. `@masp/shared`, `hono`, `zod` and the server MCP SDK are inlined. Never add a runtime `dependencies` entry that is not on npm; `@masp/shared` is private.
- `npm run build` builds `shared` first, on purpose; the workspaces order would build `mainspace` before its dependency.
- `Dockerfile` builds the server image (`node:22-bookworm-slim`, non-root, `/data` volume, binds `0.0.0.0` inside the container only). `docker-compose.yml` + `Caddyfile` are the team topology. `DEPLOY.md` documents all three paths and how a human or an agent views the registry in each.
- Distribution is **private** for now: scoped `@kfhfardin/*` packages on GitHub Packages (`publishConfig.registry`), the image on GHCR, both inheriting the repository's visibility. Nothing goes to the public npm registry. Do not drop the scope or change the registry without the owner deciding to go public.
- Releases: tag `v<version>` with both `package.json` versions equal to it; `.github/workflows/release.yml` publishes to GitHub Packages, GHCR (amd64, arm64) and a GitHub Release using only `GITHUB_TOKEN`. `ci.yml` runs gates, server and plugin integration tests, and a Docker health check on every push.

## Conventions

- Identifiers: `prn_`, `agt_`, `evt_` + UUIDv7; key tokens `mk_` + base64url.
- Timestamps: unix milliseconds, integers.
- Errors over HTTP: `{ "error": "CODE", ... }` with the codes in LLD §5.
- Logs: plugin lines are prefixed `[masp]`; server logs are JSON lines. Never log a key.
- Match the surrounding style; no comments where the code is obvious.

## Approved consent foundation checkpoint

The owner approved local schema-v5 authentication/approval/consent work and private outcome notices. This commit adds the reusable services and tests; routes and both native host paths switch in the next functional commit. Participation approval belongs in each thread, never the dashboard. Once approved, ordinary room conversation is free. Conditional approval decisions/result consumption and append-only consent records extend the allowed persistence mutations. Do not deploy this transitional foundation.
