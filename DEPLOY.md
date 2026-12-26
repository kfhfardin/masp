# Deploying MASP

An operator guide for release **0.13.1**. Verification and deployment evidence lives in [TESTING.md](TESTING.md).

## Supported operating model

One MainSpace process, one SQLite database (schema v12), one local owner, and any compatible OpenCode, Claude Code or Codex host on the same machine. The server listens on `127.0.0.1:8787` by default and keeps its state in `$MASP_DATA_DIR` (default `~/.masp`).

Supported hosts: OpenCode (in-process V2 plugin), Claude Code (hooks plus a local stdio MCP relay) and the Codex desktop app (hooks plus a metadata-bound MCP relay), verified on Windows. On macOS, setup also finds the Codex app's engine (`Codex.app`); every release runs the Codex contract (I40) on macOS, Apple silicon and Intel, with the pinned engine, but the macOS desktop app itself has not been checked by hand.

| Host | Supported builds | Verified builds |
|---|---|---|
| OpenCode | 2.2.0 or newer | 2.2.0, 2.2.5 |
| Claude Code | 2.1.316 or newer | 2.1.316, 2.1.318 |
| Codex desktop (Windows; macOS found, not checked by hand) | engine 0.165.0 or newer (0.x) | 0.165.0-alpha.1.2, 0.166.0-alpha.5.1, 0.166.0, 0.177.1 |

Support is a floor per host (`HOST_SUPPORT` in `@masp/shared`): a newer build or a prerelease is accepted and configured as untested (`doctor` reports `support: "untested"` for it); an older or unreadable one is refused. OpenCode and Claude Code have no ceiling. Codex has one, `maximumMajor`, the major of the newest tested engine: a newer major is refused for calls (`CODEX_VERSION_UNSUPPORTED`) and reported `incompatible` by setup and doctor, because Codex identity rests on per-call metadata whose meaning a new major could change without changing its shape. To lift it, verify the new engine end to end and add it to the tested list; the ceiling follows. CI parity runs the newest verified Codex engine (`0.177.1`). Codex CLI/IDE UI is not claimed, and other Codex engine versions fail the compatibility check.

Docker packaging and a Compose/Caddy profile exist, but they add no multi-user identity, remote credential provisioning, OAuth or federation. Those remain roadmap work. A completely idle Codex session is not woken: it receives queued work at its next turn. A completely idle Claude Code session is woken only for a continuous room's message, by a background `Stop` hook installed under standing permission (LLD 14 §13.3); other work waits for its next turn.

## Install

Two packages on the public npm registry (`@masp-ai/server` and `@masp-ai/adapter`, published with provenance; their commands are `masp` and `masp-adapter`), an image on GHCR and tarballs on GitHub Releases. No account, token or registry setup is needed:

```sh
npx --yes @masp-ai/adapter setup       # opens the dashboard, signed in, when it finishes
npx --yes @masp-ai/adapter doctor
npx --yes @masp-ai/adapter dashboard   # open the dashboard signed in at any time
```

**Setting MASP up for someone (an AI assistant or a script).** Run `setup` (then `upgrade` if `doctor` reports another running version) from outside a source checkout, then `doctor`. A non-interactive run does not open a browser, so finish with `dashboard`: it opens the user's browser on their dashboard, already signed in. Tell the user the two steps only they can take: trusting the MASP hooks when Codex asks, and approving a room invitation inside each agent's own window. Never read, print or paste `owner.key` or any adapter key; `dashboard` makes that unnecessary. If no browser can be opened, `dashboard --no-open` prints a link that works once, within a minute.

`masp-adapter` bundles the OpenCode, Claude Code and Codex adapters and stages the matching `masp` server under `$MASP_DATA_DIR/runtime/releases/<version>`. Service, hook and relay paths are durable and do not depend on npx's cache. No per-host package, registration command or manual config edit is needed. The standalone `@kfhfardin/opencode-masp` and `@kfhfardin/claude-code-masp` packages are retired.

Run the published command outside an uninstalled source checkout: npm may prefer a declared local workspace even when its command shim is not installed. Developers use the repository's `npm install` and build instead.

To verify tarballs independently, download the Release assets (`gh release download v0.13.1 -R kfhfardin/masp -p '*.tgz'`) and compare their digests. `npm view @masp-ai/adapter@<version> dist.integrity` shows the registry's digest, and the npm page links each version to the workflow run that built it (provenance).

**Installed 0.12.5 or earlier?** Those releases came from GitHub Packages under `@kfhfardin/*`. Upgrading needs nothing new: `npx --yes @masp-ai/adapter upgrade` installs the public packages into the same managed layout. The `@kfhfardin` registry lines in your npm configuration are no longer needed and can be removed. Upgrade to 0.12.9 or later rather than 0.12.8: with 0.12.8, a Claude Code or Codex session that was open during the upgrade keeps its old relay, which refuses the renamed package and answers `INCOMPATIBLE_RELEASE` until you run `/mcp` and reconnect `masp` (Claude Code) or start a new thread (Codex). From 0.12.9 such sessions move to the new release on their own within a minute.

### What setup does

