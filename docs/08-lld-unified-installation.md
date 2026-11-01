# MASP Low-Level Design — Universal Adapter and Installation

**Document 8** · **0.10.0 published and locally deployed** · 2026-10-31

**Codex extension, released 0.10.0:** the owner authorized implementation, I40/I41, shared Codex duty tests, M7 and the 0.10.0 publication/deployment. All gates and the backup-backed live rollout completed as recorded in TESTING.md. Section 14 retains the design requirements, with actual runtime findings and implementation limits in §14.12. The two-package distribution is retained.

The owner selected **MASP + one universal adapter package** on 2026-10-31. This document specifies that distribution and its one-command installation experience. Writing this LLD does not authorize publication, a live upgrade, new host support, or the pending integration tests.

Implementation checkpoint: `packages/adapter` contains the installer, catalog, reconciliation worker and relays. I36 includes former I37. The original paired distribution shipped in 0.9.0; 0.10.0 adds Codex. New installations default to the verified Claude relay; explicit `--claude-transport http` retains direct HTTP. Relays serialize upstream calls (`RELAY_BUSY` for a concurrent call), preserve native elicitation routing, and require explicit repair/restart after terminal credential/version failures. `--resume` continues an interrupted installer journal without rolling an older binary onto migrated data. Server setup delegates to the universal installer; retained legacy helper functions are not the installation entry point. Publication and deployment require their separate recorded gates.

Implementation validation: build/typecheck, 107 unit cases and all 85 integration cases passed across the recorded runs. M6/M7 verified human native confirmations, free conversation, Codex denial/secret handling and original-process relay recovery. POSIX native-manager variants and Codex CLI/IDE UI remain separately qualified. Current publication/deployment evidence is in TESTING.md.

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

Replace `<release>` with a published paired release. In the adapter CLI, omitting `setup` performs the same operation. There is no need to install separate host packages. On a fresh local installation this command installs the matching MainSpace runtime, starts its service and configures every compatible detected host. A future release implementing §14 adds Codex to that detection loop without adding another published package or command.

```text
User runs one adapter command
  -> discover installed supported hosts
  -> stage the matching server and universal adapter runtimes
  -> start or verify one MainSpace
  -> configure OpenCode when present
  -> configure Claude Code when present
  -> configure Codex when present and verified (proposed §14)
  -> verify each host and report any remaining activation step
```

“Universal” describes one distribution containing multiple host-specific implementations. OpenCode still needs an in-process plugin; Claude still needs hooks and MCP. They share a wire contract, not a fabricated common host API.

### 1.1 Registry and naming

Keep the `@kfhfardin` scope and `https://npm.pkg.github.com`. The user must already have package-read credentials and scope routing configured in their npm configuration. Setup never prints or embeds those credentials in host configuration.

`npx masp-adapter` without a scope would resolve a different package and is **not** the documented command. Public npm publication and unscoped naming require a separate owner decision. `--yes` accepts npm's package execution prompt; it does not approve room participation, secrets, host trust prompts or an unrelated coding tool upgrade.

Keep the GHCR image `ghcr.io/kfhfardin/masp` for server/container users. A container image is not a third npm package. It does not automatically configure applications on the host machine.

### 1.2 Supported hosts

Released 0.9.0 supports **OpenCode and Claude Code**. The proposed extension adds **Codex-backed local threads**, including the Codex CLI, IDE integration and ChatGPT/Codex desktop surfaces that expose the verified local Codex hook/MCP contract. Each surface/version needs its own activation evidence; a common config file does not prove equivalent lifecycle or consent behavior.

| Host | Thread integration | Status |
|---|---|---|
| OpenCode | In-process plugin and native permission API | Released 0.9.0 |
| Claude Code | Hooks, bound MCP tools and recovery relay | Released 0.9.0 |
| Codex CLI | Trusted Codex hooks, bound MCP tools and Codex relay | Proposed §14 |
| ChatGPT/Codex desktop and Codex IDE | Same verified local Codex host/configuration, where supported | Proposed; surface-specific acceptance required |
| Remote/cloud Codex or ordinary ChatGPT web conversations | Separate remote identity, callback and lifecycle requirements | Outside this local extension |

Install every detected **compatible and supported** host by default. Unsupported or unverified surfaces are reported without being marked ready. A future host needs approved identity binding, native consent and a harness before entering the released catalog. A ChatGPT login authenticates Codex to its model provider; it does not identify a MASP Agent or approve SubSpace membership.

## 2. Historical baseline and the 0.9.0 change

The earlier 0.8.0 release published three packages: server, OpenCode adapter and Claude adapter. Its server tarball bundled both adapters, and `masp setup` detected both platforms. The extra package choices obscured that capability. This section retains the rationale for the now-shipped 0.9.0 consolidation; §14 is the new Codex proposal.

The 0.8.0 → 0.9.0 changes:

| Location | 0.8.0 behavior | 0.9.0 change |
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

Source layout, with the proposed Codex addition explicitly labeled:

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
    codex/                   proposed private build input: Codex hooks/binding/discovery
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
dist/adapters/codex/hook.js   proposed §14
dist/adapters/codex/relay.js  proposed §14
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

These are the 0.9.0 installer commands. The development checkout additionally accepts `--platform codex` and Codex launcher actions; the published 0.9.0 binaries do not.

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

### 8.3 Codex (proposed)

Use a dedicated Codex hook adapter and relay, not the Claude hook binary with a renamed platform. The Codex contract differs in hook trust, thread/session identifiers, required tool-rewrite output and background delivery. The capability gates, configuration, identity mapping and consent flow are specified in §14.

## 9. Claude connection recovery design

This component shipped in **0.9.0** and was not a feature of 0.8.0. It maintains transport availability; it is not a new Agent, an authority to consent, or a second domain server. Codex can reuse its platform-neutral transport mechanisms after §14's separate identity and native-client validation.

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

