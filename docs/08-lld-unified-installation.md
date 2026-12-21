# MASP Low-Level Design — Universal Adapter and Installation

**Document 8** · current design as of release 0.11.9 · Not re-reviewed since 0.11.9: the current release is 0.13.0 (schema v13, 25 tools on every host); later changes are specified in LLDs 11 to 16, all released, and marked by the amendment notes below

This document specifies MASP's two-package distribution, the universal installer `masp-adapter`, the durable runtimes and relays it manages, the Codex extension (§14) and Linux/macOS parity (§15). Test status and release or deployment evidence live in [TESTING.md](../TESTING.md). Operational steps live in [DEPLOY.md](../DEPLOY.md).

## 1. Decision and user experience

MASP publishes exactly two user-facing packages to the public npm registry (GitHub Packages, under `@kfhfardin/*`, up to 0.12.5):

| Package | Executable | Responsibility |
|---|---|---|
| `masp` | `masp` | MainSpace server, SQLite, HTTP/MCP API, dashboard, server service lifecycle and server maintenance commands |
| `masp-adapter` | `masp-adapter` | Universal installer, host discovery, every supported host adapter, repair/upgrade orchestration and the MCP recovery relays |

The normal entry point is:

```sh
npx --yes @masp-ai/adapter@<release> setup
```

`<release>` is a published paired release, for example `0.13.0`. In the adapter CLI, omitting `setup` performs the same operation. There are no separate host packages to install. On a fresh local installation this command installs the matching MainSpace runtime, starts its service and configures every compatible detected host.

```text
User runs one adapter command
  -> discover installed supported hosts
  -> stage the matching server and universal adapter runtimes
  -> start or verify one MainSpace
  -> configure OpenCode when present
  -> configure Claude Code when present
  -> configure Codex when present on a supported engine, 0.165.0 or newer (0.x) (§14)
  -> verify and report any remaining activation step
```

“Universal” describes one distribution containing several host-specific implementations. OpenCode needs an in-process plugin, Claude Code needs hooks and MCP, and Codex needs trusted hooks and a metadata-bound MCP relay. They share a wire contract and the adapter-core mechanics, not a fabricated common host API.

### 1.1 Registry and naming

Since 0.12.8 the packages are `@masp-ai/server` and `@masp-ai/adapter` on `https://registry.npmjs.org`, in the owner's `masp-ai` organization, published with provenance (owner decisions, 2026-12-13 and 2026-12-15; npm refused the unscoped `masp` as too similar to existing names); no credentials or scope routing are needed. A managed release installs them through npm aliases (`@kfhfardin/masp-adapter@npm:@masp-ai/adapter@<version>`), which npm resolves by their `@masp-ai` target, so an old `@kfhfardin` registry line does not affect them, so they land in `node_modules/@kfhfardin/`, the folders 0.12.5 and earlier used: the launcher, the service process check and a running relay's self-upgrade see one layout across old and new releases, and the name checks accept both names. Releases up to 0.12.5 stay on GitHub Packages. `--yes` accepts npm's package-execution prompt. It does not approve room participation, secrets, host trust prompts or an unrelated coding-tool upgrade.

The GHCR image `ghcr.io/kfhfardin/masp` serves server and container users. It is not a third npm package and does not configure applications on the host machine.

The former standalone adapter packages `@kfhfardin/opencode-masp` and `@kfhfardin/claude-code-masp` were retired and removed from the registry in 0.11.0. Their code lives on as the private build inputs under `packages/adapters/`.

### 1.2 Supported hosts

| Host | Thread integration | Support |
|---|---|---|
| OpenCode | In-process V2 plugin and native permission API | Supported; catalog minimum 2.2.0, tested 2.2.0 and 2.2.5 |
| Claude Code | Seven hooks, `PreToolUse` caller binding, stdio recovery relay (default) or direct HTTP MCP | Supported; catalog tested 2.1.316 |
| Codex desktop on Windows | Trusted Codex hooks and metadata-bound MCP relay | Supported on engine 0.165.0 or newer (0.x) (verified on `0.165.0-alpha.1.2`, `0.166.0-alpha.5.1`, `0.166.0` and `0.177.1`) |
| Codex CLI and IDE UI | Same local configuration | Not claimed; no surface-specific acceptance |
| Remote/cloud Codex or ordinary ChatGPT web conversations | Would need separate remote identity, callback and lifecycle design | Outside this design |

Setup installs every detected **compatible and supported** host by default. Unsupported or unverified surfaces are reported without being marked ready. A new host needs approved identity binding, native consent and a harness before it enters the catalog. A ChatGPT login authenticates Codex to its model provider. It does not identify a MASP Agent or approve SubSpace membership.

Every feature ships on all three hosts in the same change, with the same contract and wording (platform-uniformity rule, [AGENTS.md](../AGENTS.md)). Where a host limits timing, its limit is documented here and the same outcome is delivered at the earliest moment the host allows.

## 2. Background

Release 0.8.0 published three packages: the server and one adapter package per host, and its server CLI installed hosts itself. Release 0.9.0 consolidated this into the two packages above: host installation moved from the server's `masp setup` into the universal adapter, the server artifact stopped bundling host adapters, the service launcher was pinned to a durable runtime, and the release pipeline began publishing two packages. Release 0.10.0 added Codex to the same package; 0.11.0 retired the standalone adapter packages.

Two operational gaps shaped the design:

1. A long-running service must not depend on an `npx` cache directory that can be removed.
2. Claude's direct HTTP MCP connection can stay failed after its bounded reconnect attempts while its hooks keep working. The [Claude MCP reference](https://code.claude.com/docs/en/mcp#automatic-reconnection) documents those bounded interactive retries. A stable local relay (§9) solves this; a package rename could not.

## 3. Requirements

| ID | Requirement |
|---|---|
| UI-01 | Exactly two first-party user-facing npm distributions, with one documented adapter setup command |
| UI-02 | Default setup handles every compatible detected supported host, without per-host package installation |
| UI-03 | Local first-run setup bootstraps one matching MainSpace and origin-bound credentials |
| UI-04 | Service, hooks, plugins and relay continue working after the original npm cache is removed |
| UI-05 | Repeated setup is idempotent and preserves unrelated host settings, adapter queues and all domain records |
| UI-06 | Version and native-consent capability are checked before a host is reported configured |
| UI-07 | A managed installation can reconcile a newly installed supported host without reinstalling MASP |
| UI-08 | MainSpace downtime does not permanently remove Claude's locally advertised tools; reconnect requires no user command after transient recovery |
| UI-09 | Transport recovery cannot replay an uncertain mutation, consume a secret twice or grant consent |
| UI-10 | Upgrade stages artifacts before downtime, backs up full state and can resume after a partial installer failure |
| UI-11 | Diagnostics distinguish configured, active, disconnected, incompatible and awaiting-user-action states |
| UI-12 | Existing agents, parent links, SubSpaces, membership generations, consent, keys and delivery cursors survive migration |

The installation unit is the current OS user and the selected MASP data directory. It is not an all-users administrator install. Configuration belonging to another user, another WSL home or a remote machine is never silently changed.

## 4. Package and source layout