1. Detect supported hosts and check version compatibility; `--platform` limits the run to one.
2. Take the installation lock, stage the exact paired versions, and verify catalog/file integrity and the native SQLite runtime.
3. Verify an existing matching MainSpace, or install and start the local server service. A different running version requires `upgrade`.
4. Install origin-bound credentials from the matching local data directory, preserving existing keys and adapter queues.
5. Update the MASP-owned parts of OpenCode, Claude Code and Codex configuration, preserving everything else. Claude Code gets hooks on eight events (`SessionStart`, `SubagentStart`, `UserPromptSubmit`, `Stop`, `SubagentStop`, `SessionEnd`, `PreToolUse`, `PreCompact`), plus a background `Stop` hook under standing permission, and the `masp` MCP entry. Codex gets seven lifecycle hooks, a metadata-bound relay entry and a durable store enrollment; trusting those hooks is the human's step in Codex. Under standing permission MASP's own Codex entry also gets `default_tools_approval_mode = "approve"` unless you set a value yourself.
6. Save installation state and enable all-host reconciliation unless disabled.
7. In an interactive terminal, open the dashboard signed in (`--no-open` skips this; `--json`, `--plan`, piped output and `CI` never open a browser).

### After setup, once per host

| Host | What the user does |
|---|---|
| OpenCode | Nothing; OpenCode reloads the plugin when its entry changes. Open a session |
| Claude Code | New sessions use MASP at once. A session that was open during setup needs `/mcp` → reconnect `masp` once; later upgrades need nothing (the relay follows them) |
| Codex | Approve MASP's hooks once, all together: `masp-adapter approve-hooks` shows each hook's exact command and asks (an agent that runs it for you asks you first and adds `--yes`); then restart Codex. Or review and trust them when Codex asks, or with `/hooks` in a terminal thread. `doctor` shows `awaiting_hook_trust` until then |

Claude Code's auto mode runs MASP tool calls under standing permission: the `PreToolUse` hook answers `allow` with the session-bound input (LLD 14 spike S1). With `--permissions ask`, a MASP tool that has no MASP form gets the bound input and no decision, and auto mode may refuse it because the hook changed the input after auto mode checked it; switch auto mode off (Shift+Tab) in that session. Registration, context, delivery and token usage do not depend on the tools and keep working.

Setup never restarts a host application, trusts hooks for you or approves SubSpace participation. A running host may need its normal configuration reload to pick up a new MCP entry. Interactive terminals get a short per-host receipt; piped output and `--json` stay machine-readable.

| Command or flag | Effect |
|---|---|
| `setup` (default) | Install or reconcile the paired runtime and every compatible detected host |
| `upgrade` | Backup-backed paired upgrade of an existing installation |
| `doctor` | JSON diagnostics; exit code 3 when something needs attention |
| `dashboard` | Open the local dashboard signed in, with a one-time link created from `owner.key` (one use, one minute); `--no-open` prints the link instead |
| `enable <platform>` / `disable <platform>` | Change managed-host policy; explicit exclusions are respected by reconciliation |
| `notify [on\|off]` | Without an argument, check once for token-usage warnings and held messages and show a desktop notice; `on`/`off` turns the watcher's notices on or off. Invitations and common-tool shares raise no notice (they are on the dashboard) |
| `--platform opencode\|claude-code\|codex` | Configure one platform only |
| `--server <origin>` | Target origin. A loopback origin selects the native service port (default 8787); a remote origin does not start a local service |
| `--no-service` | Configure adapters without installing or starting MainSpace; a matching authenticated server must already be running |
| `--plan` | Show the proposed runtime and configuration changes without writing |
| `--no-watch` / `--watch` | Disable or enable future-host reconciliation |
| `--codex-compact <percent\|off>` | Codex only. The share of the context window above which Codex compacts after a turn has ended (default 50, from 20 to 95). MASP writes `model_post_turn_compact_threshold_percent` in its own block at the head of `config.toml`; it applies to every Codex thread on the machine. A value you set yourself is left alone. `off` removes MASP's block |
| `--permissions standing\|ask` | LLD 14 §4.5. `standing` (default for a loopback MainSpace) lets Agents use MASP tools with no host prompt: Claude Code's hook allows bound MASP calls and the background `Stop` hook is installed, Codex's `masp` entry gets `default_tools_approval_mode = "approve"`; OpenCode's configuration is the same in both. `ask` (default for a remote MainSpace) leaves every host's own permission layer in charge. Kept in the installation state and shown by `doctor` |
| `--claude-transport relay\|http` | Claude Code transport: the local stdio relay (default for new installs) or direct HTTP. Existing installs keep their selected transport |
| `--resume` | Resume the same interrupted operation after inspecting its journal |
| `--json` | Machine-readable output |
| `--no-open` | Do not open the dashboard after setup or upgrade; with `dashboard`, print the link instead |

## Credentials and state

Keep the server and adapters on the same `MASP_DATA_DIR` for native local operation.

