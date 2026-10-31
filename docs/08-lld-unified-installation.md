# MASP Low-Level Design — Universal Adapter and Installation

**Document 8** · **0.9.0 candidate; local automated and M6 acceptance passed** · 2026-10-31

The owner selected **MASP + one universal adapter package** on 2026-10-31. This document specifies that distribution and its one-command installation experience. Writing this LLD does not authorize publication, a live upgrade, new host support, or the pending integration tests.

Implementation checkpoint: `packages/adapter` contains the installer, catalog, reconciliation worker and relay. I36 includes former I37; I36/I38/I39, M6 and the migrated host fixtures passed locally. The owner selected 0.9.0 for the paired release. New installations default to the verified relay; explicit `--claude-transport http` retains direct HTTP. The relay serializes upstream calls (`RELAY_BUSY` for a concurrent call), preserves native elicitation routing, and requires explicit repair/restart after terminal credential/version failures. `--resume` continues an interrupted installer journal without rolling an older binary onto migrated data. Server setup delegates to the universal installer; retained legacy helper functions are not the installation entry point. Publication and deployment require their separate recorded gates.

Implementation validation: build/typecheck, 97 unit cases and the migrated 67-case integration suite passed on Windows. M6 passed with human native confirmations, free conversation and original-process Claude relay recovery after backend outages. Tests fixed config no-op formatting and a Windows CIM socket-state compatibility issue. POSIX native-manager variants remain separately qualified. Current publication/deployment evidence is in TESTING.md.

## 1. Decision and user experience

Publish two user-facing packages to the existing private GitHub Packages registry:

| Package | Executable | Responsibility |
|---|---|---|
| `@kfhfardin/masp` | `masp` | MainSpace server, SQLite, HTTP/MCP API, dashboard and server service lifecycle |
| `@kfhfardin/masp-adapter` | `masp-adapter` | Universal installer, host discovery, every supported host adapter, repair/upgrade orchestration and Claude MCP connection recovery |

The normal entry point is:

```sh
npx --yes @kfhfardin/masp-adapter@<release> setup
```

Replace `<release>` with a published paired release. In the proposed adapter CLI, omitting `setup` performs the same operation. There is no need to select or install separate OpenCode and Claude packages. On a fresh local installation this command installs the matching MainSpace runtime, starts its service and configures every compatible detected host.

```text
User runs one adapter command
  -> discover installed supported hosts
  -> stage the matching server and universal adapter runtimes
  -> start or verify one MainSpace
  -> configure OpenCode when present
  -> configure Claude Code when present
  -> verify each host and report any remaining activation step
```

“Universal” describes one distribution containing multiple host-specific implementations. OpenCode still needs an in-process plugin; Claude still needs hooks and MCP. They share a wire contract, not a fabricated common host API.

### 1.1 Registry and naming

Keep the `@kfhfardin` scope and `https://npm.pkg.github.com`. The user must already have package-read credentials and scope routing configured in their npm configuration. Setup never prints or embeds those credentials in host configuration.

`npx masp-adapter` without a scope would resolve a different package and is **not** the documented command. Public npm publication and unscoped naming require a separate owner decision. `--yes` accepts npm's package execution prompt; it does not approve room participation, secrets, host trust prompts or an unrelated coding tool upgrade.

Keep the GHCR image `ghcr.io/kfhfardin/masp` for server/container users. A container image is not a third npm package. It does not automatically configure applications on the host machine.

### 1.2 Supported hosts

Initial scope is **OpenCode and Claude Code only**, on the operating systems their existing adapters support. Install all detected compatible hosts by default. Unsupported editors may be reported as unsupported but are not modified. A future host needs its own approved identity binding, native consent integration and harness before entering the catalog.

## 2. Current implementation and the gap

Current 0.8.0 publishes three packages: server, OpenCode adapter and Claude adapter. The server tarball already bundles both adapters, and `masp setup` already detects both platforms. The extra package choices obscure this capability.