```text
packages/
  mainspace/                  published as masp
  adapter/                    published as masp-adapter
    src/cli.ts                installer entry point and command dispatch
    src/catalog.ts            immutable release catalog validation
    src/relay.ts              stdio relay entry (Claude, and Codex with its binding)
    src/install/              coordinator, runtime staging, service control, state, policy, process helpers
    src/hosts/                opencode.ts, claude.ts, codex.ts and shared config editing
    src/relay/                relay server, recovery policy and the local tool catalog
  adapters/
    opencode/                 private build input: in-process plugin
    claude-code/              private build input: hook process
    codex/                    private build input: hooks, identity, discovery and relay binding
  adapter-core/               private shared adapter mechanics
  shared/                     private wire contracts
```

Every package and source directory has an `AGENTS.md`. Tests live outside `src/`. Host detection and configuration live in host-specific modules; the coordinator iterates hosts and contains no platform-specific mutation chain.

Universal adapter tarball:

```text
package.json                     bin: masp-adapter
dist/cli.js
dist/relay.js
dist/catalog.json
dist/adapters/opencode/index.js
dist/adapters/opencode/package.json
dist/adapters/claude-code/hook.js
dist/adapters/codex/hook.js
dist/adapters/codex/binding.js
```

The server tarball contains `dist/cli.js`, the schema and the dashboard/server code. Server and adapter never import each other's source or runtime modules: installation coordination uses documented server CLI commands (`verify-state`, `service`), and runtime communication uses HTTP. Only the private shared libraries are bundled across that boundary.

Since 0.12.8 the universal package has no runtime dependency: the OpenCode plugin imports `@opencode/plugin` for types only (`Plugin.define` returns its argument), so a user with only Claude Code or Codex never downloads OpenCode's SDK. The MCP SDK and private shared packages are bundled. The server depends on `better-sqlite3`, a native module that must be installed for the target Node, OS and architecture; copying a JavaScript bundle alone is insufficient. Neither tarball may depend on an unpublished `@masp/*` package.

### 4.1 Release catalog

`packages/adapter/build.mjs` generates `dist/catalog.json` during the build. It is immutable package content, not downloaded configuration. It records:

- `version` and `serverVersion`, which must be equal (exactly paired releases; `loadCatalog` rejects an unpaired catalog).
- The wire compatibility identifier.
- SHA-256 hashes of `cli.js` and `relay.js`, and of the paired server's `cli.js` and `schema.sql`.
- Per host: minimum version, maximum major version, tested versions and the hashes of its bundled adapter files.

Detection (`detectOpenCode`, `detectClaude`, `detectCodex`) returns evidence — detected, version, active — rather than a boolean based on a leftover config directory. `planHost` turns that evidence into a status (§5.1), `patchHostConfig` computes the owned configuration edit, and `doctor` re-verifies. Private host workspace versions are internal build metadata, not release choices.

## 5. CLI contract

| Command | Behavior |
|---|---|
| `masp-adapter` / `masp-adapter setup` | Install or repair the invoking release for all detected hosts; bootstrap a local server when absent |
| `setup --platform opencode\|claude-code\|codex` | Limit this invocation to one host, retaining previously configured hosts |
| `setup --server <origin>` | Attach to the given MainSpace origin; no remote service management or automatic remote credential acquisition |
| `setup --plan` | Read-only plan: versions, host statuses, affected files and runtime path |
| `setup --no-service` | Configure against an already running matching server; never launch another |
| `setup --claude-transport http\|relay` | Choose Claude's MCP transport. New installs default to `relay`; an existing install keeps its recorded choice |
| `setup --no-watch` / `--watch` | Disable or enable the per-user reconciliation worker (enabled by default) |
| `setup --resume` | Continue an interrupted operation recorded in the journal, with the same release and server |
| `masp-adapter upgrade` | Explicitly upgrade the managed server and adapter to the invoking package's paired version, for all managed hosts (`--platform` is refused) |
| `masp-adapter doctor` | JSON report of runtime, per-host status, credentials, transport, live relays, Codex hook trust and the reminder that native acceptance needs a human |
| `masp-adapter reconcile` | Detect new compatible hosts and repair owned drift using the installed version, without fetching anything |
| `masp-adapter disable <platform>` | Record an explicit exclusion and remove only installer-owned entries for that host |
| `masp-adapter enable <platform>` | Clear the exclusion and reconcile that host |
| `masp-adapter watch` | Per-user reconciliation worker, using the same bounded operations as `reconcile` (§7.3) |
| `--json` / `--version` / `--help` | Machine-readable result, release version, usage |

Interactive terminals get a short per-host receipt and one next step. Piped output and `--json` print the machine-readable result.

The server CLI keeps:

- `masp setup` — a compatibility command that delegates to an installed matching universal adapter or prints the exact `npx` command. It never downloads a package or imports adapter code.
- `masp doctor` — server-only diagnostics, pointing to `masp-adapter doctor` for hosts.
- `masp verify-state <db> [--baseline <backup-db>] | --runtime-only` — read-only integrity, native-module and retained-record checks used by the installer.
- `masp protect-rooms --backup-dir <empty-dir>` — the one-time room-confidentiality migration for rooms created before 0.11.0 ([LLD 09 §15.6](09-lld-self-space.md)). The installer does not run it; the owner runs it once with the service stopped.

If a different server version is already running, setup stops and reports that the explicit `upgrade` command is required. Setup alone never swaps an unrelated healthy service. Downgrades are refused; returning to an older release requires explicit backup restoration. Host application upgrades are always separate, user-authorized operations.

Exit codes: `0` = configuration completed and at least one host is configured; `1` = failed operation; `2` = invalid input; `3` = partial result or user action required (no configured host, or any host `incompatible`, `version_unknown` or `config_conflict`; for `doctor`, any failed check). `configured_pending_activation` is a completed configuration, not a failure and not a native-consent pass.

### 5.1 Host statuses

| Status | Meaning |
|---|---|
| `disabled` | Explicitly excluded with `disable` |
| `not_installed` | No executable or configuration evidence |
| `config_conflict` | A MASP-owned entry in a host file differs from what the installer would write, or the file can no longer be patched; reconciliation reports it instead of overwriting. A host's own rewrite of the rest of the file is not a conflict |
| `version_unknown` | Evidence exists but no parseable version (for example, a config directory only) |
| `incompatible` | Below the host's floor, or (Codex only) of a newer major than its newest tested engine |
| `ready_to_configure` | Transient plan state for an active, compatible host |
| `configured_pending_activation` | Owned configuration and credentials are installed; the host must load them (reload, reconnect, or hook trust in Codex) |

## 6. Durable local installation

Let `D` be `MASP_DATA_DIR` (default `~/.masp`):

```text
D/
  masp.db                      domain data and SQLite sidecars
  owner.key                    local owner key
  adapter-<platform>.key       platform adapter keys
  secret.key                   encryption key for secrets and sealed room content
  opencode/                    adapter state and origin-bound auth.json
  claude-code/                 queue, mappings, cursors, auth.json and meta.json
  codex/                       auth.json, stores/<uuid>.json enrollments, threads/<store>/<native-id>/ state
  install/
    state.json                 managed release, server, runtime, Node path, transport, exclusions, host records with file hashes
    operation.json             resumable operation journal; no credentials
    lock/                      exclusive installer ownership (owner.json with PID and start time)
    watch.lock                 single reconciliation-worker ownership
    relays/<pid>.json          live relay state reports read by doctor
  runtime/
    releases/<version>/        durable npm prefix with the server and adapter packages (<version>-client for remote attachment)
    adapter-launcher.cjs       stable launcher for hooks, relays and the worker
```