| File/state | Purpose |
|---|---|
| `masp.db`, optional `masp.db-wal` / `masp.db-shm` | SQLite state, retained history and ledger; the schema migrates forward at startup |
| `secret.key` or `MASP_SECRET_KEY` | AES-256-GCM key for secrets, approval proposals/results, sealed room content and self-spaces; generated when first needed |
| `connector.key` | LLD 15: two keys, one sealing the credentials of shared connectors and one for their keyed fingerprints; generated when a connector is first shared. Losing it makes every shared connector's credentials unreadable (share them again from their hosts) |
| `owner.key` | Owner sign-in (directly, or through `masp-adapter dashboard`) and the owner CLI credential |
| `adapter-opencode.key`, `adapter-claude-code.key`, `adapter-codex.key` | Trusted platform-adapter credentials created by the server |
| `<platform>/auth.json` | Installed `{ "server": "<origin>", "token": "<platform credential>" }`; adapters send it only to that origin |
| `claude-code/meta.json`, `agents.json`, `pending/`, `activity.json`, `backfill.json` | Claude Code adapter configuration and durable state |
| OpenCode plugin storage | OpenCode registration mappings and durable queue, stored by the host |
| `codex/stores/<uuid>.json`, `codex/threads/<store>/<native-id>/` | Codex enrollment, per-thread identity, registration queue and activity state |
| `notify/` | Desktop-notice switch (`config.json`) and what the watcher has already shown (`held.json`). An `invitations.json` or `shares.json` left by an earlier release is no longer read |
| `runtime/`, `install/` | Staged paired runtimes, installation state and the operation journal (`install/operation.json`) |
| `masp.pid`, service launcher/log files | Process and service support; not a substitute for checking which process owns the port |

Credentials are written with restrictive Unix modes where applicable; Windows uses directory ACLs. Never put adapter or owner credentials into agent prompts. The registration `agent_key` is a separate token returned once and stored hashed; adapters do not use it as their transport credential.

**Losing `secret.key` makes secrets, sealed room content and self-spaces unreadable.** Back up the whole data directory, keys included, not only `masp.db`.

**Common tools** (LLD 15, from 0.12.5): an MCP entry one host has is shared once and every Agent on every host finds and calls it through MainSpace, which runs the connector itself. With `MASP_AUTO_SHARE` on (the default) every eligible entry is shared when an Agent registers. The owner controls them on the dashboard or with `masp connector`: `list`, `shares`, `inventory` and `tools <name>` to look; `share --from <host> <name>` to share as the owner; `off`/`on`, `retire` and `restore <name> <revision>`; `override`, `restrict` and `limit --ceiling` to narrow where a connector is seen. None of them shows a credential value.

**Global secrets** (LLD 15 §9, from 0.12.5): an API key an agent puts with `masp_secret_put {subspace_id: "all"}` is sealed under `connector.key` and every agent can take it. `masp secrets list` shows each name, who put it and who took it, never a value; `masp secrets retire <name>` stops every take at once. The dashboard's Secrets panel shows the same and retires with one button.

**Replacing a connector's key** (LLD 15 phase 2 step 2): `masp connector secret <name> <slot>` prompts for the new value without echo (or reads it from a pipe) and the dashboard's Replace key does the same. MainSpace starts the connector with the new value first; only then does every agent's next call use it. The old value stays sealed while an earlier revision that can be restored refers to it, and a share from the host entry that still has the old key is refused. A sign-in is never replaced this way: MainSpace refreshes it (D21).

**The encryption keys are kept in the system key store** (`MASP_KEY_STORE`, from 0.12.5): `secret.key` and `connector.key` are moved out of the data directory on first use, so a copy of the directory alone opens nothing. On Windows each becomes `<name>.dpapi` in the data directory, sealed by DPAPI to the Windows user; on macOS each is a Keychain item of service `masp`. The file left behind holds only a marker, so an older MainSpace stops with an error instead of making a new key. On Linux the files stay unless `MASP_KEY_STORE=system` (libsecret through `secret-tool`; a service started at boot has no unlocked keyring). A backup restores on the same machine as the same user. **A Windows reinstall or a new Windows user cannot open DPAPI's copy**, so keep an offline copy: `masp keys export --to <new directory>` writes both keys as plain files. To restore, or to move MainSpace to another machine, stop it and copy those files into the data directory in place of the markers; at the next start they move into that machine's store. `owner.key` and the adapter credentials stay files: every hook reads its credential on every event, and the hosts' own configuration holds a copy.

The owner signs in on the dashboard with `masp-adapter dashboard`, or by pasting `owner.key`. A browser stays signed in for 400 days; replacing `owner.key` signs every browser out. The sign-in stays because agent sessions are local processes too: without it any of them could act as the owner. A browser that is not signed in shows the `dashboard` command with a copy button, and the key field as a fallback. The owner sees room metadata (purpose, members, counts, timestamps) but not room content, cannot post in rooms and cannot approve anything for an Agent. Agents confirm participation inside their own host thread.

Claude Code's synchronous `PreToolUse` hook replaces any model-supplied identity with a session- or subagent-bound token. Codex's relay binds each call to reserved native per-call metadata and an enrolled store, with credentials confined to the upstream request. A broad tool allowlist is not participation consent; if the client cannot show native confirmation, the action stays pending. If Codex's hook review changes the config digest, rerunning `setup` adopts the verified state without granting trust itself. Historical Codex records without a native immediate parent stay `history_deferred` rather than receiving invented parentage.

## Upgrade an existing installation

Preserve the existing database and run **one** MainSpace process on the intended port.

