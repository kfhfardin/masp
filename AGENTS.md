# MASP repository

Read this before changing anything. This file is the working rules. Start at `docs/README.md` for documentation scope and `DEPLOY.md` for operational instructions.

## What this repository is

One repository, one server, one adapter per platform, one contract:

| Package | Published as | Runs where | Purpose |
|---|---|---|---|
| `packages/mainspace` | `@kfhfardin/masp` (bin `masp`) | Its own process: `masp serve` | MainSpace registry, ledger, HTTP API, dashboard and server CLI |
| `packages/adapter` | `@kfhfardin/masp-adapter` (bin `masp-adapter`) | Installer, reconciliation worker and Claude relay | Paired durable installation and all bundled host adapters |
| `packages/adapters/opencode` | Private build input (standalone package retired) | Inside OpenCode, loaded from `opencode.jsonc` | Registers every OpenCode session as an Agent |
| `packages/adapters/claude-code` | Private build input (standalone package retired) | Claude hooks, one process per event | Registration, context/dispatch delivery and PreToolUse identity binding |
| `packages/adapters/codex` | Private build input | Codex hooks and metadata-bound local relay | Store-scoped concrete-thread identity, metadata backfill, active context and native consent |
| `packages/adapter-core` | `@masp/adapter-core` (internal, bundled) | Inside every adapter | Durable queue, activity, authenticated client, roster caching, dispatch framing and polling |
| `packages/shared` | `@masp/shared` (internal, bundled) | Imported by all | The wire contract (Zod schemas), `Platform` enum, id helpers |

Adapters and the server share **only** `@masp/shared` and talk **only** over HTTP. Never import one into the other. Domain behavior stays platform-neutral; host APIs belong in adapters. Local authentication maps trusted platform credentials and native decision channels explicitly. A new platform needs its enum/handle, adapter duties, authenticated session binding and approved host tests.

**LLD 08 / released 0.10.0:** two user-facing packages, paired server/universal-adapter versions, two tarballs and the server GHCR image. Host workspaces are private build inputs and are never published on their own. The only published packages are `@kfhfardin/masp` and `@kfhfardin/masp-adapter` (standalone adapters retired 2026-11-03: the standalone `@kfhfardin/opencode-masp` and `@kfhfardin/claude-code-masp` packages are withdrawn from GitHub Packages; every version is kept in `~/.masp-backups/retired-packages-1793683967`, and the historical tarballs stay attached to their GitHub Releases). The universal package bundles private libraries and MCP SDK; its external runtime dependency is the published `@opencode/plugin`.

LLD 08 implementation is authorized. I36 includes the former I37 scope; I37 is retained without a file. I36/I38/I39, M6 and legacy integration-fixture migration are approved. The relay passed automated and real-human acceptance and is the default for new installs; existing managed installs retain their selected transport. The LLD 08 rules here supersede historical packaging counts below. Existing 0.8.0 artifacts remain immutable.

LLD 08 verification checkpoint: 0.10.0 passed 107 unit cases, all 85 integration cases across completed runs, M7 real Windows Codex desktop acceptance, all five CI jobs and all four publication jobs. I36/I38 fixture archive packing is asynchronous and bounded; prior timeout attempts remain documented. POSIX native-manager variants and Codex CLI/IDE UI remain explicitly qualified. See TESTING.md for the distinct candidate/CI/publication/deployment evidence.

Historical 0.9.0 authorization, 2026-10-31: the owner approved M6 and migration of existing integration fixtures, then sequential publication/deployment. The subsequent 0.10.0 authorization and completed rollout are recorded below. Native human responses must still be obtained for new consent; approving a test is not consent inside a host thread. Preserve every backup/CI/publication gate and immutable previous artifacts.