Backups are written **outside `D`**, in a sibling `<D>-backups/` directory (for the default, `~/.masp-backups/`): `before-upgrade-<time>/` for full backups and `config-<time>-<pid>/` for configuration-only repairs. The journal records their absolute paths. Backups and previous runtimes are kept until the owner prunes them. Installer state is not domain history and does not change SQLite retention rules.

### 6.1 Staging from npx

1. The `npx` process reads its own catalog and version. If the running Node executable lives in an npm/npx cache, setup stops: a durable Node runtime must be installed first.
2. It takes the exclusive installer lock for `D`. A second invocation reports the lock instead of racing writes; a stale lock is removed only after checking the journal and that the original process has exited.
3. It runs npm with argument arrays and the user's registry configuration to install the exact adapter (and, for local installs, server) versions into a staging prefix beneath `D/runtime/releases`.
4. It validates package names and versions, catalog equality, every bundled file hash, the server file hashes, lockfile integrity entries and native-module loading (`masp verify-state --runtime-only`). Download, registry-authentication or native-dependency failures stop the operation before any downtime.
5. It renames the complete stage to `releases/<version>`. An existing directory for that version is validated, never overwritten.
6. Launchers use durable absolute paths. No service, hook or MCP command runs `npx` or references its cache.

The stable launcher `adapter-launcher.cjs` reads `install/state.json` to find the committed runtime, which must resolve to a direct child of `<data>/runtime/releases` (anything else is refused before any code loads), and loads one of its entries: `hook` (Claude hook), `relay` (Claude relay), `codex-hook <store>`, `codex-relay <store>`, `watch` or `cli`. It sets `MASP_DATA_DIR` and `MASP_SERVER`; for Codex actions it also sets the store ID and selects the Codex binding. It resolves files only; it never reads domain data or approves tools. The MainSpace service is pinned to the server runtime explicitly and changes only at the controlled upgrade step. State writes use temporary files and atomic rename.

Host processes already running old code keep it until their supported reload or reconnect path completes, so old release directories are kept.

## 7. Setup, upgrade and recovery transaction

Journal phases:

```text
planned -> staged -> [stopping] -> backed_up -> server_ready
        -> hosts_configured -> verified -> committed
failure at any phase -> error recorded in operation.json; continue with --resume
```

An uncommitted journal blocks new operations until the user resumes it with the same release and server. Resuming never rolls an older binary onto data a newer server has migrated.

### 7.1 Fresh local setup

1. Detect host executables, versions and configuration; resolve `D`, the server origin and the paired release.
2. Stage the durable runtime (§6.1) and back up the host configuration files that will change.
3. Start the server from the staged runtime through its service CLI and wait for `/healthz` to report the expected version.
4. MainSpace creates its own owner and platform keys. The installer writes origin-bound `auth.json` files for each configured host from the matching local keys, never printing them.
5. Apply every compatible host plan, preserving foreign configuration, and record each owned file's hash.
6. Verify health, save `state.json`, install the reconciliation worker for the managed-all-hosts policy and commit.
7. Start history backfill: Claude in the background, Codex before setup returns (§14.5). OpenCode backfills from the plugin.

No supported host found is a clear partial result (exit `3`): the server is installed but no adapter is called configured. The worker stays enabled so a host installed later is picked up.

### 7.2 Existing installation and explicit upgrade

- Existing direct-HTTP Claude entries, earlier hook paths, `~/.masp/opencode` plugin paths and references to the retired standalone packages are recognized as owned migration inputs. Per-host durable state stays in place.
- The paired release is staged and validated before anything stops.
- Only the identified MainSpace process is stopped: its PID, port and full runtime path must match. The installer never kills all Node, OpenCode, Claude or Codex processes and stops the upgrade if ownership or shutdown is uncertain.
- With the service stopped, the complete data directory, host configuration files, an external `MASP_SECRET_KEY` when used and the previous server artifact are copied to `before-upgrade-<time>/`, with a manifest. SQLite integrity of the copy is verified.
- The new server starts on the existing data directory and runs its forward migrations. Its health and version are checked, then `masp verify-state --baseline` compares retained records against the backup before host configuration changes.
- Host files are applied only if they still match their planned preimage. If the user edited a file meanwhile, the operation fails with a conflict instead of overwriting it.
- Phase completion requires observed evidence, not just a prior subprocess exit code.

Configuration-only repairs back up only the files they change; they never treat a copy of a live SQLite file as a consistent backup.

Before a database migration, recovery can keep the previous runtime and configuration. After migration, an old binary is never pointed at the new database. Restoring the pre-upgrade snapshot is an explicit recovery choice when new domain writes exist; no automated restoration discards new conversations.

After an upgrade from a release before 0.11.0, the owner runs `masp protect-rooms --backup-dir <dir>` once with the service stopped to seal older rooms ([LLD 09 §15.6](09-lld-self-space.md)).

### 7.3 Newly installed hosts

`masp-adapter watch` runs as a per-user login service: a hidden Startup-folder entry on Windows, the `dev.masp.adapters` launchd agent on macOS and the `masp-adapters.service` systemd user unit on Linux. (MainSpace has its own login service, installed through `masp service install`.) It reconciles immediately and then every 60 seconds, using the same lock as setup and upgrade. It only installs supported, compatible hosts from the already installed paired release; it never downloads MASP or a host application. If MainSpace is unavailable, the round returns `mainspace_unavailable` and retries on the next round. When `state.json` names a newer release (after an `upgrade`), the worker exits and relaunches through the launcher on that release.