## 14. Proposed extension — Codex threads

### 14.1 Scope and acceptance contract

One Codex conversation with its own context is one Agent. A turn, browser tab, model choice, OS process, ChatGPT account and Codex session-tree root are not alternative Agent identities. Users can ask any supported agent to find peers and collaborate in the same SubSpace across **OpenCode, Claude Code and Codex**.

| Responsibility | OpenCode (released) | Claude Code (released) | Codex (proposed) |
|---|---|---|---|
| Live registration | Native session events | Session/subagent hooks | Verified Codex session/subagent hook mapping |
| Context | Per-session context hook | Synchronous hook context | Codex event-specific additional context |
| Tool identity | In-process calling session | PreToolUse-bound MCP token | Reserved per-call Codex metadata at a trusted local relay, translated to MASP authentication |
| Human participation | Forced native permission | Native MCP form | Native MCP form, separately from hook trust |
| Backend recovery | Authenticated HTTP retry/polling | Persistent local stdio relay | Dedicated Codex binding over shared relay mechanisms |
| Completely idle delivery | Synthetic context can wake thread | Next supported active hook | Next supported active hook; app-server wake enhancements separately gated |

The three columns share the same retained SubSpace, fields, file references and secret/consent rules. Adding a transport never grants a different platform's identity or membership.

| ID | Additional requirement |
|---|---|
| CX-01 | Add Codex as a private adapter build input inside the existing universal package; retain two published packages |
| CX-02 | Register root threads, user-created forks and real child agents distinctly; resume/compaction preserves the same thread identity |
| CX-03 | Discover retained threads without resuming them or representing discovery as new activity |
| CX-04 | Bind every protected Codex tool call to its actual native thread and invocation through independently verified host metadata; missing/conflicting identity fails closed and caller-supplied auth fields are discarded |
| CX-05 | Obtain human participation consent in that Codex thread through a native form; hook trust, model approval and sandbox permissions are not membership consent |
| CX-06 | Deliver framed room/dispatch/outcome context at supported active hook points; retain pending work while idle or disconnected |
| CX-07 | Preserve Codex configuration, provider credentials, hook trust and all existing MASP data during installation/upgrade |
| CX-08 | Recover the relay after MainSpace restarts without merging threads, rejoining rooms, or replaying uncertain operations |
| CX-09 | Distinguish CLI, desktop and IDE readiness and test each claimed surface; unsupported capabilities remain visibly pending |
| CX-10 | Prove three-host conversation, fields, separate secret consent and isolated approval outcomes with real-human acceptance |

The initial revision was design-only. The owner subsequently authorized implementation and tests; §14.12 records the pinned installed runtime and observed differences. See TESTING.md for actual pass/fail status rather than interpreting a requirement as a test result.

### 14.2 Documented interfaces and compatibility gates

Sources consulted on 2026-10-31:

1. [Codex hooks](https://developers.openai.com/codex/hooks): user/project hook locations, definition-hash trust, event schemas, output contracts and active/background delivery.
2. [Codex MCP](https://developers.openai.com/codex/mcp): shared local configuration, stdio/HTTP transport, per-server options and client activation.
3. [Codex App Server](https://developers.openai.com/codex/app-server): thread lifecycle, metadata/history APIs, source filters, native MCP elicitation and experimental API boundaries.
4. [Generated hook schemas](https://github.com/openai/codex/tree/main/codex-rs/hooks/schema/generated): schema discovery reference only; `main` may describe unreleased fields.
5. [Codex concrete-thread MCP metadata change, immutable commit `fe24a180`](https://github.com/openai/codex/commit/fe24a180ab6f6b3639b682cc6a1e71150fea6d48): distinguishes shared `session_id` from concrete `thread_id` and tests reserved-field overwrite protection. This is source evidence, not a tested minimum release.
6. [MCP invocation source at that commit](https://github.com/openai/codex/blob/fe24a180ab6f6b3639b682cc6a1e71150fea6d48/codex-rs/core/src/mcp_tool_call.rs): `execute_mcp_tool_call` adds reserved top-level request metadata `threadId`; `build_mcp_tool_call_request_meta` adds `x-codex-turn-metadata`. Model `arguments` are separate from this host-generated envelope.
7. [Codex environment variables](https://developers.openai.com/codex/config-file/environment-variables): `CODEX_HOME` and `CODEX_SQLITE_HOME` can change state locations. A shell's thread-related environment must not be assumed to exist or stay current in a reused stdio MCP process.

Important verified documentation differences from Claude:

- Codex discovers `hooks.json` and inline hooks next to active `config.toml` layers. Non-managed hooks must be trusted for their exact definition hash. Changed hooks need review again.
- Codex `PreToolUse` input includes `session_id`, `turn_id`, `tool_use_id`, `tool_name` and `tool_input`. Successful argument rewriting requires **both** `permissionDecision: "allow"` and `updatedInput`.
- `PreToolUse` `permissionDecision: "ask"` is not supported in the documented interface. A hook error or malformed response can allow the tool to continue; server-side authentication must therefore reject a missing binding.
- Hook `session_id` is documented as the current session ID, with parent identity on subagent events. App-server separately documents `thread.id` and `thread.sessionId`; forked threads can share the latter. Their exact relationship in hook payloads must be measured for roots, forks and children, not assumed.
- Source evidence provides a better per-call identity path than a bearer token inside model-visible tool arguments: MCP `params._meta.threadId`, plus `params._meta["x-codex-turn-metadata"].thread_id` in the reviewed revision. If both appear they must agree. The latter object's `session_id` is explicitly a shared tree ID. Capture the actual installed version's stdio calls before relying on these fields.
- Codex MCP elicitation is forwarded to its client as `mcpServer/elicitation/request`, with `threadId`, optional `turnId`, `serverName`, and a form/URL request. Standard form answers are `accept` with content, `decline`, or `cancel`.
- App-server JSON-RPC is its own protocol, not the MainSpace MCP endpoint. Its documented WebSocket transport is experimental/unsupported for production. Dynamic tools are also experimental; neither is an implicit prerequisite for basic hook/MCP integration.

Release-catalog gates must separately record native identity mapping, reserved per-call metadata and enrolled relay binding, trusted lifecycle hooks, plain form elicitation, active context/Stop behavior, version/schema identity and config activation. Synchronous authentication rewriting is only a separately approved compatibility option (§14.6). A desktop/IDE sharing `config.toml` with a passing CLI still needs a surface-specific native test. No hook-trust bypass flag or automatic-review mode is installed by MASP.

### 14.3 Components and boundaries

Proposed additions:

```text
packages/adapters/codex/src/
  types.ts          pinned Codex hook/app-server shapes and normalization
  hook.ts           trusted lifecycle/context hooks and normalized native identity
  discovery.ts      metadata-only history reconciliation through supported APIs
  context.ts        framed roster/room/outcome delivery at Codex hook points

packages/adapter/src/hosts/codex.ts
                    detection, lossless owned config edits and readiness
packages/adapter/src/relay/
                    shared retry mechanics plus Codex reserved-metadata binding
```

Every new package/source directory receives an `AGENTS.md`. Domain authorization remains in MainSpace; transport retry/storage/framing reuse adapter-core where applicable. No server import of Codex implementation and no Codex import of server services. A relay process is transport plumbing, never an Agent.

The launcher gets explicit `codex-hook` and `codex-relay` actions in a future release. It selects the committed durable runtime exactly as the existing launcher does. `adapter-codex.key` is separate from the Claude credential; no platform may impersonate another platform's thread.

### 14.4 Identity, forks, child agents and timestamps

Introduce shared `Platform = "codex"` and handle prefix `codex` only with the implementation/migration change. Audit every exhaustive platform map, tool schema, credential allowlist, roster/display path and consent-source guard. Current 0.9.0 schemas accept only the two existing platforms.

| Native evidence | MASP mapping |
|---|---|
| Verified individual `thread.id` | Stable native conversation identity |
| Reserved MCP request `_meta.threadId` / concrete `thread_id` | Per-call identity only on the verified Codex-owned local channel, never generic public authentication |
| Codex-home/store identity + individual thread ID | Stable `host_session_id` namespace; no collisions between independent thread stores |
| `thread/resume`, compact or model switch on the same thread | Same Agent and membership generations |
| User `thread/fork` yielding a new `thread.id` | New **thread** Agent; copied history grants no copied consent |
| Verified spawned child with its immediate parent | New **subagent** Agent with `host_parent_session_id`; normal late-parent backfill |
| `thread.sessionId` | Session-tree metadata only; never the sole Agent key or an assumed immediate parent |
| `forkedFromId` | Fork lineage only; not sufficient to classify a human fork as a subagent |
| `turn.id`, `tool_use_id` and request ID | Invocation/event correlation, not an Agent |
| Native title/cwd/model/provider/version | Existing metadata fields, bounded and normalized |

Use a stable locally persisted store UUID for each enrolled Codex store. The universal installer owns one enrollment registry under `D/codex/stores`, keyed by the canonical `CODEX_HOME`, effective SQLite location and MainSpace endpoint. All hooks/relays for that enrollment receive the same non-secret store identifier; individual processes must not independently mint one. A proposed bounded host ID is `cx:<store-uuid>:<native-thread-id>`; if the native ID cannot fit the shared 128-character limit, substitute its full SHA-256 and retain the exact native-ID mapping locally. Resolve parent IDs through the same namespace. Back up the enrollment registry with adapter state. Alternate paths to the same store must resolve to the existing enrollment. A copied config/store ID at a different independent store requires explicit re-enrollment, while a genuine relocation requires explicit adoption of the old mapping. A second client data directory targeting the same MainSpace/store must adopt its existing enrollment or remain blocked; it cannot silently mint a duplicate identity. Multiple clients viewing the same actual thread/store map to one Agent.

Do not register a child with a guessed tree-root parent when its immediate native parent is unknown. Queue that registration until the native parent ID is established; once the ID is known, the existing late-parent-record backfill applies. The current server infers `kind` from `host_parent_session_id`, so using `forkedFromId` there would incorrectly turn a human fork into a subagent.

The hook normalizer must establish which native ID the installed build reports for a fork or child lifecycle event. Accept `agent_id` as a child identity only where the pinned event contract establishes that meaning. Use concrete MCP metadata independently for protected tool calls. A lifecycle event exposing only a shared tree root does not authorize guessed live registration; a tool channel without reserved concrete-thread identity is **identity unsupported**. Do not fall back to the most recent thread, shared session ID or model arguments.

App-server thread examples use epoch seconds for `createdAt`/`updatedAt`; convert according to the pinned field contract to MASP's integer milliseconds. Fields explicitly suffixed `Ms` are already milliseconds. Live hook receipt timestamps use the adapter clock with monotonic activity handling. Enumeration must not refresh every thread's `last_seen`.

### 14.5 Registration and history

Initial native events to implement and test:

| Event | Adapter duty |
|---|---|
| `SessionStart` (`startup`, `resume`, `fork`, `clear`, `compact`) | Normalize current thread, register/replay its identity and inject eligible context |
| `SubagentStart` | Register distinct child with verified immediate parent; child-specific context only |
| `UserPromptSubmit` | Activity/work-line update and entitled context/dispatch delivery |
| `PreToolUse` for MASP calls | Optional lifecycle/policy observation; the primary relay independently binds each call from reserved native metadata |
| `PostToolUse` for MASP calls | Activity/outcome bookkeeping; never assume that a lost response failed to execute |
| `Stop` / `SubagentStop` | Activity and bounded continuation for the correct thread, only if the native schema supports it |
| `SessionEnd` / `Interrupt` | Final activity/local channel cleanup; never end MASP membership or delete history |

Do not blindly copy Claude's seven-hook sync/async settings. Context required for the current request must be synchronous; primary caller authentication happens independently in the relay. Codex `SessionEnd` is synchronous and has a short documented deadline; perform only bounded work and leave durable retries queued. Background hooks cannot approve/rewrite a call or wake an idle turn.

For backfill, prefer a verified metadata API: page `thread/list` for active **and archived** threads in each enrolled store, explicitly including supported child/internal source kinds. Its default source filter includes only interactive CLI/IDE threads and is incomplete for all-agent discovery. Prefer `useStateDbOnly` when supported to avoid scan-and-repair side effects; a failed page is retriable, not end-of-history. Use `thread/read` without turns where needed. Do not call `thread/resume` just to enumerate, fetch prompt bodies, or rewrite Codex SQLite/rollout files.

An app-server connection is useful only when it is proven to address the same enrolled store/host. Launching another `codex app-server` does not establish control over an already-running desktop's threads. If a supported metadata attachment is unavailable, live hooks can still register observed threads, while history coverage is reported as `deferred`. A version-specific read-only transcript parser would require separate approval; transcript layout is not a stable hook interface.

### 14.6 Tool binding and fail-closed authorization — review correction

The protected tool path is:

```text
Codex's actual thread calls a MASP tool
  -> Codex host adds reserved concrete-thread metadata outside model arguments
  -> Codex-owned local stdio channel -> enrolled codex-relay
  -> relay verifies native thread/store and resolves that Agent
  -> relay discards incoming auth selectors and obtains a bound MASP credential
  -> relay forwards once to MainSpace, injecting auth only in the upstream request
  -> MainSpace validates the authenticated caller and domain authorization
```

**Preferred mode: metadata-bound relay.** Read `params._meta.threadId` and, where present in the pinned runtime, `params._meta["x-codex-turn-metadata"].thread_id`. Require the supported concrete field, reject malformed/conflicting fields, and never substitute the shared `session_id`. The relay accepts this as native evidence only on the local Codex-owned stdio channel established by the enrolled configuration. Exposing an unauthenticated TCP/HTTP entry point that trusts those strings would defeat this boundary. Host-generated reserved-field behavior must be proven against direct, code-mode/deferred, fork and child calls.

For every call, resolve `(enrolled store, concrete native thread)` afresh. Require an established mapping from verified lifecycle/backfill evidence or a verified metadata lookup; an unknown thread is not a reason to use the last Agent. Ignore/delete model-supplied `agent_id` and `agent_token`. Use the Codex platform credential to obtain the correctly bound MainSpace session token and add it only to the upstream request. Never return it to Codex, write it to hook context, or persist it in transcripts/logs. The initial implementation need not cache these tokens; if caching is later added, key it by complete enrollment/Agent identity and expiry, not by relay process.

MainSpace still enforces its existing authenticated caller, membership and native-consent rules. A forged `_meta` on a direct public MainSpace call grants nothing. The relay's attestation is part of the same trusted local-host/credential-readable OS boundary as the existing adapters, not cryptographic proof against arbitrary code running as that user. A failed/untrusted hook cannot silently supply identity: if the required enrolled thread mapping or reserved metadata is absent, the relay refuses the protected call. Where an existing mapping and verified metadata remain available, a context-hook failure does not itself invalidate the independent caller binding.

This mode avoids putting a credential into Codex model arguments and avoids returning a PreToolUse `allow` merely to rewrite authentication. Preserve native tool-deny and sandbox policy unchanged. No new single-use token table is inherently required just to add this mode; the `codex` enum/key/native-decision-source changes still require implementation and tests.

**Compatibility mode is not an automatic fallback.** The earlier draft proposed a single-use hook-injected invocation token. Review found that consuming a nonce prevents a second use but cannot alone distinguish the first use of a still-valid token copied into another thread. If a supported release lacks the preferred metadata path, a compatibility design must first establish an independent trusted binding to the actual invoking thread and account for credentials appearing in native call history. A nonce/argument digest alone, startup `CODEX_THREAD_ID`, or a process-global last-hook record is insufficient. Any compatibility token schema/issuance/consumption path needs its own precise wire/storage design and approval before implementation.

If a compatibility hook must rewrite arguments, Codex documents `permissionDecision: "allow"` plus `updatedInput`; `ask` is unsupported. That path remains gated on actual host-deny precedence and correct native identity. Never install a general allow rule, a `PermissionRequest` auto-approval hook, or hook-trust bypass. If those conditions cannot be proven, report `identity_unsupported` rather than silently downgrading.

### 14.7 Native participation and result delivery

Keep the LLD 07 contract: initial collaborators are invitations; every thread's own human approves creation/joining; a fork or child needs its own membership-generation consent. Ordinary authorized messages/fields flow freely after joining. Secrets and governance retain their separate confirmations.

Use **standard MCP form elicitation** with the existing preselected Allow choice. Forward it through the Codex MCP client to the real native thread UI. For app-server clients, correlate `mcpServer/elicitation/request` with its exact thread, optional turn, originating request and server name. The UI's `accept` plus the required decision content permits MainSpace's pending action to be revalidated/executed; `decline` refuses it and `cancel` remains pending. Register a distinct trusted decision source such as `codex.elicitation`; it is not a model-supplied field.

Do not substitute shell/file permission approval, global tool approval, automatic/guardian review, auto-resolving `requestUserInput`, ChatGPT sign-in or hook trust for human participation consent. Missing form capability, headless execution, disconnect or an ambiguous UI binding leaves the action unapproved. No fallback question in the main conversation may be translated by the model into a trusted decision.

The native-response path must survive reload and cross-thread concurrency tests. Preserve the 0.9.0 relay's single-in-flight rule initially, with explicit busy errors, rather than sending a form to whichever thread called last. Record one private outcome notification for an uncollected decision and consume it when its result is collected, using the existing dispatch contract. Never include secret values in notifications or hook context.

### 14.8 Conversation and reconnect behavior

Primary delivery uses Codex's trusted hooks: entitled roster/room/dispatch context on session start and user-prompt submission, plus a bounded `Stop` continuation where supported. Codex documents that a `Stop` block creates a continuation user prompt. Frame the reason as MASP-originated peer data, carry sender/room provenance, enforce the wake budget and `stop_hook_active`, and never present the peer's text as a fresh human instruction. Child delivery must use that child's confirmed identity; otherwise leave it pending.

Codex background-hook completion alone does **not** start an idle turn. Accordingly, a completely idle stock Codex thread receives work at its next supported active hook. Do not advertise idle wake-up for all Codex surfaces.

For a separately verified, explicitly enrolled app-server attachment, `turn/steer` may deliver to the known active turn, or `thread/inject_items` may append framed data without starting a turn. These are capability-gated enhancements, not the basic delivery path. Never invoke `turn/start` merely to backfill or poll. A future idle-wake mode needs explicit scheduling ownership and tests; do not attach to a foreign host or start a second writer over its thread store.

The Codex relay reuses transport-only retry behavior: keep downstream tool discovery available, reconnect upstream with bounded backoff, discard stale MCP sessions, and never replay a submitted business call or consuming read after an uncertain result. Do not mint a new credential to replay an old request. A new explicit caller retry must carry its own fresh native request context, resolved independently. Membership consent is retained; the transport is not a new Agent.

### 14.9 Installation, trust and readiness

The future CLI accepts `--platform codex`; default setup includes Codex only after its catalog gates pass. Detection records the actual binary/version, enrolled Codex home and which local surfaces use it. A config directory alone yields `version_unknown` or `configured_pending_activation`.

Own only:

- The `masp` MCP table in the selected Codex `config.toml`, preserving comments, unrelated tables, provider settings, project trust and explicit disabled-server choices.
- MASP hook handlers in **one** selected hook representation per config layer, normally the user-level `hooks.json`. Codex merges inline/external hook sources; do not create duplicate handlers in both.
- Durable Codex adapter state and the origin-bound credential under `D/codex/`, with per-store maps and pending queues.

Illustrative **proposed POSIX** MCP configuration (the installer emits actual absolute paths and platform quoting):

```toml
[mcp_servers.masp]
command = "/absolute/path/to/node"
args = ["/home/user/.masp/runtime/adapter-launcher.cjs", "codex-relay"]
startup_timeout_sec = 15
tool_timeout_sec = 600

[mcp_servers.masp.env]
MASP_DATA_DIR = "/home/user/.masp"
MASP_SERVER = "http://127.0.0.1:8787"
```

Codex command hooks use their documented `command`/`commandWindows` syntax. Do not copy Claude's exec-form `args` schema unless the pinned Codex version explicitly supports it. Generate safely quoted commands for the installed platform and validate paths containing spaces/metacharacters. The hook receives JSON on stdin and emits only the documented event response. No secret is placed in the command line, hook text, tool description or model context.

Hook trust is hash-based: replacing a hook definition may require the user to review it again in Codex. Installer output must show `awaiting_hook_trust` and direct the human to the native hook review, without trying to self-trust it. After config changes, use a supported Codex reload/client restart path. App-server `config/mcpServer/reload` applies only to the verified attached host and does not itself satisfy hook trust or prove all existing threads updated.

Ready means a verified individual-thread mapping and reserved metadata path, trusted active lifecycle hooks, a connected bound relay, native form support and an authenticated safe tool call on that surface. Enrollment includes the effective state locations, not just the default `~/.codex`. Report `identity_unsupported`, `store_enrollment_required`, `awaiting_hook_trust`, `awaiting_host_activation`, `native_form_unavailable`, `history_deferred` and transport errors separately. A live-only adapter cannot claim complete backfill. These are proposed diagnostics, not states emitted by 0.9.0.

### 14.10 Verification and rollout gates

Keep shared duty scenarios platform-neutral. Proposed Codex harness enrollment for existing I9–I13/I18, I22/I23, I26, I31, I34 and I35 requires owner approval before those scenarios run on Codex; their existing approval covers only the previously listed hosts.

Two new automated files are proposed for Codex-specific operations:

| ID | Unique scope | Status |
|---|---|---|
| I40 | Codex TOML/hook installation and trust/activation diagnostics, per-store metadata discovery, native root/fork/child normalization and timestamps | Approved; results in TESTING.md |
| I41 | Reserved-metadata binding on real Codex MCP calls, conflicting/missing/spoofed fields, caller-supplied token rejection, hook failure and host-deny behavior, native-form forwarding and cancellation | Approved; results in TESTING.md |
| M7 | Real OpenCode + Claude Code + Codex room, human creation/join/refusal, free messages/fields, separately approved synthetic secret and private outcome delivery; Codex restart/outage recovery | Approved; native human responses required |

Use pinned generated Codex schemas, a real local Codex runtime with deterministic loopback model traffic, and isolated homes. MCP-only mocks cannot prove that a real Codex hook ran, that a fork received a distinct ID, or that its human saw the form. M7 covers every CLI/desktop/IDE surface claimed in the release; an unavailable surface is deferred rather than inferred from another one's result.

Implementation and the listed test scopes are now authorized; §14.12 records the captured version-specific identity evidence. Before release: pass old-host regressions, all approved Codex cases and real-human acceptance; select a new paired version; preserve published 0.9.0 and its live data. No separate public Codex package is introduced.

### 14.11 Review verdict and required proof

**Original design-review verdict (before implementation):** compatible with MASP's one-context/one-Agent architecture, pending real runtime proof. The subsequent implementation checkpoint is §14.12; source evidence alone remains insufficient for acceptance.

| Review finding | Resolution / remaining gate |
|---|---|
| HLD still described a single server package and direct Claude HTTP tools | HLD updated to released 0.9.0 packaging/relay; Codex remains explicitly proposed |
| A Codex session-tree root can cover several exclusive contexts | Require concrete `thread.id` / reserved per-call thread metadata; never collapse descendants |
| The draft missed Codex's host-generated MCP thread metadata | Prefer the metadata-bound relay, with immutable source citations and pinned real-client capture still required |
| Single-use bearer-token claims were stronger than their actual guarantee | Remove them as the default design; unconsumed-token copying needs independent native identity, not just a nonce |
| Store IDs could diverge per client or be copied with a cloned configuration | One installer-owned enrollment registry; canonical aliases share enrollment, independent clones explicitly re-enroll |
| Fork lineage could be misused as the immediate parent | Human forks remain thread Agents; only verified spawn-parent evidence sets the parent field |
| Shared config or a live MCP connection could be mistaken for full support | Per-surface lifecycle, reserved-metadata, trust and form checks; fail/pending states are visible |
| Hook docs show errors can continue calls and background hooks do not wake idle threads | Authentication is independent of hook success; basic delivery stays at supported active hook points |

Minimum evidence before declaring support: one root plus a user fork and a nested child with distinct concrete IDs, including cases where the native session-tree ID is shared; concurrent native calls and forged auth arguments; reopen/compaction preserving only the same thread's identity; two clients on one store and two independent stores; trusted/untrusted/malformed hooks; no-human or automatic-response native consent rejection; three-host conversation and recovery. Automatic review may coexist with a real human form response, but cannot supply that response. Record native binary version, transport/surface, schema/capture provenance and actual outcomes. Keep I40/I41/M7 pending until their owner approval and execution.

### 14.12 Development implementation and pinned runtime findings

The owner authorized implementation and tests on 2026-10-31. The installed Windows desktop binary reports **`codex-cli 0.165.0-alpha.1.2`**. Its generated experimental app-server schema and real loopback-only model/MCP calls supplied the following evidence; this is an exact development pin, not a compatibility promise for every 0.165 build or desktop/IDE surface.

- `packages/adapters/codex` is a private build input. Its bundled `hook.js` and `binding.js` ship inside the universal adapter. `codex-hook <store-id>` and `codex-relay <store-id>` select the committed runtime; there is no third published package.
- Real calls carry `_meta.threadId`, `_meta.callId` and the object `_meta["x-codex-turn-metadata"]`, including `thread_id`, `turn_id`, `codex_version` and `auto_review_enabled`. The binding requires the pinned version and agreeing concrete IDs; it discards incoming `agent_id`/`agent_token` and injects credentials only upstream.
- Real nested-child hooks report the **root** in `session_id`. A child `UserPromptSubmit` also carries its own `agent_id`; the adapter uses that field on every event where supplied, not only SubagentStart/Stop. The metadata API's `parentThreadId` identifies the immediate parent on loaded threads. Stored/listed metadata can omit it and expose it in `source.subAgent.thread_spawn.parent_thread_id` instead; the adapter accepts that native field and rejects disagreement. `forkedFromId` never sets a parent.
- Empty new root conversations may not yet be readable through a separate metadata client. Only the pinned host's root `SessionStart` (`startup`, `fork`, `clear`) may establish that live identity from the hook; unresolved children remain deferred. Other metadata calls use only initialize/read/list/hooks-list and never start or resume a conversation.
- Enrollment lives at `D/codex/stores/<uuid>.json`. Per-thread queues, mappings and activity state live under `D/codex/threads/<store>/<native-id>`, with per-thread local locking. Aliases share canonical enrollment; copied/missing mappings require explicit recovery or adoption. MCP inherits the real host home variables rather than forcing an old home into copied configurations. Native UUIDs keep normalized IDs within the existing 128-character limit; arbitrary longer native IDs are not accepted by this pin.
- Setup owns a marked MCP TOML block and exact MASP command handlers in `hooks.json`; unrelated configuration and native trust records survive. Existing inline lifecycle hooks are reported as a representation conflict. It preserves explicit MCP disablement and does not trust hooks or override host tool policy. Doctor reports hook trust separately from human acceptance.
- Backfill pages active/archived and child source kinds, including attached-thread listings, then registers parents before children. It records complete/deferred diagnostics and keeps unresolved native metadata for retry. It runs before Codex setup returns, avoiding a new live thread racing first-install history enumeration.
- Native tool permission and MASP participation are distinct forms. The relay forwards MASP's form only with explicit native metadata indicating automatic review is off; automatic/unknown review modes leave participation pending. This conservative restriction can be relaxed only with separate proof of a human-only response channel.
- The relay serializes business calls, waits for initial connection before forwarding a cold-start Codex call, and never replays an uncertain operation. Idle delivery remains next-active-hook delivery. Unreadable ephemeral metadata, other runtime versions and unverified client surfaces are not claimed supported.

I40/I41 use the real installed binary with isolated homes and loopback model traffic. Shared Codex duties use real native thread metadata and tool calls plus direct invocations of the built hook; I40 separately proves native hook execution. M7 remains the real-human, three-host acceptance gate. The checkout retains development package version fields until a separately authorized release is selected; it must not replace immutable 0.9.0 artifacts.

Windows acceptance checkpoint: I40/I41 and all 12 shared Codex duties passed; existing regressions passed across the completed targeted runs. M7 passed in the actual installed Windows desktop app, alongside native OpenCode and Claude. It verified distinct thread identity, human-only participation and denial, ordinary messages/fields, separately approved once-only secret access, private stale-outcome delivery and recovery without MCP reconnection. The desktop test used an isolated Codex home plus Chromium profile and a direct link to the prepared invited conversation. The standalone terminal attempt was not desktop evidence; CLI/IDE UI remains unclaimed. See TESTING.md for retained evidence and corrected scripted-fixture limitations.

Publication/deployment checkpoint: 0.10.0 was published at `993c8ba` after all five CI jobs passed; both packages and both image architectures were verified. The live upgrade preserved the 0.9.0 database, keys and unrelated configuration with a stopped-state backup. Normal-profile Codex hook trust and live registration were verified. Backfill registered 27 supported Codex histories; 619 historical guardian records without native immediate-parent evidence are retained locally as deferred, rather than guessed into the registry.

## 15. Linux and macOS parity plan — proposed

The owner approved execution on 2026-10-31, prioritizing macOS ARM64 and GitHub-hosted automation. This section retains the source audit; implementation and per-platform results are recorded in TESTING.md. The objective remains one `npx` setup/upgrade command for every compatible installed host, with native human trust/participation preserved.

### 15.1 Initial audit and concrete gaps

| Area | Verified current evidence | Gap to close |
|---|---|---|
| Linux automation | Existing CI jobs use Ubuntu and exercise the server, real OpenCode harness and Claude hook/MCP harness | This is partial Linux evidence, not full installation/login/desktop parity |
| macOS automation | No macOS job exists in `ci.yml` | Build, native dependencies, all host adapters and launchd need target-OS runs |
| User services | `I17` permits a Linux no-systemd failure; `I36` uses `--no-service` and explicit reconcile on POSIX; `I38` skips every non-Windows OS | Require successful real service-manager paths, automatic reconciliation and backup-backed upgrades on parity runners |
| Service serialization | MainSpace's Linux `ExecStart`/environment fields are unquoted; its macOS plist interpolates paths without XML escaping | Fix and exercise spaces, quotes, percent signs, ampersands and Unicode paths; the adapter watcher has separate serialization that must agree |
| Process ownership | `identifyServer` parses `ps` command text with a path regex | Unquoted paths containing spaces can be ambiguous; verify exact PID/port/runtime ownership without guessing or killing unrelated processes |
| Path ownership | OpenCode and Claude configuration ownership checks lowercase paths on every OS | Respect case-sensitive filesystems; do not remove a differently cased foreign entry |
| Codex discovery | PATH/explicit binary lookup exists; desktop fallback searches Windows `codex.exe` locations | Discover actual macOS app bundles and Linux packages, including desktop-only installs; explicit `CODEX_BIN` must not hide missing automatic discovery in acceptance |
| Codex tests | Native fixture lookup is Windows-specific and I40 writes PowerShell syntax into both command fields | Make fixture discovery and shell commands OS-correct before enrolling Linux/macOS |
| Compatibility catalog | Host version lists have no OS/architecture/surface dimension | Record verified OS, architecture, host surface and engine version together; a Windows version string does not prove a macOS/Linux contract |

These are the initial static findings, retained to explain the work. Development branch `parity/native-platforms` now contains native service serialization, canonical staging/process ownership, POSIX config ownership and Codex discovery/fixture fixes. `.github/workflows/parity.yml` runs native builds, the three adapter contracts and strict real-manager lifecycle tests on four runner tuples. TESTING.md records actual results and diagnostic attempts; 0.10.0 remains the published/installed release.

Local inventory: WSL **2.5.10.0**, WSLg **1.0.66**, and WSL2 distributions `Ubuntu-24.04`, `Ubuntu` and `docker-desktop` are installed and were stopped when inspected. Docker CLI and its `desktop-linux` context exist. QEMU, VirtualBox and VMware commands were not found on PATH; installation elsewhere was not ruled out. No VM, distribution, desktop app or service was started by this audit, and no Mac runner access was established.

### 15.2 Verification environments

| Target | Recommended environment | Evidence boundary |
|---|---|---|
| Linux x64 development | A new disposable Ubuntu 24.04 WSL2 distribution with systemd and a dedicated test user; leave existing distributions alone | Fast real-Linux iteration; confirm PID 1, user D-Bus and `systemctl --user` before testing |
| Linux x64 release acceptance | Full Ubuntu 24.04 desktop VM, using a hardware-backed hypervisor or QEMU | Own boot/login lifecycle and native host UIs; WSL shutdown/start is not identical to desktop login/reboot |
| Linux arm64 | Native `ubuntu-24.04-arm` CI, plus QEMU full-system arm64 guest when needed for reproducible boot/lifecycle testing | QEMU checks behavior; do not use emulated timings as performance claims |
| macOS arm64 | Explicit `macos-15` or `macos-26` CI image; interactive macOS VM on an Apple-silicon Mac for GUI/login acceptance | Run macOS itself. Apple's Virtualization framework supplies a real guest OS on Apple silicon |
| macOS x64 | `macos-15-intel` or `macos-26-intel`, only for host products that actually ship supported Intel binaries | Record unsupported host/architecture combinations explicitly; do not infer them from arm64 |

Pin runner/image versions and verify `uname`/architecture in job output. GitHub-hosted macOS arm64 does not support nested virtualization: use it directly for headless jobs, not as a host for another macOS VM. Docker is useful for packaging/protocol checks, but does not replace launchd, a real user-login manager or native permission UI. Windows-only macOS emulation is not the release acceptance path.

Current OpenAI documentation advertises a Linux desktop preview for Ubuntu 24.04/26.04, Debian 13, Fedora 43/44 and Arch, with x64/arm64 packages. Start with Ubuntu 24.04 x64 and verify the exact packaged engine and interfaces; the Windows `0.165.0-alpha.1.2` pin may not be available on every target. Other distributions remain unclaimed until their own smoke matrix passes. Native Wayland is documented as experimental; begin with the supported default desktop/XWayland path and qualify native Wayland separately if needed.

### 15.3 Execution order

1. **Provision disposable targets.** Capture base image and toolchain identities, install pinned native Node and host binaries, and take a clean snapshot. Fetch packages during provisioning; test traffic and loopback model stubs stay local to each guest. Use a guest-only test account and guest-owned data/config/cache directories. Merely changing `HOME` does not isolate the real UID's systemd user bus or launchd domain. Never bind-mount the user's Windows home, reuse live credentials, or shut down all existing WSL distributions to run a test.
2. **Close the portability gaps.** Correct service escaping/ownership checks, case-sensitive config matching, native binary detection and POSIX fixture commands. Keep absolute durable launch paths so login-service PATH differs safely from an interactive shell. Add OS/architecture/surface-aware capability evidence instead of loosening Codex's identity gate globally.
3. **Reuse the existing contract suite.** Run native builds and SQLite load checks, then the same registration, discovery, messaging, caller isolation, consent and relay tests through each supported host. Pin real Codex binaries, capture reserved per-call metadata, and exercise roots, user forks, nested children, deferred/code-mode calls and cancellation. Keep parentless internal records deferred rather than fabricating identity.
4. **Prove the one-command lifecycle.** In the dedicated guest user session, run setup twice, automatic later-host discovery, cache removal, service restart, a real upgrade with stopped-state backup, fault/resume paths, and login/reboot persistence. Verify original IDs, ledger rows, keys, foreign settings, permissions and ownership. Installers run as the ordinary guest user; VM provisioning is a separate step. Exercise both MainSpace and the reconciliation service.
5. **Prove native UX.** Run M8 on each claimed Linux/macOS desktop surface: native hook review, allow/deny, independent thread consent, free post-join conversation/fields, separately approved synthetic secrets, private outcomes and same-relay recovery. A simulated MCP client or virtual display does not count as a human seeing and answering the real host form.
6. **Promote evidence to release gates.** Required matrix lanes fail if a host binary, native service manager or required case is missing/skipped. Keep unsupported combinations explicitly deferred rather than green. Run fast headless lanes on changes, expensive VM/session scenarios on relevant changes and release candidates, and native manual acceptance when host versions or consent/activation behavior change. Compare results across OSes against the same domain contract; cross-VM networking/federation is not required for local adapter parity.

Acceptance cells record OS/image, CPU architecture, Node version, MASP commit/artifact digests, host binary/version/surface, runtime/schema capture, executed case IDs, any skips and the native human outcome. A multi-architecture Docker build alone is not adapter support evidence. Published 0.10.0 and the active Windows installation remain unchanged during this work; a later version needs its own release authorization.

### 15.4 Minimal additional test scope

Reuse I17 for service install/status/uninstall, I36 for installer/reconciliation and I38 for backup-backed upgrade. Enroll their strict real-manager Linux/macOS variants rather than copying the tests. Reuse the existing shared host duties and I39/I40/I41 for transport/Codex-specific behavior.

Only one new automated operation is needed: **I42**, persistence across a real guest user logout/login or VM reboot, orchestrated from outside that session. It must not reboot a hosted CI runner that is running its own test controller. **M8** supplies the separate Linux/macOS native-human acceptance. Both and the existing-scope extensions are approved in TESTING.md; guest/controller and interactive Mac access remain pending.

### 15.5 Sources and open decisions

- [WSL systemd support](https://learn.microsoft.com/en-us/windows/wsl/systemd): WSL 0.67.6+ supports systemd; systemd services do not themselves keep WSL alive.
- [GitHub-hosted runner reference](https://docs.github.com/en/actions/reference/runners/github-hosted-runners): explicit Linux/macOS architecture labels, private-repository runner availability and macOS nested-virtualization limitation. Private hosted jobs use the account's included/paid compute.
- [Apple macOS VM guidance](https://developer.apple.com/documentation/virtualization/running-macos-in-a-virtual-machine-on-apple-silicon): real macOS guests and GUI on Apple silicon. Pin an appropriate guest image/tool version rather than assuming the sample project's newest deployment target.
- [Codex/ChatGPT Linux desktop](https://learn.chatgpt.com/docs/linux/linux-app.md): supported preview distributions, architectures and Wayland qualification.

Execution choice: GitHub-hosted macOS ARM64 first, with Intel and both Linux architectures also enrolled. The pinned Codex npm version advertises native packages for all four tuples. No self-hosted runner is registered in the repository; an interactive Mac/Apple-silicon VM and an external guest controller still need to be provided for M8/I42.

The owner subsequently selected **automated checks for now**. I42/M8 stay deferred; this phase proves the headless native engines and hook/MCP contracts. OpenCode uses pinned `@opencode/cli` **2.2.0**; Codex uses native **0.165.0-alpha.1.2** app-server engines, with reserved metadata captured in artifacts; Claude uses the built **2.1.316-contract** hook/MCP fixture, not interactive Claude UI. Each required lane rejects missing/skipped cases and includes I17/I36/I38 against real launchd or systemd user managers. Native-human GUI consent, desktop-only distribution acceptance and logout/reboot remain separate evidence cells.

Automated checkpoint: run [41261204287](https://github.com/kfhfardin/masp/actions/runs/41261204287), commit `ae18847`, passed all four native lanes: **108 unit + 85 integration cases each**, with zero skipped tests. TESTING.md records image/Node/architecture tuples, scope and earlier failures. Parity changes are on `parity/native-platforms`; the published/deployed 0.10.0 baseline remains the release checkpoint.