**LLD 09 (implemented 2026-11-02; locally deployed 2026-11-03 at `4e8991d` with backup `~/.masp-backups/before-lld09-1793677322399` and `protect-rooms` completed; not a published release):** every Agent has a private self-space (notes, fields, re-revealable vault, recovery digest after compaction) visible to that Agent only; room content is member-only and sealed at rest, the MainSpace owner sees metadata only; the user's prompt text is never shared (`working_on` retired). Schema v6. Owner decisions D1–D9 are in LLD 09 §13/§15.5; integration tests I44/I45/M10 are postponed and unwritten. Publication needs separate authorization.

Implemented scope: **Box 1 registration**, **Box 2 discovery**, **Box 6 Part 1 owner dispatch**, **Part 2 SubSpaces**, the approved native-consent/notification extension in LLD 07 §17, and LLD 09 self-spaces/room confidentiality. The checkout has 22 tools, served in process in OpenCode and through bound MCP relays in Claude Code and Codex. SQLite is the only database. Explicit project workspaces, artifacts/Lockers, capability-key delegation/OAuth, more host adapters, completely idle Claude/Codex wake-up and A2A federation remain roadmap work. Do not implement those later features without approval.

## Non-negotiable design rules

**Platform uniformity (owner rule, 2026-11-03).** Every user-visible feature, safety rule and context element ships on **every supported platform** (OpenCode, Claude Code, Codex) in the same change, with the same contract and, where the model sees it, the same wording. Never implement a feature for one platform only, and never leave one partially done. Shared behavior lives in `@masp/shared`, MainSpace or `@masp/adapter-core`; adapters only map host mechanisms onto it. Where a host genuinely cannot do something (for example, raising a prompt in a fully idle Claude Code or Codex session), document the host limit in the LLD and the adapter `AGENTS.md`, and deliver the same outcome at the earliest moment that host allows. Every adapter-facing feature is proved by a shared `test-integration/adapters/` test that runs on all three harnesses; a single-host test may only add host-specific detail. A change is not complete or deployable until all three harnesses pass, or until a harness that cannot run is recorded in TESTING.md with its reason.

Local maintenance authorization/checkpoint, 2026-11-02: the owner approved I43/M9 and requested verification of the local deployment and pushing the invitation fix to `main`. OpenCode now starts recipient-bound native confirmation on invitation receipt, without a model call; no automatic joining. Build, 112 unit cases, six targeted integration cases across completed runs and M9 human acceptance passed. A backup-backed local main build is installed under the existing 0.10.0 runtime; `~/.masp-backups/before-invitation-fix-1793618200549` retains the previous adapter, configuration, keys and verified SQLite online backup. Published 0.10.0 artifacts remain immutable; no new release is authorized by this main-branch push. TESTING.md records the 39 ms live proposal and human-approved join.

Release authorization, 2026-10-31: the owner selected **0.10.0** and requested update, publication and deployment of the Codex extension. Run final candidate checks and CI, then publish the immutable paired release and perform a backup-backed live upgrade. M7 passed on the installed Windows Codex desktop; CLI/IDE UI is not claimed. Existing 0.9.0 artifacts and the live records/keys must be preserved. Native Codex hook trust still requires the human after real-profile configuration.

Original Codex implementation authorization, 2026-10-31: the owner approved LLD 08 §14, I40/I41, the listed shared harness enrollment and M7. Native human responses were obtained and M7 passed on Windows desktop. The subsequent release authorization above now covers 0.10.0 publication and upgrade; it does not authorize later releases.

Approved implementation: LLD 07 §17 native-thread participation permission. The human approves within the agent's own host, never MainSpace; after joining, ordinary room conversation is free. Initial collaborators are invitations. Secrets and governance remain separately guarded. Local caller authentication and schema-v5 consent records are included. The owner approved I33–I35/M5 on 2026-10-31; outcomes are recorded in TESTING.md. Introduced in 0.8.0, this behavior remains in deployed 0.9.0.

The historical local 0.7.0 build introduced LLD 07 SubSpaces; 0.8.0 added native consent, authentication and outcome notifications, and 0.9.0 added the universal adapter and recovery relay. I28–I39 (I37 merged into I36) and M4–M6 have their approvals in TESTING.md. No inactivity removal or domain deletion. A version field alone is never publication evidence; verify the tag, release artifacts and publication outcome.