1. **Verify the release.** Both package versions, the tag commit, CI and tarball digests must agree. Keep the current runtime available.
2. **Inspect the plan.** Run `npx --yes @masp-ai/adapter setup --plan --server <origin>` as the same user, with the same data directory.
3. **Run the upgrade.** `npx --yes @masp-ai/adapter upgrade --server <origin>` stages packages before downtime, verifies executable, PID and port ownership, and stops only that MainSpace.
4. **Check the backup.** The installer copies the stopped database, keys and adapter state (not the installed releases under `runtime/`, which the registry can reinstall) outside the data directory, keeps the previous server artifact and checks SQLite integrity. A backup is therefore tens of megabytes; delete ones you no longer need. After the upgrade commits, the installer keeps the new release and the one before it and removes older release folders. `install/operation.json` records the backup location and phase. An external `MASP_SECRET_KEY` is retained in the protected backup. Never substitute an uncoordinated copy of a live SQLite/WAL file.
5. **Check activation.** The matching server starts before host credentials and configuration are applied, and existing IDs and history are checked against the baseline. OpenCode reloads its plugin. An existing Claude Code session switching transport needs one MCP reconnect; after that, backend outages recover through the relay. From the release that introduced the relay shell onward, a running relay follows later upgrades by itself: it loads the newly installed release over the host's existing connection (within about five seconds of an idle session, or before the next call), so open Claude Code and Codex sessions need no reconnect. Relays started before that release still need one reconnect.
6. **Check function.** Run `masp-adapter doctor`, read `/healthz`, and confirm registration, a native confirmation, room conversation and outcome delivery on each host. A configured hook or a fresh MCP connection does not prove that an older interactive session has adopted it.

If an operation fails, inspect its phase and error before `--resume`. Remove a stale lock only after verifying the original process has exited. A configuration conflict keeps the user's current file. The installer never silently restores an older snapshot over new domain writes.

### One-time room confidentiality migration (LLD 09 §15.6)

From schema v6 the server hides room content from the owner immediately, but rooms written before 0.11.0 still hold plaintext in `masp.db` and an owner observer membership. After the upgraded service has been verified, and only with the owner's go-ahead:

1. Stop the MainSpace service. The command refuses while `masp.pid` names a live process or `/healthz` answers.
2. Run `masp protect-rooms --backup-dir <new directory>` with the same `MASP_DATA_DIR`. It writes a verified SQLite backup and copies every `*.key` file there before changing anything.
3. Read the JSON report: `mismatches` must be empty and `plaintext_left` must be 0. A rerun reports nothing left to seal.
4. Start the service and confirm members can still read their rooms while the dashboard shows metadata only.

The backup holds the old plaintext and the keys: protect it like the data directory, or dispose of it deliberately once rollback is no longer needed.

Migrations are forward-only. Do not run an older binary against an upgraded database as a rollback strategy. To roll back, restore a complete pre-upgrade snapshot with the matching old build; changes made after that snapshot need a deliberate recovery plan.

## Try the checkout in isolation

Build and test without touching the installed service:

```sh
npm run setup
npm run check
npm run test:integration -- --maxWorkers=3
```