Relevant current implementation:

| Location | Current behavior | Proposed change |
|---|---|---|
| `packages/mainspace/build.mjs` | Bundles server and copies both host adapters | Server-only artifact after migration |
| `packages/mainspace/src/setup/setup.ts` | Detection and per-host installation in server CLI | Move orchestration into universal adapter installer |
| `packages/mainspace/src/setup/claude.ts` | Hooks and direct HTTP MCP registration | Preserve hooks, install bundled stdio relay for local default |
| `packages/mainspace/src/setup/service.ts` | Service launcher refers to the executing package path | Pin launcher to a durable installed runtime |
| `packages/mainspace/src/routes/mcp.ts` | In-memory transport sessions, invalidated by restart | Keep protocol-correct new-session handshake; relay handles recovery |
| `.github/workflows/release.yml` | Publishes three npm packages/tarballs and GHCR | Publish two paired packages/tarballs and GHCR |

Two operational gaps are part of this proposal:

1. A long-running service must not depend on an `npx` cache directory that can be removed.
2. Claude's direct HTTP connection can remain failed after its bounded reconnect attempts. A working hook/roster does not prove that its MCP tools are available.

On 2026-10-31, the collaborating Claude thread reported that `/mcp` reconnection was needed after MainSpace downtime, while hooks continued working. This is observed behavior, not proof of precisely which retry failed. The [Claude MCP reference](https://code.claude.com/docs/en/mcp#automatic-reconnection) documents bounded interactive reconnect attempts. A stable local relay is the proposed recovery mechanism; merely changing the npm package name cannot fix transport recovery.

## 3. Requirements

| ID | Requirement |
|---|---|
| UI-01 | Exactly two first-party user-facing npm distributions, with one documented adapter setup command |
| UI-02 | Default setup handles every compatible detected supported host, without per-host package installation |
| UI-03 | Local first-run setup bootstraps one matching MainSpace and origin-bound credentials |
| UI-04 | Service, hooks, plugins and relay continue working after the original npm cache is removed |
| UI-05 | Repeated setup is idempotent and preserves unrelated host settings, adapter queues and all domain records |
| UI-06 | Version and native-consent capability are checked before a host is reported ready |
| UI-07 | A managed installation can reconcile a newly installed supported host without reinstalling MASP |
| UI-08 | MainSpace downtime does not permanently remove Claude's locally advertised tools; reconnect requires no user command after transient recovery |
| UI-09 | Transport recovery cannot replay an uncertain mutation, consume a secret twice or grant consent |
| UI-10 | Upgrade stages artifacts before downtime, backs up full state and can resume after a partial installer failure |
| UI-11 | Diagnostics distinguish configured, active, disconnected, incompatible and awaiting-user-action states |
| UI-12 | Existing agents, parent links, SubSpaces, membership generations, consent, keys and delivery cursors survive migration |

The installation unit is the current OS user and selected MASP data directory. This is not an all-users administrator install. Configuration discovered for another user, another WSL home or a remote machine is not silently changed.

## 4. Package and source layout

Proposed source layout:

```text
packages/
  mainspace/                 published as @kfhfardin/masp
  adapter/                   published as @kfhfardin/masp-adapter
    src/cli.ts               installer entry point
    src/install/             discovery, plans, runtime staging and reconciliation
    src/relay/               Claude stdio-to-MainSpace MCP transport
  adapters/
    opencode/                private build input, plugin implementation
    claude-code/             private build input, hook implementation
  adapter-core/              private shared adapter mechanics
  shared/                    private wire contracts
```

Every new package and source directory gets an `AGENTS.md` at implementation time. Tests remain outside `src/`. Keep host detection/configuration code in host-specific modules; the coordinator iterates catalog entries and does not contain an expanding chain of platform-specific mutations.

Universal adapter tarball:

```text
package.json                 bin: masp-adapter
dist/cli.js
dist/relay.js
dist/catalog.json
dist/adapters/opencode/index.js
dist/adapters/opencode/package.json
dist/adapters/claude-code/hook.js
```

Server tarball retains `dist/cli.js`, schema, dashboard/server code and server service management. Host installation logic moves to the universal package. Server and adapter never import one another's source or runtime modules: installation coordination uses documented CLI commands, and runtime communication uses HTTP. Only the existing private shared libraries are bundled across boundaries.

`@opencode/plugin` remains an actual published dependency where required by the installed plugin. The relay's MCP SDK and private shared packages are bundled. Native server dependencies such as `better-sqlite3` must be installed for the target Node/OS/architecture; copying only a JavaScript bundle is insufficient. Neither tarball may acquire a runtime dependency on an unpublished `@masp/*` package.

### 4.1 Release catalog

Generate a catalog during the build; it is immutable package content, not downloaded executable configuration. Each entry records:

- Platform ID, display name and adapter file paths.
- Adapter build version and file hashes.
- Tested host versions, supported version range and required capabilities.
- Required configuration targets and activation strategy.
- MainSpace package version and wire compatibility identifier.

The executable catalog bindings implement `detect`, `inspect`, `plan`, `apply`, and `verify`. Detection returns evidence and confidence, not simply a boolean based on a leftover config directory.

For the first consolidated release, server and universal adapter versions are **exactly paired**. Both publishable manifests use the release version. Private host workspace versions are internal build metadata and are no longer separate release choices.

## 5. CLI contract

All commands in this section are proposed. Existing 0.8.0 commands keep their current behavior until a new implementation ships.

| Command | Behavior |
|---|---|
| `masp-adapter` / `masp-adapter setup` | Install/repair current selected release for all detected hosts; bootstrap local server when absent |
| `masp-adapter setup --platform opencode` | Limit this invocation to OpenCode, retaining previously configured hosts |
| `masp-adapter setup --server <origin>` | Attach to the specified MainSpace; no remote service management or automatic remote credential acquisition |
| `masp-adapter setup --plan` | Read-only plan, including package versions and affected files |
| `masp-adapter setup --no-service` | Configure against an existing server; do not launch another one |
| `masp-adapter upgrade` | Explicitly upgrade managed server and adapter to the invoking package's paired version |
| `masp-adapter doctor [--json]` | Report runtime, per-host activation, transport and credential diagnostics |
| `masp-adapter reconcile` | Detect new compatible hosts and repair owned drift using the installed version, without fetching new releases |
| `masp-adapter disable <platform>` | Record an explicit exclusion and remove only installer-owned active integration entries |
| `masp-adapter enable <platform>` | Clear that exclusion and reconcile the host |
| `masp-adapter watch` | Installer-owned per-user reconciliation worker, using the same bounded operations as `reconcile` |

No-argument setup and explicit `setup` are equivalent only in the universal adapter CLI. `masp serve` remains an explicit server command.

If a different server version is already running, setup stages nothing active and reports the required paired upgrade. The user's explicit `upgrade` command authorizes the planned local server replacement; setup alone never swaps an unrelated healthy service. Host application upgrades remain separate user-authorized operations.

Exit codes: `0` = requested configuration and noninteractive verification succeeded; `1` = failed operation; `2` = invalid input; `3` = partial result or user action required. A compatible host not running is `configured_pending_activation`, not a failed setup and not a verified native-consent pass. JSON output carries that distinction even when exit code is `0` for completed configuration.

## 6. Durable local installation

Let `D` be `MASP_DATA_DIR` (default `~/.masp`). Proposed layout:

```text
D/
  masp.db                    existing domain data and optional SQLite sidecars
  owner.key                  existing local owner key
  adapter-*.key              existing platform keys
  secret.key                 existing encryption key when generated
  opencode/                  retained adapter state and origin-bound auth
  claude-code/               retained queue, mappings, cursors and auth
  install/
    state.json               managed release, host targets, exclusions, check results
    operation.json           resumable installation journal, no credentials
    lock/                    exclusive installer operation ownership
  runtime/
    releases/<version>/      durable npm prefix containing server + adapter runtime
    adapter-launcher.cjs     stable adapter/relay/hook launcher
```

Backups are placed **outside `D`**, including when `D` is overridden. Record their absolute paths in the journal. Keep at least the pre-upgrade state and previous runtime until the owner deliberately prunes them. This installer state is not domain history and does not alter SQLite retention rules.

### 6.1 Staging from npx

1. The `npx` process reads its own verified package version and catalog.
2. Acquire an exclusive installer lock for `D`; record PID, operation ID and start time. A second invocation reports the owner instead of racing writes. Stale-lock recovery verifies the original process is gone and examines the journal.
3. Use npm with argument arrays and the user's existing registry configuration to install exact server and adapter package versions into a temporary **durable** prefix beneath `D/runtime`. For remote attachment, install only the universal adapter runtime.
4. Validate package identities, integrity metadata, catalog hashes, Node ABI and required native-module loading. Fail before downtime if download, registry authentication or native dependency installation fails.
5. Rename the complete stage into `releases/<version>` on the same filesystem. Existing different bytes at that version are an error, not an overwrite.
6. Configure launchers using durable absolute paths. No service, hook or MCP command runs `npx` at startup or references its cache.

The stable adapter launcher selects the committed adapter version from `install/state.json`. It loads the hook/relay/adapter CLI in that release. The MainSpace service pins the selected server runtime explicitly and is changed during the controlled commit step. Installer state writes use temporary files and atomic replacement.

Resolve and record a usable Node executable outside an npm temporary cache. If the discovered Node runtime is temporary, stop with an actionable prerequisite instead of promising a durable service. A later missing or ABI-incompatible Node runtime is a diagnostic failure, not a reason to modify arbitrary system paths.

The launcher resolves files and dependencies only; it does not read domain data or approve tools. Host processes already running old code remain on that code until their supported reload/reconnect path completes. Keep old release directories until those processes have exited.

## 7. Setup, upgrade and recovery transaction

Operation journal phases:

```text
discovered -> planned -> staged -> backed_up -> server_ready
           -> hosts_configured -> verified -> committed
failure at any phase -> recorded failure + explicit resume/recovery action
```

### 7.1 Fresh local setup

1. Discover host executables, version/capability evidence, config and current process state.
2. Resolve `D`, server origin and paired release. Verify no unrelated process owns the selected port. A healthy HTTP response alone is insufficient to identify a managed MainSpace.
3. Stage durable runtimes, then snapshot existing host config if any.
4. Start the server through its service CLI, using the staged durable runtime. Await `/healthz`, validate product/version and record the actual executable and PID.
5. Let MainSpace create its own owner/platform keys; install origin-bound adapter auth files from the matching local `D`. Never print their contents.
6. Apply every compatible host plan, preserving foreign configuration. Backfill uses the established adapter machinery.
7. Verify server, configuration and host activation separately. Commit installer state and enable the reconciliation worker for the managed-all-hosts policy.

No supported host found is a clear partial result: the server can be installed, but no adapter is called ready. Leave future-host reconciliation enabled if requested by the default managed-all policy.

### 7.2 Existing installation / explicit upgrade

- Recognize existing global installs, direct HTTP Claude entries and `~/.masp/opencode` plugin paths as migration inputs. Preserve per-host durable state in place.
- Stage and validate the paired release before stopping anything. Take host config snapshots before edits.
- Stop only the identified MainSpace service and wait for its process to exit. Do not kill all Node, OpenCode or Claude processes. Use a timeout and stop the upgrade if process ownership or shutdown is uncertain.
- Back up the complete stopped data directory, credentials, external encryption-key arrangement, host configuration and previous install artifact. Verify SQLite backup integrity. A copied manifest is not a database backup.
- Start the new server with the existing data directory, allow forward migrations, and validate health/version before installing matching host credentials and activating adapter configuration.
- Preserve existing Agent keys/mappings, pending queues, membership consent and dispatch state. Verify retained identifiers and representative history against the backup.
- Apply host changes conditionally against their planned preimage hashes. If the user edited a file meanwhile, reread/replan or report a conflict; do not overwrite it with a stale snapshot.
- Reconcile after a restart by reading the journal and observing actual process/config state. Phase completion requires evidence, not merely a prior successful subprocess exit code.

Before a database migration, recovery may simply retain the previous active runtime and config. After migration, never point an old binary at the new database. Restoring the old complete snapshot requires an explicit recovery choice if new domain writes have occurred. Partial success is reported honestly; no automated restoration may discard new conversations.

### 7.3 Newly installed hosts

The universal adapter's per-user `watch` process runs an immediate reconciliation at login and a bounded check every 60 seconds. It detects additions/version changes using executable/config metadata and invokes full checks only when evidence changes. It does not continuously scan every project or transcript.

It installs only supported, compatible hosts under the current user's managed-all policy and only from the already installed paired release. It never downloads a newer MASP or host application on a timer. Serialize mutations with setup/upgrade using the same lock.

Explicit disable entries are persistent. A user-removed or deliberately changed owned entry is recorded as drift requiring attention, rather than repeatedly reinserted; `enable` or explicit `setup` can adopt it again. A new host's own trust/reload prompts remain the host's responsibility. The worker does not open rooms or awaken idle agents.

## 8. Host adapter application and capability checks

### 8.1 OpenCode

- Prefer the running service's version and actual executable over an obsolete desktop installation path.
- Configure one plugin entry pointing at the selected durable adapter release. Remove an old MASP-owned duplicate only as part of the snapshotted migration.
- Verify registration and authenticated in-process tools through the existing host adapter.
- Check the required native permission APIs. Registration support alone does not establish participation support: the live 2.0.28 host failed this distinction, while the upgraded 2.2.5 host passed the live check.
- Populate supported version ranges from approved harness results, not that single comparison. Unknown versions/capabilities are reported honestly and are not marked fully ready.
- Use supported config/plugin reload behavior first. If an application restart is unavoidable, report it and require user authorization; preserve the session and provide a continuation record.

### 8.2 Claude Code

- Keep all seven existing hooks and their synchronous/asynchronous behavior. `PreToolUse` continues to bind inputs to the actual session/subagent.
- Configure one `masp` MCP entry using the durable Node executable and the stable launcher with the `relay` subcommand. The entry contains no owner/platform keys.
- The relay belongs to the universal adapter. Claude starts one stdio transport process per MCP client connection, which is separate from the one shared MainSpace.
- Preserve existing scopes, exclusions and unrelated hooks/MCP servers. Do not create same-name entries in several scopes.
- A currently running Claude process may need one native MCP reconnection to adopt the migration from HTTP to stdio. Setup reports this initial activation requirement; it cannot claim to rewrite the running client's connection object.
- Once activated, backend MainSpace outages are handled by the relay rather than relying solely on Claude's bounded HTTP retry loop.

## 9. Claude connection recovery design

This is a **proposed required component**, not an existing feature of 0.8.0. It maintains transport availability; it is not a new Agent, an authority to consent, or a second domain server.

```text
Claude session / subagent
  -> installed PreToolUse hook binds that caller's token
  -> Claude MCP client
  -> local stdio relay (stable process, local tool catalog)
  -> authenticated tool calls over HTTP MCP
  -> one MainSpace, existing domain and consent services

MainSpace elicitation request
  -> relay maps request to the originating downstream call
  -> Claude native form
  -> user's answer returns along the same request mapping
```

### 9.1 Downstream availability

The relay implements MCP initialization, ping and the shipped release's tool catalog locally, using the same generated schemas as MainSpace. It can advertise tools while MainSpace is starting. It must not advertise elicitation or other client capabilities upstream unless it can forward them and the downstream client supports them.

Logs go to stderr or a local bounded log, never stdout. On stdin closure, cancel outstanding transport operations and exit; do not stop MainSpace. If the relay itself crashes, an interactive Claude client may still require reconnecting. The guarantee covers **MainSpace outages while the relay and host remain alive**, not arbitrary host crashes.

### 9.2 Upstream state machine

| State | Meaning / action |
|---|---|
| `connecting` | Initialize a new upstream MCP session and negotiate capabilities |
| `ready` | Forward calls and route server-to-client elicitation correctly |
| `retry_wait` | Network refusal, timeout or transient 5xx: retry with jittered 1, 2, 4, 8, 16, then capped 30-second delay |
| `session_lost` | Stale transport ID/404: discard that ID and initialize a new session |
| `auth_required` | Credential rejection: stop rapid retries, report action required and recheck only on credential change or explicit repair |
| `incompatible` | Version/catalog/wire mismatch: keep diagnostic availability, refuse business calls until repaired |

Transient retries continue for the relay's lifetime and reset after a successful handshake. Only one reconnect loop runs per relay. A process-wide connection does not imply one Agent: every tool call retains its hook-bound identity, including children. Never cache “the last Agent” and reuse its token on another call.

Calls made while offline return a structured `MAINSPACE_UNAVAILABLE` tool error promptly (target within two seconds), and tools remain advertised. Do not accumulate a hidden queue of business operations. The registration/activity queue remains the existing adapter-core mechanism.

### 9.3 In-flight calls, cancellation and secrets

- Preserve MCP request mapping in both directions, cancellation and progress notifications. Native elicitation uses the downstream MCP client's actual request/response path, not a relay-authored approval.
- A network break after sending a mutation yields an **outcome unknown** result. Do not automatically replay it simply because a fresh session is available. Existing domain idempotency keys may support an explicit caller retry; operations without safe deduplication stay uncertain.
- Do not automatically replay reads either: some apparent reads advance cursors or consume one-time secret results. Recovery may retry only transport initialization/ping/catalog discovery.
- Do not persist secret results or raw tool payloads in the relay. If a secret result was consumed before the transport failed, report uncertainty and use the existing explicit handoff/reissue policy; do not invent a second take.
- A pending approval lost with an upstream connection remains pending in MainSpace. The agent can resume its own pending proposal after recovery, with fresh native confirmation when necessary. A late answer from an invalidated request mapping is never retargeted to a new call.
- Established membership consent persists in MainSpace; reconnection itself neither renews nor revokes it. Ordinary entitled conversation resumes without a new participation prompt.

The relay must pass approved native consent and session-isolation tests before becoming the default. If MCP SDK request routing cannot preserve elicitation/cancellation correctly, do not ship a silently degraded proxy. Keep the direct HTTP path explicitly available until the relay gate passes.

## 10. Diagnostics and readiness

`doctor` reports these independently:

| Layer | Evidence |
|---|---|
| Distribution | Server and universal adapter versions, artifact integrity, durable paths |
| Service | Actual PID/executable/origin and `/healthz` version |
| Host discovery | Executable or config-only evidence, active host version and capabilities |
| Configuration | One owned entry, installed credentials bound to expected origin, preserved exclusions |
| Activation | Plugin active or MCP relay initialized in the actual host |
| Connectivity | Upstream state, last successful handshake, retry count and last redacted error code |
| Functional | Registration and safe authenticated tool check |
| Native acceptance | Separately recorded human checks, never fabricated by `doctor` |

Example output:

```text
MainSpace       ready                     <paired version>  127.0.0.1:8787
OpenCode        ready                     plugin active, native API supported
Claude Code     configured_pending_activation  reconnect once to load local relay
Future hosts    managed                    reconciliation every 60s
```

“Configured” is not “connected”; a fresh standalone `claude mcp get` check is not proof that an old interactive session reconnected. A native API capability check is not evidence that a human saw and answered a form.

## 11. Release and migration policy

1. Select a new release version; never rebuild or retag published 0.8.0. Documentation follow-ups `b71336c` and `acfd17c` remain outside that tag.
2. Make the two host workspace packages private build inputs. Publish `@kfhfardin/masp` and `@kfhfardin/masp-adapter`, plus the server GHCR image. Keep old registry packages/tarballs accessible for existing installations and rollback.
3. Attach exactly two first-party tarballs for new consolidated releases. Generated release notes show the universal adapter command first and the server/container command for advanced deployments.
4. Gate tagging on paired versions, catalog integrity, package-content checks, both host harnesses and the approved recovery/manual scenarios.
5. Verify both package publications before declaring the pair released. Package registries are not transactional: if one publication fails, do not overwrite the successful version. Repair only the missing publication from the same verified commit, or release a new paired version if bytes must change.
6. Migrate the user's local installation only after artifact verification and explicit rollout authorization, following §7.

For the first consolidated version, `masp setup` remains a compatibility command that prints the exact paired universal-adapter command, or delegates to an already installed matching adapter executable. It must not silently download a package or import adapter implementation into the server. `masp doctor` retains server diagnostics and points to `masp-adapter doctor` for host details. Existing 0.8.0 binaries continue behaving as released.

The universal install leaves the original global 0.8.0 package available until the user removes it; service and host entries point to the new durable runtime. Diagnostics detect an old `masp` on PATH and explain which runtime actually owns the service. Do not silently uninstall unrelated global packages.

## 12. Verification plan and approval gates

Integration/manual scopes are registered in [TESTING.md](../TESTING.md). Combined I36, I38, I39 and M6 are approved and passed locally. I37 is retained as a merged identifier without a file. Legacy fixture migration also has owner approval.

| Case | Unique responsibility |
|---|---|
| I36 | Combined two-package bootstrap and multi-host reconciliation: package/version contract, cache independence, detection, repeated setup, later host installation, exclusions and activation reporting on both host harnesses |
| I37 | Merged into I36 at the owner's request; no separate file and no reuse of this ID |
| I38 | Staged paired upgrade, exclusive operation ownership, config conflicts, stopped-state backup and interrupted-phase recovery |
| I39 | Claude relay backend outage/session-loss recovery, advertised tools, reverse elicitation, cancellation, caller isolation and no uncertain-call replay |
| M6 | Real one-command setup and both-host native UI, then MainSpace downtime exceeding Claude's initial retry window without manual reconnect after relay activation |

Networked integration fixtures use loopback registries and deterministic local model endpoints. Run real registry publication verification only as the separately authorized release operation. The native-module/cache-removal case must use a target-platform install, not a source import. Windows, macOS and Linux service activation require their own runner evidence under the same scoped cases; an unavailable host/runner is deferred, not passed.

Unit targets should be the genuinely core functions for catalog compatibility, install-plan calculation, journal transitions and relay request-state handling. Name them in their directory `AGENTS.md` and register actual files when implemented; avoid tests that merely mirror CLI plumbing.

## 13. Implementation sequence

1. Review this LLD and approve the packaging split, persistent installation policy, reconciliation worker and relay scope.
2. Implement approved I36/I38/I39; obtain M6 and legacy fixture-migration approval separately. Never create an I37 file.
3. Add the universal package and generated catalog; move host installer ownership while retaining the existing adapters and wire behavior.
4. Implement durable staging/journal/upgrade and multi-host reconciliation with focused unit checks and approved integrations.
5. Implement and verify Claude relay recovery, including the real native-form path. Do not equate package consolidation with reconnection completion.
6. Update release pipeline, installation docs and compatibility commands. Preserve README branding and existing domain/design constraints.
7. Run gates, select/tag a new paired release, verify both tarballs and GHCR, then perform a separately authorized backup-backed local rollout.

Completion means two clear distributions, one usable setup command, all detected supported hosts configured, durable runtimes, and verified backend recovery. It does not mean every editor is supported or all host-side trust prompts can be automated.