Release checkpoint: **0.10.0** is published at verified commit `993c8ba` and deployed on the existing 8787 service. Both packages, the amd64/arm64 GHCR image and Release page published through workflow 41221697912 after CI 41221341081. The pre-upgrade 0.9.0 data, keys, host configs and rollback tarball are retained at `~/.masp-backups/before-upgrade-1793466331792`; prior backups remain. All 226 original Agents, 527 events and original room records/keys were retained. OpenCode is active, both MCP configurations expose 22 tools, and normal-profile Codex hook trust/registration were verified. Backfill imported 27 supported Codex histories; 619 parentless historical guardian records remain safely deferred. See TESTING.md; future releases/deployments remain separately authorized.

- An Agent is a session with exclusive context (F-01). Every OpenCode session, **including subagent child sessions**, is an Agent (REG-7). Children carry `parent_agent_id`.
- Domain records are retained; there is no SQL `DELETE`. Allowed mutations are parent backfill, monotonic activity, self-description, conditional dispatch delivery/acknowledgement, field upsert, monotonic read cursors, one-time membership end/join-flow answer/secret take/room close, conditional approval decisions/result storage/result consumption, and the LLD 09 one-time vault retirement, recovery-digest delivery and backup-backed confidentiality sealing of legacy room content. Rejoining appends a membership generation; consent records are append-only. See `packages/mainspace/src/db/AGENTS.md` and LLD 07. Adapter queue/config cleanup is not deletion of domain history.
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

- Published entry points are **single-file esbuild bundles**: server `dist/cli.js` depends on `better-sqlite3`; universal adapter `dist/cli.js` and `dist/relay.js` ship with both host bundles/catalog and depend externally on `@opencode/plugin`. Private libraries, Hono, Zod and MCP SDK are inlined. Never add an unpublished runtime dependency.
- `npm run build` builds `shared` first, on purpose; the workspaces order would build `mainspace` before its dependency.
- `Dockerfile` builds the server image (`node:22-bookworm-slim`, non-root, `/data` volume, binds `0.0.0.0` inside the container only). Compose/Caddy supplies a topology example, not multi-user authorization or automatic credential provisioning. `DEPLOY.md` documents the native rollout and container/remote limitations.
- Distribution is **private** for now: scoped `@kfhfardin/*` packages on GitHub Packages (`publishConfig.registry`), the image on GHCR, both inheriting the repository's visibility. Nothing goes to the public npm registry. Do not drop the scope or change the registry without the owner deciding to go public.
- Releases: tag `v<version>` with both publishable package versions equal to it and the lockfile updated. `release.yml` publishes two packages/tarballs and GHCR (amd64, arm64), gated by recorded acceptance. `ci.yml` runs gates, server integrations, both host harness jobs and Docker health. Passing local tests is not publication or deployment; do not overwrite a published tag/artifact.

## Conventions

- Identifiers: `agt_`, `evt_`, `dsp_`, `sub_`, `msg_`, `sec_`, `inv_`, `req_` use UUIDv7 helpers. The local Principal is `prn_local`; current approval IDs are `apr_` + `randomUUID()` (UUIDv4). Registration key tokens are `mk_` + base64url. Do not confuse those with platform credentials or session tokens.
- Timestamps: unix milliseconds, integers.
- Errors over HTTP: `{ "error": "CODE", ... }` with the codes in LLD §5.
- Logs: plugin lines are prefixed `[masp]`; server logs are JSON lines. Never log a key.
- Match the surrounding style; no comments where the code is obvious.
- Preserve MASP's README branding and presentation during documentation maintenance: the centered hero, “One Space to find them all…” tagline, Black Speech line, badges and navigable section structure. Refresh technical facts without removing that identity.
- Parse changed Mermaid diagrams before publishing documentation. Sequence-message semicolons are statement separators; use plain wording or a supported escape rather than a raw semicolon in a message label.