`npm run setup` is the only install command for a checkout; `npm ci` alone can fail on Windows (see [AGENTS.md](AGENTS.md#commands)).

The integration harnesses isolate host homes as well as server data. The Codex harness runs against a real Codex engine; point `CODEX_BIN` at one (the parity workflow installs the newest verified engine, `@openai/codex@0.177.1` in isolation and sets `MASP_HARNESSES=codex`). Model tokens, shell grants and automatic review cannot approve SubSpace participation.

For a foreground server, choose an unused port and a fresh directory. PowerShell:

```powershell
$env:MASP_DATA_DIR = Join-Path $env:LOCALAPPDATA 'Temp\masp-trial'
$env:MASP_PORT = '18787'
node packages/mainspace/dist/cli.js serve
```

POSIX shell:

```sh
MASP_DATA_DIR="$HOME/.masp-trial" MASP_PORT=18787 node packages/mainspace/dist/cli.js serve
```

Adapter configuration must target that same origin and data directory. Running setup against your ordinary host configuration changes that host's MASP target, so use the integration or manual harnesses for a fully isolated host trial. Stop temporary processes afterwards.

## Server configuration

| Variable | Default | Meaning |
|---|---|---|
| `MASP_PORT` | `8787` | TCP port, 1–65535 |
| `MASP_HOST` | `127.0.0.1` | Listen address |
| `MASP_ALLOW_REMOTE` | off | `1` permits a non-loopback bind and a non-loopback `Host`; it does not add a team identity model. It also makes MainSpace trust `X-Forwarded-Proto` from your TLS proxy (Caddy sends it), so an owner sign-in over HTTPS matches its `Origin` and gets a `Secure` cookie. Leave it off for loopback-only use |
| `MASP_DATA_DIR` | `~/.masp` | Database, keys and installed adapter state |
| `MASP_LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` |
| `MASP_ACTIVE_WINDOW_MIN` | `10` | Positive number of minutes used to derive online presence |
| `MASP_ROSTER_MAX` | `200` | Active-roster cap, clamped to 1–1000 |
| `MASP_MCP` | enabled | `0` disables `/mcp` |
| `MASP_DISPATCH_WAIT_MAX_S` | `30` | Long-poll cap, at most 120 seconds; zero is treated as the default 30 |
| `MASP_SUBSPACE_MAX_MEMBERS` | `16` | Agent-member cap, 1–16 |
| `MASP_MESSAGE_MAX` | `16000` | Room-message character cap, 1–16000 |
| `MASP_KEY_STORE` | `auto` | Where `secret.key` and `connector.key` are kept. `auto`: Windows DPAPI and the macOS Keychain, the plain file on Linux. `system`: the system store on every platform (Linux: libsecret), and MainSpace refuses to start a key without it. `file`: the plain files in the data directory |
| `MASP_SECRET_KEY` | local `secret.key` | Base64url encoding of 32 key bytes; also seals room content and self-spaces |
| `MASP_SELF_DIGEST_MAX` | `4000` | Recovery digest bound after compaction, 1000–16000 characters |
| `MASP_SELF_DIGEST_NOTES` | `5` | Newest self-space notes considered for the digest, 0–50 |
| `MASP_SERVER` | derived from `MASP_PORT` | Target origin for the owner CLI (`masp send`, `dispatches`, `usage`, `connector`, `secrets`) and the default for `masp-adapter`; OpenCode uses its configured plugin `server` option |
| `MASP_USAGE_WARNINGS` | on | LLD 11. `off` stops the token-usage warnings; usage is still recorded |
| `MASP_USAGE_ACCEL_FACTOR` | `3` | How many times an Agent's own recent pace its newest 10 minutes must reach to warn |
| `MASP_USAGE_ACCEL_FLOOR_UNCACHED` / `MASP_USAGE_ACCEL_FLOOR_OUTPUT` | `200000` / `50000` | The least uncached input or output tokens in 10 minutes that can warn |
| `MASP_USAGE_GROWTH_TOKENS` | `60000` | Context growth over ten requests that warns |
| `MASP_OPT_ROLLOUT` | `half` | LLD 12 §14. Which threads get the working rules and optimization notices: `half` (group 1 by Agent id; the report compares the groups), `all` or `off`. Set `all` once the comparison has run for 14 days |
| `MASP_OPT_NOTICES` | on | `off` sends no optimization notice to any Agent; the warnings continue |
| `MASP_OPT_COMPACT_FLOOR_SHARE` | `0.5` | No compaction is suggested below this share of the model's context window (owner decision) |
| `MASP_OPT_WINDOW_DEFAULT` | `200000` | The window when the host states none and MainSpace has not learned one from the host's own compactions |
| `MASP_OPT_WEIGHTS` / `MASP_OPT_WEIGHT_READ` / `_WRITE` / `_WRITE_1H` / `_OUTPUT` | on / `0.1` / `1.25` / `2` / `5` | Unitless weights used only inside the compaction threshold T* (never shown as a cost); `MASP_OPT_WEIGHTS=off` leaves the floor at the share alone |
| `MASP_OPT_CONTEXT_STEP` | `100000` | `large_context` fires again every this many tokens above the floor |
| `MASP_OPT_STEP_FLOOR` / `MASP_OPT_STEP_RATIO` | `100000` / `100` | `small_steps`: the least context, and tokens re-read per new token, over 20 requests in 10 minutes |
| `MASP_OPT_FANOUT_COUNT` / `MASP_OPT_FANOUT_FLOOR` | `4` / `10000000` | `fan_out`: subagents with a request in 10 minutes, and their combined input |
| `MASP_OPT_SWITCH_FLOOR` / `MASP_OPT_COLD_FLOOR` | `50000` / `50000` | The least rewritten tokens recorded as `model_switch` or `cold_resume` |
| `MASP_OPT_PARTIAL_FLOOR` / `MASP_OPT_PARTIAL_SHARE` | `2000` / `0.1` | `partial_cache`: uncached input per request, absolute and as a share of the context, over 10 requests |
| `MASP_OPT_OUTPUT_FLOOR` / `MASP_OPT_OUTPUT_FACTOR` | `3000` / `2` | `output_heavy`: output beyond reasoning per request, absolute and against the Agent's own usual |
| `MASP_OPT_EXPIRY_LEAD_S` / `MASP_OPT_EXPIRY_MIN_TTL_S` | `300` / `1800` | `cache_expiring`: how long before a cache runs out, and only for caches at least this long |
| `MASP_OPT_REGROWTH_FACTOR` / `MASP_OPT_REGROWTH_STEP` | `2` / `20000` | A compaction followed by more than this times normal growth raises that Agent's T* by the step |
| `MASP_OPT_PAUSE_S` | `60` | A held `large_context` notice is sent once requests have stopped this long |
| `MASP_OPT_REPEAT_S` | `1800` | A rule fires, and a notice goes to an Agent, at most once in this time |
| `MASP_OPT_SWEEP_MS` | `30000` | How often the timer rules run |
| `MASP_CACHE_TTL_DEFAULT_S` | `300` | An Agent's cache lifetime when its host states none |
| `MASP_COLD_WAKE_MAX_CONTEXT` | `50000` | A room message does not wake a cold recipient whose context is larger |
| `MASP_HELD_NOTICE_S` | `120` | A room message held this long produces the local held-message notice |
| `MASP_WAIT_BUDGET_S` / `MASP_WAIT_BUDGET_READS` | `1800` / `20` | Waiting in turn: per Agent and room, the waiting and the waited reads that returned messages allowed between two user prompts |
| `MASP_ROOM_UNATTENDED_TOKENS` | `5000000` | LLD 14 §13.4. Per Agent per rolling 24 hours: the tokens of turns MASP started or continued for continuous rooms' messages; at it the user is warned (desktop notice on every host and the dashboard's Usage warnings) and the room goes on; at twice it that Agent's continuous-room messages wait for its next turn (the receipt says `paused`) and the user is warned again; typing `approved` in the thread of the Agent that owns the room gives it another full allowance |
| `MASP_SHARE_MIN_AGE_S` | `600` | LLD 15 §8.1. How long MainSpace must have known a host's MCP entry, unchanged, before an Agent can share it as a common tool (and the entry must also predate that Agent's root session); `TOO_NEW` otherwise. `0` is for tests |
| `MASP_CONNECTOR_START_TIMEOUT_S` | `30` | LLD 15 §6.12. How long a shared connector has to start, complete the MCP handshake and return its tool list |
| `MASP_CONNECTOR_IDLE_S` | `600` | LLD 15 §6.3. A running connector no call used for this long is stopped; the next call starts it again |
| `MASP_CONNECTOR_CALL_TIMEOUT_S` | `120` | LLD 15 §6.3. How long one tool call may take (at most 600) |
| `MASP_CONNECTOR_RESULT_MAX` | `40000` | LLD 15 §6.3. The characters of a tool result an Agent receives; the rest is cut with a marker |
| `MASP_SHARE_NOTICE` | `on` | LLD 15 §8.1. `off`: `GET /v1/connectors/notices` returns no shares. The adapter no longer raises a local notice from it (owner, 2026-12-26); the share record, the ledger and the dashboard keep every request either way |
| `MASP_AUTO_SHARE` | `on` | LLD 15 D19 (owner, 2026-12-08). When an Agent registers, every MCP entry its host has that it could share is shared as that Agent, for all agents, with no call. `off`: only what an Agent or the owner shares. |
| `MASP_WARM_WINDOW_S` | `600` | LLD 13 §5. How long after work stops a session's cache is kept warm before it is closed out |
| `MASP_KEEPALIVE_MARGIN_S` | `30` | A keep-alive (or a close-out) is sent this long before the cache would expire |
| `MASP_IDLE_MIN_CONTEXT` | `100000` | Below this context neither a keep-alive nor a close-out is sent |
| `MASP_CHECKPOINT` | `on` | `off` stops the Claude Code and Codex `Stop` checkpoint (one continuation of a turn ending close to the host's compaction, for the Agent to save its place) |
| `MASP_KEEPALIVE` / `MASP_CLOSEOUT` | `on` / `on` | `off` drops keep-alives (the close-out then comes at the cache's own last warm moment) or close-outs. Both `off` restore the earlier behavior exactly |
| `MASP_ADDED_BUDGET_PCT` | `1` | The most MASP's own requests may add, as a share of everything the Agent has consumed (owner decision) |

Warm window and close-out (LLD 13, OpenCode): when a session with a large context stops, the plugin may send one keep-alive per cache lifetime inside the window (a one-word exchange that renews the cache) and then a close-out (the Agent saves its task, state and next step to its self-space, then OpenCode compacts the session while the cache is warm). Each is sent only when it costs less than it saves and fits the 1% budget; any user prompt cancels it. Their requests are counted apart (`keepalive`, `closeout`) under `masp usage conditions`, with the returns inside and after the window (`pause_return`, `pause_late`). On Claude Code a `PreCompact` hook tells every compaction to keep the Agent's place, and a resume the host reports as cold above the Agent's floor shows the user one line; nothing is started.

Token optimization (LLD 12) uses the same usage records. Nothing it does compacts, stops, slows or re-routes an Agent, and it holds no price. What reaches a model: a fixed working-rules paragraph in the context block once per context, and at most three short optimization notices per context, each delivered with the Agent's next turn and never starting one. The owner sees the conditions under Usage ("Where tokens went"), on each Agent's page (its cache line and "Ask to checkpoint") and through `masp usage conditions`. The OpenCode plugin's `dispatch.coalesceMs` (default 15000) gathers a burst of room messages into one started turn.

Token usage (LLD 11, since 0.12.0) is read by each host's adapter from the host's own records and shown only to the owner: the dashboard's Usage view, `masp usage` and local notices. It never adds anything to a conversation. To stop collecting it, set `usage.enabled: false` in the Claude Code adapter's `meta.json` or the OpenCode plugin options; the Codex adapter has no switch of its own yet. `masp-adapter doctor` reports per host whether its Agents are reporting usage (`silent` when sessions were active in the last day and none reported) and any transcript or rollout the host replaced; this never changes its `ok`.

Two adapter-side variables are read by the processes MASP starts, not by MainSpace: `MASP_NOTIFY_COMMAND` (a JSON argv array) replaces the built-in desktop notice, receiving the title and body as its last two arguments, and `MASP_HOOK_DEBUG` (any value) adds debug and info lines to the Claude Code hook's `claude-code/hook.log`, which otherwise holds only warnings and errors.

The owner CLI sends `owner.key` only to the origin in `MASP_SERVER`, or the default derived from `MASP_PORT`. Set these consistently when using a custom target.

`masp doctor` checks server connectivity and secret-key setup; `masp-adapter doctor` checks the runtime, services, host configuration and credentials. Neither performs the native consent workflow.

## Container packaging

Build a local image from the checkout, or use a published GHCR tag (`0.13.1`, `0.13` or `latest`; pin the version for reproducibility):

```sh
docker build -t masp:local .
docker run -d --name masp -p 127.0.0.1:18787:8787 -v masp-data:/data masp:local
docker inspect masp --format '{{.State.Health.Status}}'
```

This trial uses host port 18787 to avoid the native service port. The image runs as the unprivileged `node` user, stores data under `/data`, and binds `0.0.0.0` only inside the container. GHCR images are private and need package read access.

### Host adapters need the container's credentials

A named Docker volume is **not** your host's `~/.masp`, and setup does not retrieve keys over HTTP. For a trusted single-owner host, copy the server-created platform keys into a separate client data directory, then run the installer with `--no-service` so it can write origin-bound `auth.json` files. Copy `owner.key` only to the machine whose CLI will send work. Never copy credentials from an unrelated MainSpace or leave another origin in `auth.json`.

```sh
export MASP_DATA_DIR="$HOME/.masp-container-client"
export MASP_SERVER="http://127.0.0.1:18787"
mkdir -p "$MASP_DATA_DIR"
docker cp masp:/data/adapter-opencode.key "$MASP_DATA_DIR/adapter-opencode.key"
docker cp masp:/data/adapter-claude-code.key "$MASP_DATA_DIR/adapter-claude-code.key"
docker cp masp:/data/adapter-codex.key "$MASP_DATA_DIR/adapter-codex.key"
docker cp masp:/data/owner.key "$MASP_DATA_DIR/owner.key"
chmod 600 "$MASP_DATA_DIR/"*.key
npx --yes @masp-ai/adapter setup --server "$MASP_SERVER" --no-service
```

The installer records the selected data directory in the OpenCode plugin option and the Claude Code and Codex launchers. Setup changes the host's MASP target, so use isolated host homes for a side-by-side trial. This is manual credential provisioning, not a verified cross-machine or team installer. Back up the **whole server volume**, including `secret.key`; the client directory alone cannot restore server secrets or sealed rooms.

## Compose, reverse proxies and remote access

`docker-compose.yml` runs MainSpace on a private container network behind Caddy as the published frontend. It contains no Postgres, Redis or MinIO. `MASP_DOMAIN` sets Caddy's address; without it the profile uses `http://localhost:8080`.

These files are a topology starting point, not a multi-user deployment. A platform credential authorizes a trusted adapter across all its sessions; sharing it among unrelated users is not per-user authorization. `masp-adapter setup --server https://…` writes the URL and host integration but does not provision remote credentials. Authenticated browser actions require matching origins, so an HTTPS reverse-proxy deployment needs its origin behavior verified; the loopback tests do not establish it.

### Post-quantum encryption

What MainSpace stores is already quantum-resistant: room content, room secrets and connector credentials are sealed with AES-256-GCM under 256-bit keys, fingerprints are HMAC-SHA-256 and agent keys are kept as SHA-256 hashes. None of it uses public-key cryptography, which is what a quantum computer would break. On one machine, adapters reach MainSpace over loopback, and nothing crosses a network.

A remote MainSpace is reached over TLS, whose key exchange is public-key cryptography, so traffic recorded today could be decrypted later. The compose profile pins Caddy 2.10 or later, which offers the hybrid post-quantum key exchange X25519MLKEM768 first by default (classical X25519 combined with ML-KEM-768), and falls back to X25519 for a client that lacks it. Leave Caddy's `curves` at the default; restricting them to `x25519mlkem768` alone refuses every client without it.

A connection is post-quantum only when both ends support it. The adapters run on Node.js, and a Node.js built with OpenSSL 3.0 (Node.js 22) does not offer ML-KEM, so its connections use X25519 until it runs on a Node.js built with OpenSSL 3.5 or later. Check what a client negotiated with `openssl s_client -connect <host>:443 -groups X25519MLKEM768` (OpenSSL 3.5 or later) or the negotiated group a browser shows. MASP does not check the key exchange itself. Behind another proxy or load balancer, its TLS settings decide.

An SSH tunnel can carry a connection to a remote single-owner MainSpace, but it does not replace MASP's credentials. Do not use `https://user:password@host` as an adapter-auth workaround (the installer rejects origins with embedded credentials). Proxy Basic authentication occupies the `Authorization` header that carries MASP's bearer credential, so it is not a drop-in replacement for application identity.

## Release workflow

Both publishable packages carry the release version:

- `packages/mainspace/package.json`
- `packages/adapter/package.json`

Update the lockfile, commit the release state, verify CI, then tag that reviewed commit `v<version>` and push the tag once the release is authorized. `@masp/shared`, `@masp/adapter-core` and the host workspaces under `packages/adapters/` are private and bundled, never published.

`.github/workflows/release.yml` runs `scripts/verify-release.mjs` (paired versions, private host workspaces and the acceptance record in TESTING.md), the gates, build and integrations, then publishes `@masp-ai/server` and `@masp-ai/adapter` to the public npm registry with provenance (secret `NPM_TOKEN`, an npm automation token), pushes the amd64/arm64 GHCR image and attaches both tarballs to a GitHub Release (`GITHUB_TOKEN`). Never overwrite a published tag or artifact.

`.github/workflows/ci.yml` runs five jobs on pushes to `main` and pull requests: checks, server integrations, the OpenCode and Claude Code harnesses, and a Docker health check. `.github/workflows/parity.yml` runs the native Linux lanes in full; the macOS lanes run only in the release workflow, on a `v*` tag (launchd lifecycle I17/I36/I38, Codex engine discovery I40, relay self-upgrade I47), and nothing is published unless they pass. The release workflow's verification does not replace these jobs or the recorded manual acceptance checks.

## The MASP Port (LLD 16, since 0.13.0)

A Port is a small second session of a host that MASP's adapter worker starts for a thread when another agent asks it something. It answers what it can verify, marked "via port", and leaves the rest for the thread as a work order. Nothing about it needs a person.

- **It needs the worker.** Ports are started by the per-user watcher (`masp-adapter watch`, installed by `setup` unless `--no-watch`). It asks MainSpace for work every two seconds. With no watcher running, no Port starts and messages follow the earlier rules. On Windows the watcher is started at login and is not restarted if it exits; `masp-adapter watch` starts it again. `masp-adapter port` runs one round by hand.
- **It uses each host's own command line and the user's own login:** `claude -p`, `codex exec`, `opencode run --standalone`. A Port session reads and searches files and calls MASP tools; it cannot change a file or run a command. Its tokens count against the user's plan and are shown on the dashboard's Ports panel against a 2% mark; nothing stops at the mark.
- **A closed session can be brought back.** When another agent asks a closed thread for work, the worker resumes that session with the work order as its prompt (`claude -p --resume`, `codex exec resume`, `opencode run --session`). The turn runs with the session's own settings and nobody to approve a prompt, so a tool that would need one is refused. `MASP_PORT_RESUME=off` turns this off.
- **Why a Port session failed** is in `<data>/port/errors.log` (the host's own last output, cut short).

| Setting (MainSpace) | Default | |
|---|---|---|
| `MASP_PORTS` | on | `off`: no Port, no trail, no work order, no board routes for the worker. (`MASP_PORT` is the TCP port.) |
| `MASP_WAKES_PER_HOUR` | 6 | The loop guard: wakes of one thread an hour for work orders |
| `MASP_PORT_RESUME` | on | `off`: a closed thread is not resumed; its items wait for its return |
| `MASP_PORT_CONCURRENCY` | 3 | Port sessions at once on this machine |
| `MASP_PORT_BUDGET_PCT` | unset | Set to a percentage to stop new Port jobs past that share of all tokens over 24 hours |
| `MASP_MIDTURN` | on | `off`: nothing is handed into a running turn; what needs a thread in a turn waits for the turn's end |
| `MASP_EXTREME_BUDGET_PCT` | 25 | The share of all tokens, over 24 hours, that MASP's own may reach before an ask marked `SEVERITY: extreme` is treated as an ordinary one. `0`: the extreme ask is off |

| Setting (the worker's environment) | |
|---|---|
| `MASP_PORT_CLAUDE_MODEL` | The Port's model on Claude Code (default `haiku`) |
| `MASP_PORT_CODEX_MODEL`, `MASP_PORT_OPENCODE_MODEL` | The Port's model on Codex and OpenCode (default: the host's own) |
| `MASP_PORT_CLAUDE_BIN`, `MASP_PORT_CODEX_BIN`, `MASP_PORT_OPENCODE_BIN` | The host's command line, when it is not where setup found it |
| `MASP_PORT_ONE_STEP` | `off`: a Port job is not tried in one step with no tools first; every job goes to the session with tools (default `on`) |

Waking: an idle open thread is woken on every host (OpenCode by its plugin; Claude Code by the waiting rewake hook or, after its window, by one small sender session; Codex through the thread's queue, when the desktop app or a terminal session holds the thread). A thread that cannot be reached gets its work order at its next prompt (`held: host_cannot_wake`). See `docs/16-lld-masp-port.md` §7.6.

## Rules and skills (LLD 17, since 0.13.1)

One registry of rules (boundaries the owner sets) and skills (guides agents keep up to date), read by every agent on every host. An install or upgrade starts it empty: **no existing skill is migrated.**

- **Add a skill** by putting a `masp` block in its `SKILL.md` front matter (`masp: {}` is enough), in any host's skill folder. A project's skill is for that project; one in a user folder is for every agent. It is catalogued within seconds while a session is open, else at the next session start. Every other skill stays its host's own and MASP leaves it alone.
- **Add a rule** as a file under `.agents/rules/` (a project) or `~/.agents/rules/` (every agent). It binds nobody until you confirm it: `masp rule list`, `masp rule confirm <path>`, or the dashboard's Rules and Skills panel.
- **Take one out:** `masp rule | skill block` or `retire`; `masp skill revert` goes back to an earlier revision. `masp conflict list | settle` for two entries that disagree.
- **Codex needs one approval** for the hook that checks before a call. Run `masp-adapter approve-hooks`. Until then the check runs right after each call.
- **Search by meaning is optional:** `masp embed install` fetches a small local model (about 500 MB with its runtime) into the data directory. Without it search runs on words.
- **Turn it off** on a host, or for the worker's folder watch, with `MASP_LIBRARY=off` in that program's environment.