Explicit `disable` entries persist. A user-removed or user-changed owned entry is reported as `config_conflict` rather than reinserted; `enable` or an explicit `setup` adopts it again. Drift is judged on the owned entries only (would the installer's patch change the file?), never on a whole-file digest: hosts rewrite their own files (Claude Code rewrites `~/.claude.json` on nearly every turn) and that is not a conflict. The digests in `state.json` remain evidence of what was last written. Each host's own trust and reload prompts remain the host's responsibility. The worker never opens rooms or wakes idle agents.

## 8. Host application and capability checks

### 8.1 OpenCode

- Detection prefers the running OpenCode service (its local registration and `/api/info` version, which counts as active), then the CLI or desktop binary version.
- Configuration is one plugin entry in `opencode.jsonc` whose `package` is the durable `dist/adapters/opencode` directory and whose options carry `server` and `dataDir`. Older MASP-owned entries — earlier paths and the retired `opencode-masp` package — are replaced; other plugin options are preserved.
- The plugin registers sessions and serves the 22 tools in process with the native permission API. Registration support alone does not prove participation support: a 2.0.28 host lacked the native permission API that 2.2.x provides, so the catalog minimum is 2.2.0.
- Unknown versions or capabilities are reported honestly and never marked configured. Restarting the application is the user's choice.

> **Amended by LLD 15 (§6.1; released in 0.12.5):** The plugin serves 25 tools in process: `masp_tool_find`, `masp_tool_call` and `masp_tool_share` are added. The plugin reaches the same MainSpace connector operation over HTTP.

### 8.2 Claude Code

- Seven hooks are installed in `~/.claude/settings.json` (or under `CLAUDE_CONFIG_DIR`): `SessionStart`, `SubagentStart`, `UserPromptSubmit`, `Stop`, `SubagentStop`, `SessionEnd` and `PreToolUse`. `SessionStart`, `UserPromptSubmit`, `Stop` and `PreToolUse` are synchronous; the others are asynchronous. `PreToolUse` binds each MASP tool call to the actual session or subagent.
- One `masp` MCP entry in `~/.claude.json` uses the durable Node executable and the launcher's `relay` action (default), or `{type: "http", url: <server>/mcp}` with `--claude-transport http`. The entry contains no owner or platform keys. An existing `masp` entry that points elsewhere is a conflict, not overwritten.
- Claude starts one relay process per MCP client connection; all of them talk to the one shared MainSpace.
- Unrelated hooks, MCP servers and scopes are preserved; no same-name entries are created in several scopes.
- A running Claude process may need one native MCP reconnection to adopt a changed entry. Setup reports this; it cannot rewrite a running client's connection. Once the relay is active, MainSpace outages are handled by the relay (§9).

### 8.3 Codex

Codex uses a dedicated hook adapter and relay binding, not the Claude hook with a renamed platform. Hook trust, thread identifiers, caller binding and delivery all differ. See §14.

## 9. Relay connection recovery

The relay maintains transport availability. It is not an Agent, has no authority to consent and is not a second domain server. Claude uses it directly; Codex uses the same relay with its metadata binding (§14.6).

```text
Claude session / subagent
  -> PreToolUse hook binds that caller's token
  -> Claude MCP client
  -> local stdio relay (stable process, local tool catalog)
  -> authenticated tool calls over HTTP MCP
  -> one MainSpace, existing domain and consent services

MainSpace elicitation request
  -> relay maps it to the originating downstream call
  -> host native form
  -> the user's answer returns along the same request mapping
```

### 9.1 Downstream availability

The relay answers MCP initialization, ping and tool listing locally from the shipped catalog, using the same generated schemas as MainSpace, so tools stay advertised while MainSpace is starting or down. It advertises form elicitation upstream only when the downstream client supports it.

Logs go to stderr, never stdout. On stdin closure it cancels outstanding operations and exits without touching MainSpace. Each relay writes its state to `D/install/relays/<pid>.json` for `doctor`. The guarantee covers **MainSpace outages while the relay and host stay alive**; if the relay process itself dies, an interactive client may need to reconnect.

### 9.2 Upstream state machine

| State | Meaning / action |
|---|---|
| `connecting` | Initialize a new upstream MCP session and negotiate capabilities |
| `ready` | Forward calls and route server-to-client elicitation |
| `retry_wait` | Network refusal, timeout, 408/429 or 5xx: retry with jittered exponential delay from 1 s, capped at 30 s |
| `session_lost` | Stale transport ID (404): discard it and initialize a new session |
| `auth_required` | 401/403: stop retrying; requires credential repair and a restart |
| `incompatible` | Other 4xx (version, catalog or wire mismatch): refuse business calls until repaired |
| `closed` | Downstream closed; the relay exits |

Transient retries continue for the relay's lifetime and reset after a successful handshake. Only one reconnect loop runs per relay. One process-wide connection does not mean one Agent: every call keeps its own hook- or metadata-bound identity, including subagents and child threads. The relay never caches “the last Agent”.

Calls made while unavailable return a structured tool error promptly — `MAINSPACE_UNAVAILABLE`, `AUTH_REQUIRED` or `INCOMPATIBLE_RELEASE` — and tools stay advertised. There is no hidden queue of business operations; the registration and activity queues remain the adapter-core mechanism. A Codex call that arrives during the relay's initial connection waits for that first connection instead of failing.

### 9.3 In-flight calls, cancellation and secrets

- The relay forwards **one business call at a time**. A concurrent call gets `RELAY_BUSY`. This keeps every reverse elicitation unambiguously tied to its caller.
- MCP request mapping, cancellation and progress are preserved in both directions. Native elicitation uses the downstream client's real request/response path, never a relay-authored approval.
- A connection break after a call was sent returns `OUTCOME_UNKNOWN`. The relay never replays it on a fresh session. Reads are not replayed either: some advance cursors or consume one-time secret results. Only initialization, ping and tool listing are retried.
- The relay never persists secret results or raw tool payloads. If a secret was consumed before the failure, the uncertainty is reported and the existing explicit handoff/reissue policy applies.
- A pending approval lost with the connection stays pending in MainSpace; the agent can resume it after recovery, with fresh native confirmation when needed. A late answer from an invalidated request mapping is never retargeted to a new call.
- Membership consent lives in MainSpace. Reconnection neither renews nor revokes it, and ordinary entitled conversation resumes without a new prompt.

> **Amended by LLD 15 (§6.4, §11; released in 0.12.5):** `masp_tool_find` and `masp_tool_call` never raise a form, so the relay lets them run concurrently with each other and with one ordinary MASP call (spike S6). Every other business call keeps the one-at-a-time rule. The stale-session fault of LLD 15 §13 must be closed first.

## 10. Diagnostics and readiness

`masp-adapter doctor` prints JSON and reports these separately:

| Field | Evidence |
|---|---|
| `version`, `runtime` | Installed release and whether the durable runtime still matches the catalog hashes |
| `server` | `/healthz` result and version, or `unavailable` |
| `hosts` | Per-host status from §5.1, recomputed from current evidence and owned-file hashes |
| `credentials` | Per configured host: whether `auth.json` exists and is bound to the configured origin |
| `transport`, `relays` | Claude transport choice and each live relay's state, version, server, attempt count and update time |
| `codex` | Store ID and hook state: `trusted`, `awaiting_hook_trust`, `metadata_unavailable` or `store_enrollment_required` |
| `nativeAcceptance` | Always `requires_human_verification`; `doctor` never fabricates a human check |

`ok` is true only when the runtime verifies, versions match, every configured host's credentials are origin-bound and no host is `config_conflict`, `version_unknown` or `incompatible`.

“Configured” is not “connected”: a fresh standalone check does not prove that an already running interactive session reconnected, and an API capability check does not prove that a human saw and answered a form.

## 11. Release and migration policy

1. Each release has a new version. Published tags and artifacts are never rebuilt, retagged or overwritten.
2. Both publishable manifests carry the release version and the lockfile is updated. Host workspaces are private build inputs.
3. `release.yml` publishes `@masp-ai/server` and `@masp-ai/adapter`, attaches exactly those two tarballs to the GitHub Release and pushes the amd64/arm64 GHCR image. Release notes show the universal adapter command first.
4. Tagging is gated on paired versions, catalog integrity, package-content checks, the host harnesses and recorded acceptance (`scripts/verify-release.mjs` checks the required TESTING.md approvals and acceptance lines).
5. Registries are not transactional. If one publication fails, the successful one is not overwritten: repair only the missing publication from the same verified commit, or release a new paired version if bytes must change.
6. A user's local installation is migrated only after artifact verification, through §7.

A universal install leaves any older global `masp` package in place until the user removes it; service and host entries point to the durable runtime. The installer never uninstalls unrelated global packages.

## 12. Verification scope

Approvals, status and results are recorded in [TESTING.md](../TESTING.md).

| Case | Unique responsibility |
|---|---|
| I36 | Two-package bootstrap and multi-host reconciliation: package/version contract, cache independence, detection, repeated setup, later host installation, exclusions and activation reporting |
| I37 | Merged into I36; no file, and the ID is never reused |
| I38 | Staged paired upgrade, exclusive operation ownership, configuration conflicts, stopped-state backup and interrupted-phase recovery |
| I39 | Relay outage and session-loss recovery, advertised tools, reverse elicitation, cancellation, caller isolation and no uncertain-call replay |
| M6 | Real one-command setup and native UI on OpenCode and Claude Code, then MainSpace downtime longer than Claude's own retry window without manual reconnect |
| I40, I41, M7 | Codex installation/identity, metadata binding and three-host human acceptance (§14.10) |
| I42, M8 | Linux/macOS session persistence and native-human acceptance (§15.4) |

Fixtures use loopback registries and deterministic local model endpoints. The native-module and cache-removal case uses a real target-platform install, not a source import. Unit targets are the core functions named in each directory's `AGENTS.md`: `planHost`, `patchHostConfig` and `classifyFailure` in this package.

## 13. Scope limits

The installer delivers two clear distributions, one setup command, every detected supported host configured, durable runtimes and backend recovery. It does not:

- Support every editor or host surface (§1.2).
- Automate host-side trust prompts, MCP reconnection in already running clients or application restarts.
- Upgrade host applications or MASP on a timer.
- Provision credentials for remote MainSpaces; remote attachment requires origin-bound credentials already in place.
- Run the one-time `protect-rooms` migration (§7.2).

## 14. Codex extension

### 14.1 Scope and acceptance contract

One Codex conversation with its own context is one Agent. A turn, browser tab, model choice, OS process, ChatGPT account and Codex session-tree root are not Agent identities. Users can ask any supported agent to find peers and collaborate in the same SubSpace across **OpenCode, Claude Code and Codex**.

| Responsibility | OpenCode | Claude Code | Codex |
|---|---|---|---|
| Live registration | Native session events | Session/subagent hooks | Root `SessionStart` and child-aware hooks, resolved through native thread metadata |
| Context | Per-request context hook | Synchronous hook context | `SessionStart`/`UserPromptSubmit` additional context |
| Tool identity | In-process calling session | `PreToolUse`-bound MCP token | Reserved per-call Codex metadata at the enrolled relay, translated to MASP authentication |
| Human participation | Forced native permission | Native MCP form | Native MCP form, separate from hook trust |
| Backend recovery | Authenticated HTTP retry/polling | Persistent local stdio relay | Same relay with the Codex binding |
| Completely idle delivery | Synthetic context wakes the session | Next hook (start, prompt) or bounded `Stop` continuation | Next hook (start, prompt) or bounded `Stop` continuation |

All three share the same retained SubSpaces, fields, file references and secret/consent rules. A transport never grants another platform's identity or membership.

| ID | Requirement |
|---|---|
| CX-01 | Codex is a private adapter build input inside the universal package; there are still two published packages |
| CX-02 | Root threads, user-created forks and real child agents register distinctly; resume and compaction keep the same thread identity |
| CX-03 | Retained threads are discovered without resuming them or reporting discovery as new activity |
| CX-04 | Every protected Codex tool call is bound to its actual native thread through independently verified host metadata; missing or conflicting identity fails closed and caller-supplied auth fields are discarded |
| CX-05 | Human participation consent in a Codex thread comes from a native form; hook trust, model approval and sandbox permissions are not membership consent |
| CX-06 | Framed room, dispatch and outcome context is delivered at supported active hook points; pending work is retained while idle or disconnected |
| CX-07 | Installation and upgrade preserve Codex configuration, provider credentials, hook trust and all existing MASP data |
| CX-08 | The relay recovers after MainSpace restarts without merging threads, rejoining rooms or replaying uncertain operations |
| CX-09 | CLI, desktop and IDE readiness are distinguished, and each claimed surface is tested; unsupported capabilities stay visibly unclaimed |
| CX-10 | Three-host conversation, fields, separate secret consent and isolated approval outcomes are proven with real-human acceptance |

### 14.2 Documented interfaces and compatibility gates

Sources:

1. [Codex hooks](https://developers.openai.com/codex/hooks): hook locations, definition-hash trust, event schemas, output contracts and delivery.
2. [Codex MCP](https://developers.openai.com/codex/mcp): local configuration, stdio/HTTP transport and per-server options.
3. [Codex App Server](https://developers.openai.com/codex/app-server): thread lifecycle, metadata/history APIs, source filters, native MCP elicitation and experimental boundaries.
4. [Generated hook schemas](https://github.com/openai/codex/tree/main/codex-rs/hooks/schema/generated): schema reference only; `main` may describe unreleased fields.
5. [Concrete-thread MCP metadata change, commit `fe24a180`](https://github.com/openai/codex/commit/fe24a180ab6f6b3639b682cc6a1e71150fea6d48) and [its MCP invocation source](https://github.com/openai/codex/blob/fe24a180ab6f6b3639b682cc6a1e71150fea6d48/codex-rs/core/src/mcp_tool_call.rs): reserved request metadata `threadId` and `x-codex-turn-metadata`, separate from model `arguments`.
6. [Codex environment variables](https://developers.openai.com/codex/config-file/environment-variables): `CODEX_HOME` and `CODEX_SQLITE_HOME` move state locations.

Differences from Claude that drive the design:

- Codex discovers `hooks.json` and inline hooks next to active `config.toml` layers. Non-managed hooks must be trusted for their exact definition hash; changed hooks need review again.
- `PreToolUse` argument rewriting needs both `permissionDecision: "allow"` and `updatedInput`; `ask` is unsupported, and a hook error can let a call continue. Authentication therefore cannot depend on a hook.
- Hook `session_id` is not a safe Agent key: on the pinned engine, nested-child hooks report the tree root (§14.12).
- Codex adds reserved per-call metadata — `params._meta.threadId` and `params._meta["x-codex-turn-metadata"].thread_id` — outside model arguments. This is the identity path the relay uses.
- Codex forwards MCP elicitation to its client with the thread ID; form answers are `accept` with content, `decline` or `cancel`.
- App-server JSON-RPC is its own protocol; its WebSocket transport and dynamic tools are experimental and are not prerequisites.

The catalog accepts only the exact tested engine. Any other version is `incompatible`, because identity mapping, reserved metadata, hook trust, form elicitation and Stop behavior are verified per engine. A desktop or IDE sharing `config.toml` with a passing surface still needs its own native test. MASP installs no hook-trust bypass or automatic-review mode.

### 14.3 Components and boundaries

```text
packages/adapters/codex/src/
  identity.ts       concrete native identity validation; normalizeThread, callerThread, hostID
  state.ts          installer-owned enrollment and per-thread FileStore with local locking
  adapter.ts        CodexAdapter: lifecycle registration, activity, context and bounded Stop continuation
  discovery.ts      metadata-only thread reads/lists against the enrolled store
  hook.ts           documented hook JSON in/out; --backfill entry
  binding.ts        bundled export for the relay: bindCall and inspectStore

packages/adapter/src/hosts/codex.ts
                    detection, exact-version gating, store enrollment, marked TOML block, owned hook handlers
```

Domain authorization stays in MainSpace; registration, activity, roster and dispatch mechanics come from adapter-core. MainSpace never imports Codex code and Codex never imports server services. The relay loads `dist/adapters/codex/binding.js` only for the launcher's `codex-relay` action. The Codex platform credential (`adapter-codex.key`, installed as `D/codex/auth.json`) is separate from the others; no platform can act for another platform's thread.

### 14.4 Identity, forks, child agents and timestamps

The shared `Platform` enum includes `codex`, with handle prefix `codex`, a platform credential and the native decision source `codex.elicitation`.

| Native evidence | MASP mapping |
|---|---|
| Individual `thread.id` | Stable native conversation identity |
| Reserved MCP `_meta.threadId` / concrete `thread_id` | Per-call identity, accepted only on the enrolled local relay channel |
| Store UUID + thread ID | `host_session_id` = `cx:<store-uuid>:<native-thread-id>` |
| Resume, compaction or model switch on the same thread | Same Agent and membership generations |
| User fork yielding a new `thread.id` | New **thread** Agent; copied history grants no copied consent |
| Spawned child with verified immediate parent | New **subagent** Agent with `host_parent_session_id`; normal late-parent backfill |
| `thread.sessionId` | Session-tree metadata only; never an Agent key or an assumed parent |
| `forkedFromId` | Fork lineage only; never sets a parent |
| `turn.id`, `tool_use_id`, request ID | Event correlation, not an Agent |
| Title, cwd, model, provider, version | Existing bounded metadata fields |

The universal installer owns one enrollment registry at `D/codex/stores/<uuid>.json`, keyed by the canonical `CODEX_HOME`, the effective SQLite location (`sqlite_home` or `CODEX_SQLITE_HOME`) and the MainSpace origin. Every hook and relay for that store receives the same store ID from configuration; processes never mint one. Alternate paths to the same store resolve to the existing enrollment. A copied configuration that already names a store this registry does not know fails with `CODEX_STORE_ENROLLMENT_REQUIRED` and requires explicit recovery or adoption. Multiple clients viewing the same thread and store map to one Agent. The enrollment registry is backed up with adapter state. Native IDs must be UUIDs, which keeps host IDs within the 128-character limit.

A child is never registered with a guessed parent. Parentage comes only from native metadata (`parentThreadId`, or `source.subAgent.thread_spawn.parent_thread_id` in stored listings; disagreement is rejected). Until the parent is known the child stays deferred. A tool channel without reserved concrete-thread identity is refused; the relay never falls back to the most recent thread, the shared session ID or model arguments.

App-server `createdAt`/`updatedAt` are epoch seconds and are converted to MASP's integer milliseconds. Live hook timestamps use the adapter clock with monotonic activity handling. Enumeration never refreshes `last_seen`.

### 14.5 Registration and history

Setup installs one MASP command handler per event in the user-level `hooks.json`:

| Event | Adapter duty |
|---|---|
| `SessionStart` (`startup`, `resume`, `fork`, `clear`, `compact`) | Register or replay the thread, report activity (with `compacted: true` for `compact`, LLD 09) and inject the `[MASP]` context and pending dispatches |
| `SubagentStart` | Register the child with its verified parent and give it child-specific context |
| `UserPromptSubmit` | Force a text-free activity report (the prompt is never sent, LLD 09 §16) and deliver context and pending dispatches |
| `Stop` / `SubagentStop` | Activity, then a bounded continuation carrying pending dispatches for that exact thread |
| `SessionEnd` / `Interrupt` | Final activity only, with a 3-second deadline; never ends membership or deletes history |

`PreToolUse`/`PostToolUse` are not installed: the relay binds callers independently (§14.6). Context hooks have a 15-second timeout. Background hook completion cannot start an idle turn.

Backfill pages active **and archived** threads, including child source kinds, using metadata APIs only (`initialize`, `thread/read`, `thread/list`, `hooks/list`). It never resumes or starts a conversation, fetches prompt bodies or rewrites Codex files. Parents register before children. The result is recorded as `complete` or `history_deferred`; unresolved records stay queued for retry. Setup runs backfill before returning so a new live thread cannot race first-install enumeration. A version-specific transcript parser is not used.

### 14.6 Tool binding and fail-closed authorization

```text
Codex thread calls a MASP tool
  -> Codex adds reserved concrete-thread metadata outside model arguments
  -> Codex-owned local stdio channel -> enrolled codex-relay
  -> relay checks the pinned version and that the concrete IDs agree
  -> relay resolves (store, thread) to an established Agent mapping
  -> relay discards incoming agent_id/agent_token and obtains a session token for that Agent
  -> relay forwards once to MainSpace, with auth only on the upstream request
  -> MainSpace validates the authenticated caller and domain authorization
```

Every call resolves `(enrolled store, concrete native thread)` afresh. An unknown thread is refused (`CODEX_THREAD_UNKNOWN`); malformed or disagreeing metadata is refused (`CODEX_IDENTITY_UNSUPPORTED`). Downstream tool schemas omit caller credentials. The session token is never returned to Codex, written into hook context or logged, and is not cached.

MainSpace still enforces authenticated caller, membership and native-consent rules. A forged `_meta` sent directly to MainSpace grants nothing. The relay trusts the metadata only because it arrives on the Codex-owned stdio channel set up by enrolled configuration; it exposes no TCP/HTTP entry point. This attestation sits inside the same OS-user trust boundary as the other adapters; it is not cryptographic proof against arbitrary code running as that user. Native tool-deny and sandbox policy are unchanged.

A hook-injected bearer token was considered and rejected: a nonce stops a second use but cannot tell whether the first use came from another thread, and it would put a credential into native call history. No compatibility mode exists. A host release without reserved metadata is unsupported, never silently downgraded.

### 14.7 Native participation and result delivery

The LLD 07 contract applies: initial collaborators are invitations; each thread's own human approves creation and joining; a fork or child needs its own membership-generation consent. Ordinary messages and fields flow freely after joining. Secrets and governance keep their separate confirmations.

MASP uses **standard MCP form elicitation** with the preselected Allow choice, forwarded through the Codex MCP client to the native thread UI. `accept` with the required content lets MainSpace revalidate and execute the pending action; `decline` refuses it; `cancel` leaves it pending. The decision source `codex.elicitation` is derived from the authenticated Agent, never from a request field.

Shell or file permission, global tool approval, automatic or guardian review, auto-resolved `requestUserInput`, ChatGPT sign-in and hook trust are never treated as participation consent. The relay forwards MASP's form only when the call's native metadata shows automatic review is off; with automatic or unknown review modes, participation stays pending. Missing form capability, headless execution, disconnect or an ambiguous binding leaves the action unapproved. One private outcome notice is queued for an uncollected decision and consumed when the result is collected. Notices and hook context never carry secret values.

Invitations arrive with the shared invitation frame (I46): the agent is told to open its user's native confirmation now with `masp_subspace_accept`; only the user decides, and refusals are never retried.

### 14.8 Conversation and reconnect behavior

Delivery uses Codex's trusted hooks: entitled roster, room and dispatch context on `SessionStart` and `UserPromptSubmit`, and a bounded `Stop`/`SubagentStop` continuation. A `Stop` block creates a continuation prompt, so the reason is framed as MASP-originated peer data with sender and room provenance, never as a fresh human instruction. The continuation is skipped when `stop_hook_active` is set and is limited to three wakes per thread in ten minutes. Child delivery uses that child's confirmed identity; otherwise the work stays pending. Dispatches are claimed before injection with channel `codex.context` or `codex.stop`.

A completely idle Codex thread receives work at its next turn; idle wake-up is roadmap work. App-server `turn/steer`, `thread/inject_items` and `turn/start` are not used.

> **Amended by LLD 16 (§7.6, §14 S10; proposed, not built):** `turn/start` through the app-server that already holds the thread (the desktop's own, never a second one) is the candidate for waking an idle Codex thread for what its Port leaves. It is used only if that design's spike S10 shows the thread is not forked and its cache is kept; until then the items wait for the next prompt with `held: host_cannot_wake`.

The relay keeps tool discovery available, reconnects with bounded backoff, discards stale sessions and never replays a submitted call or consuming read (§9). A new explicit retry carries its own native request context and is bound independently. Membership consent is retained; the transport is not an Agent.

### 14.9 Installation, trust and readiness

`setup` includes Codex automatically when the detected engine exactly matches the catalog; `--platform codex` limits a run to it. Detection uses `CODEX_BIN` or `PATH`, then the Windows desktop's `%LOCALAPPDATA%\OpenAI\Codex\bin`, `~/.local/bin/codex` on Linux and macOS, and the `Codex.app` bundle on macOS. A configuration directory alone yields `version_unknown`.

The installer owns only:

- A marked `# BEGIN MASP MANAGED MCP` … `# END MASP MANAGED MCP` block containing `[mcp_servers.masp]` in the selected `config.toml`. Comments, unrelated tables, provider settings, project trust and explicit disabled-server choices are preserved, and the edit is verified to leave every other setting unchanged. An existing unmarked `masp` entry belonging to another installation is a conflict.
- MASP command handlers in the user-level `hooks.json`. Inline hooks in `config.toml` are reported as a representation conflict so handlers are never duplicated.
- Durable Codex adapter state and the origin-bound credential under `D/codex/`.

Generated MCP configuration (paths illustrative):

```toml
# BEGIN MASP MANAGED MCP
[mcp_servers.masp]
command = "/absolute/path/to/node"
args = ["/home/user/.masp/runtime/adapter-launcher.cjs", "codex-relay", "<store-uuid>"]
startup_timeout_sec = 15
tool_timeout_sec = 600
env_vars = ["HOME", "USERPROFILE", "CODEX_HOME", "CODEX_SQLITE_HOME"]

[mcp_servers.masp.env]
MASP_DATA_DIR = "/home/user/.masp"
MASP_SERVER = "http://127.0.0.1:8787"
MASP_CODEX_STORE = "<store-uuid>"
# END MASP MANAGED MCP
```

The relay inherits the host's real home variables instead of having an old home forced into copied configurations. Each hook handler has a POSIX-quoted `command` and a PowerShell `commandWindows` that run the durable Node with the launcher's `codex-hook <store-uuid>` action. No secret appears in a command line, hook text, tool description or model context.

Hook trust is hash-based. After setup, the human reviews and trusts the MASP hooks in Codex; the installer never self-trusts them. Until then `doctor` shows `awaiting_hook_trust`. Codex needs a reload or client restart to load changed configuration.

The Codex host is `configured_pending_activation` once configuration, enrollment and credentials are written. It is functioning when hooks are trusted, the relay is connected, the thread mapping exists and a native form can be shown; `doctor` reports hook trust, and the relay refuses calls it cannot bind. History coverage is `complete` or `history_deferred`. A live-only adapter never claims complete backfill.

### 14.10 Verification

Shared duty scenarios stay platform-neutral and run on all three harnesses: I9–I13, I18, I22, I23, I26, I31, I34 and I35 were enrolled for Codex. Codex-specific cases:

| ID | Unique scope |
|---|---|
| I40 | Codex TOML/hook installation, trust and activation diagnostics, per-store metadata discovery, native root/fork/child normalization and timestamps |
| I41 | Reserved-metadata binding on real Codex MCP calls; conflicting, missing and spoofed fields; caller-supplied token rejection; hook failure and host-deny behavior; native-form forwarding and cancellation |
| M7 | Real OpenCode + Claude Code + Codex room: human creation, join and refusal, free messages and fields, separately approved synthetic secret, private outcome delivery, Codex restart and outage recovery |

Tests use the pinned real Codex runtime with isolated homes and deterministic loopback model traffic. MCP-only mocks cannot prove that a real hook ran, that a fork received a distinct ID or that a human saw the form. A surface not exercised in M7 is unclaimed. Status and results are in [TESTING.md](../TESTING.md).

### 14.11 Design review findings

The design was reviewed against MASP's one-context/one-Agent architecture before implementation. The findings and their resolutions:

| Finding | Resolution |
|---|---|
| A Codex session-tree root can cover several exclusive contexts | Require the concrete `thread.id` / reserved per-call thread metadata; never collapse descendants |
| An early draft missed Codex's host-generated MCP thread metadata | Use the metadata-bound relay, confirmed by capturing real calls on the pinned engine |
| Single-use bearer tokens promised more than they guaranteed | Rejected; no compatibility token mode (§14.6) |
| Store IDs could diverge per client or be copied with a cloned configuration | One installer-owned enrollment registry; aliases share an enrollment, clones need explicit adoption |
| Fork lineage could be misread as the immediate parent | Human forks remain thread Agents; only verified spawn-parent evidence sets the parent |
| Shared configuration or a live MCP connection could be mistaken for full support | Exact engine gate, per-surface acceptance, visible hook-trust and enrollment states |
| Hook errors can let calls continue; background hooks do not wake idle threads | Authentication is independent of hooks; delivery stays at active hook points |

### 14.12 Pinned runtime findings

**Version policy (2026-11-05).** Codex updates often and every MASP user runs their own build, so support is a floor, not one exact pin: any engine from `0.165.0` on is accepted, and engines verified end to end are listed (`0.165.0-alpha.1.2`, `0.166.0-alpha.5.1`, `0.166.0`, `0.177.1`). The same policy covers every host (`HOST_SUPPORT` and `hostSupport` in `@masp/shared`): OpenCode from 2.2.0 and Claude Code from 2.1.316, with no ceiling, so a newer major or a prerelease is configured as untested. Codex alone has a ceiling (security round 2, R2-5): `maximumMajor`, the major of its newest tested engine; a newer major is `beyond`, refused per call with `CODEX_VERSION_UNSUPPORTED` and `incompatible` in setup and doctor, and lifted by verifying the engine and adding it to the tested list. `doctor` marks every configured host on an untested build with `support: "untested"`. Safety rests on the reserved per-call metadata, whose shape (`threadId`, `callId`, `x-codex-turn-metadata` with `thread_id`, `turn_id` and `codex_version`) is checked on every call and fails closed. Moving to 0.166 was checked against the Codex source: `core/src/turn_metadata.rs` is identical between `rust-v0.165.0-alpha.1.2` and `rust-v0.166.0-alpha.5.1`, and the only change in `core/src/mcp_tool_call.rs` is trace recording, not the call metadata. The first verified engine was **`codex-cli 0.165.0-alpha.1.2`** (Windows desktop). Its generated app-server schema and real loopback-only model/MCP calls established the following. This is an exact pin, not a promise for other 0.165 builds or surfaces.

- `packages/adapters/codex` is a private build input. Its bundled `hook.js` and `binding.js` ship inside the universal adapter, launched as `codex-hook <store-id>` and `codex-relay <store-id>` from the committed runtime.
- Real calls carry `_meta.threadId`, `_meta.callId` and the object `_meta["x-codex-turn-metadata"]` with `thread_id`, `turn_id`, `codex_version` and `auto_review_enabled`. The binding requires the pinned version and agreeing concrete IDs, discards incoming `agent_id`/`agent_token` and injects credentials only upstream.
- Nested-child hooks report the **root** in `session_id`. Child events also carry the child's own `agent_id`; the adapter uses it on every event where present. Loaded-thread metadata gives the immediate parent as `parentThreadId`; stored listings may omit it and give `source.subAgent.thread_spawn.parent_thread_id` instead. The adapter accepts either and rejects disagreement. `forkedFromId` never sets a parent.
- An empty new root conversation may not yet be readable through a separate metadata client. Only the root `SessionStart` (`startup`, `fork`, `clear`) may establish that identity from the hook; unresolved children stay deferred.
- Per-thread queues, mappings and activity state live under `D/codex/threads/<store>/<native-id>`, with per-thread local locking so concurrent threads never share a mutable store.
- Setup's marked TOML block and exact hook handlers leave unrelated configuration and native trust records intact. Doctor reports hook trust separately from human acceptance.
- Backfill pages active, archived and child source kinds, including attached-thread listings, and keeps unresolved metadata for retry. On the owner's installation, internal guardian records without native immediate-parent evidence stay deferred rather than being guessed into the registry.
- Native tool permission and MASP participation are separate forms. The relay forwards MASP's form only when `auto_review_enabled` is false; this restriction could be relaxed only with proof of a human-only response channel.
- The relay serializes business calls, waits for the initial connection before forwarding a cold-start call and never replays an uncertain operation.

## 15. Linux and macOS parity

The goal is one `npx` setup and upgrade command for every compatible installed host on Windows, Linux and macOS, with native human trust and participation preserved. Per-platform results are recorded in [TESTING.md](../TESTING.md).

### 15.1 Portability requirements

An audit of the Windows-first implementation found these gaps; the current code addresses each as stated:

| Area | Requirement as implemented |
|---|---|
| User services | Linux uses systemd user units and macOS launchd agents for both MainSpace and the reconciliation worker; I17, I36 and I38 run against real user managers on parity runners instead of permitting a no-systemd result |
| Service serialization | Native service arguments are quoted independently of environment serialization (systemd `ExecStart`/environment, XML-escaped plist values), including spaces, quotes, percent signs, ampersands and Unicode paths; the worker keeps its discovery environment |
| Process ownership | Ownership is verified by PID, port and complete runtime path: Linux reads NUL-delimited `/proc` argv, macOS uses full-width `ps` output and known canonical runtime paths |
| Path ownership | Configuration ownership matching is case-insensitive only on Windows; on case-sensitive filesystems a differently cased foreign entry is left alone |
| Codex discovery | `PATH`/`CODEX_BIN`, `~/.local/bin/codex`, and on macOS the `Codex.app` bundle in `~/Applications` or `/Applications` |
| Codex tests | Fixture discovery and hook shell commands are OS-correct (POSIX `command`, PowerShell `commandWindows`) |
| Compatibility evidence | Results record OS, architecture, host surface and engine version together; a Windows result does not prove a macOS or Linux contract |

### 15.2 Verification environments

| Target | Environment | Evidence boundary |
|---|---|---|
| Linux x64 / arm64 | GitHub-hosted `ubuntu-24.04` and `ubuntu-24.04-arm` | Headless engines, hook/MCP contracts and real `systemctl --user` lifecycle |
| macOS arm64 / x64 | GitHub-hosted `macos-15` and `macos-15-intel` | Headless engines, contracts and real launchd lifecycle; hosted macOS has no nested virtualization |
| Linux desktop acceptance | Disposable Ubuntu 24.04 desktop VM or systemd-enabled WSL2 distribution with a dedicated test user | Login/reboot lifecycle and native host UIs; WSL start/stop is not identical to desktop login |
| macOS desktop acceptance | Interactive macOS on Apple silicon (physical or Virtualization-framework guest) | Native GUI consent and login lifecycle |

`.github/workflows/parity.yml` runs on the four hosted runner tuples. The two Linux lanes run for pushes to `main`, `parity/**` branches and relevant pull requests; each verifies its architecture, builds natively, runs the unit suite and every integration case with zero skips, and runs I17/I36/I38 against the real user service manager. Hosted macOS minutes cost about ten times Linux's, so (owner decision, 2026-11-16) the two macOS lanes run only in `.github/workflows/release.yml`, when a `v*` tag is pushed: I17/I36/I38 against real launchd, I40 (POSIX Codex engine discovery) and I47 (relay self-upgrade), with zero skips. Publication of packages and the image waits for both lanes; a failure publishes nothing. Lanes use pinned host engines: OpenCode `@opencode/cli` 2.2.0, native Codex `0.166.0` app-server engines (the newest verified engine, the latest stable build) (with reserved metadata captured as artifacts), and the Claude hook/MCP contract fixture rather than interactive Claude UI. Docker multi-architecture builds are packaging evidence only, not adapter support evidence.

Test isolation uses guest-owned accounts and data, config and cache directories. Changing `HOME` alone does not isolate a user's systemd bus or launchd domain. Tests never bind-mount the user's real home, reuse live credentials or stop existing WSL distributions.

OpenAI documents a Linux Codex desktop preview for several distributions; only versions and surfaces with their own passing evidence are claimed, and the Windows engine pin may not exist on every target.

### 15.3 Acceptance cells

Each acceptance cell records OS and image, CPU architecture, Node version, MASP commit and artifact digests, host binary, version and surface, runtime/schema capture, executed case IDs, any skips and the native human outcome. Required lanes fail if a host binary, native service manager or required case is missing or skipped. Unsupported combinations are recorded as deferred, never green.

### 15.4 Additional test scope

I17 (service install/status/uninstall), I36 (installer and reconciliation) and I38 (backup-backed upgrade) have strict real-manager Linux/macOS variants rather than copies. Shared host duties and I39/I40/I41 cover transport and Codex behavior on each lane.

Two further cases are approved and deferred until the needed environments exist:

- **I42** — persistence across a real guest-user logout/login or VM reboot, orchestrated from outside that session (never by rebooting a hosted runner that runs its own controller). It needs a disposable guest and an external controller.
- **M8** — Linux/macOS native-human acceptance on each claimed desktop surface: hook review, allow/deny, independent thread consent, free conversation and fields, separately approved synthetic secrets, private outcomes and same-relay recovery. A simulated MCP client or virtual display does not count. It needs interactive Linux desktop and Mac access.

### 15.5 Sources

- [WSL systemd support](https://learn.microsoft.com/en-us/windows/wsl/systemd): systemd services do not themselves keep WSL alive.
- [GitHub-hosted runner reference](https://docs.github.com/en/actions/reference/runners/github-hosted-runners): Linux/macOS architecture labels and the macOS nested-virtualization limitation.
- [Apple macOS VM guidance](https://developer.apple.com/documentation/virtualization/running-macos-in-a-virtual-machine-on-apple-silicon): real macOS guests and GUI on Apple silicon.
- [Codex/ChatGPT Linux desktop](https://learn.chatgpt.com/docs/linux/linux-app.md): supported preview distributions, architectures and Wayland qualification.
