# Deploying MASP

Validated against the current checkout on **2026-10-31**. See [README](README.md#implementation-and-release-status) and [TESTING.md](TESTING.md) for the exact implementation and verification status.

**0.8.0 is published and locally deployed**, with schema v5, local caller authentication, thread-native consent and outcome notifications. The upgrade replaced the 0.7.0/schema-v4 service on port 8787 after a stopped-state backup. The old records and unrelated host settings were retained. See TESTING.md for CI/release links, artifact digest, backup location and live verification.

The authorized host upgrade now runs OpenCode 2.2.5: live native participation plus ordinary message, field and read operations passed. The former 2.0.28 host left participation at `approval_required`. Live cross-host conversation and deferred-notification checks remain pending; earlier isolated M5 evidence is recorded separately.

## Supported operating model

One MainSpace process, one SQLite database, one local owner, OpenCode and/or Claude Code. The server defaults to `127.0.0.1:8787` and `$MASP_DATA_DIR` defaults to `~/.masp`.

The native local path is the validated consent rollout. Docker packaging and a Compose/Caddy profile exist, but they do not add multi-user identity, automatic remote credential provisioning, OAuth, federation or idle-Claude wake-up. Those remain roadmap work.

## Install a published package

Distribution is private. The GitHub Release path needs repository access and an authenticated `gh` CLI:

```sh
gh release list -R kfhfardin/masp
gh release download <released-tag> -R kfhfardin/masp -p 'kfhfardin-masp-*.tgz'
npm install --global ./<downloaded-server-tarball>.tgz
masp setup
masp doctor
```

Replace the placeholders with an actual tag and downloaded server filename. The server package bundles both adapters; installing the adapter packages separately is unnecessary for this path. A published tarball contains only the features of that tagged commit.

Alternatively, configure GitHub Packages for `@kfhfardin` using your package-registry credentials and install a selected published `@kfhfardin/masp` version. Keep registry tokens out of repository files. OpenCode can load the adapter copy installed by setup without separate package-registry credentials.

### What setup does

1. Detect supported platforms, or use `--platform opencode|claude-code`.
2. For a local URL, use an already healthy MainSpace or install/start its login service.
3. Copy bundled adapters to `$MASP_DATA_DIR/<platform>/`.
4. If the local server's platform key exists, write the adapter's origin-bound `auth.json`.
5. Preserve unrelated settings while adding the OpenCode plugin, Claude MCP entry and seven Claude hooks.
6. Optionally restart OpenCode, backfill Claude transcripts and open the dashboard.

| Flag | Effect |
|---|---|
| `--platform opencode` / `--platform claude-code` | Configure one platform |
| `--server URL` | Configure the target origin; a remote URL does not start a local service |
| `--port N` | Local service port, default 8787 |
| `--no-service` | Configure adapters without starting/installing MainSpace |
| `--no-restart` | Skip OpenCode restart |
| `--no-open` | Skip opening the dashboard |
| `--wait` | Wait for Claude transcript backfill |

**Start the authenticated server before installing its adapter credentials.** If you used `--no-service` before the first server start, run setup again after `masp serve` has created its keys. A healthy older server is not upgraded by rerunning setup alone.

## Credentials and state

Keep the server and adapters on the same `MASP_DATA_DIR` for native local operation.

| File/state | Purpose |
|---|---|
| `masp.db`, optional `masp.db-wal` / `masp.db-shm` | SQLite state, retained history and ledger; schema migrates forward at startup |
| `secret.key` or `MASP_SECRET_KEY` | AES-256-GCM key for room secrets and encrypted approval proposals/results; generated lazily when first needed |
| `owner.key` | Local observer/owner login and signing secret for short-lived local credentials |
| `adapter-opencode.key`, `adapter-claude-code.key` | Trusted platform-adapter credentials created by the server |
| `<platform>/auth.json` | Installed `{ "server": "<origin>", "token": "<platform credential>" }`; adapters send it only to that configured origin |
| `claude-code/meta.json`, `agents.json`, `pending/`, `activity.json`, `backfill.json` | Claude adapter configuration and durable state |
| OpenCode plugin storage | OpenCode registration mappings and durable queue, stored by the host |
| `masp.pid`, service launcher/log files | Process/service support; not substitutes for checking which process owns the port |

Credentials are written with restrictive Unix modes where applicable; Windows uses directory ACLs. Never put adapter or owner credentials into agent prompts. The registration `agent_key` is a distinct one-time-returned token stored hashed by MainSpace; adapters do not use it as the current transport credential.

The owner signs in through the dashboard's **Owner sign-in** form using `owner.key`. That enables private observer reads and owner actions; it cannot approve an Agent. Agents confirm participation inside their own host. Existing v4 memberships remain recorded after upgrade, but content delivery/reads require consent review for the current membership generation.

Claude's synchronous `PreToolUse` hook replaces model-supplied identity with a session/subagent-bound token. A broad MCP allowlist is not participation consent. If the client cannot display native confirmation, the action remains pending.

## Upgrade an existing installation

This is a rollout procedure, not permission to deploy. Preserve the existing database and use **one** MainSpace process on the intended port.

1. **Prepare the artifact.** Use the selected published version and verify its release/digest. For a new release, keep all three publishable manifests and lockfile aligned, commit/review, run CI and publish the selected tag. The current published release is `0.8.0`.
2. **Stop the existing process/service.** `masp service uninstall` stops/removes the login service and leaves application data. For a manually started server, stop that specific process. Check that the intended port is free.
3. **Back up the complete state while stopped.** Copy the data directory to a separate backup location outside it, including database sidecars if present, `secret.key`, owner/adapter keys and adapter state. Preserve an externally supplied `MASP_SECRET_KEY` separately. A live, uncoordinated copy of SQLite/WAL files is not a reliable backup; use SQLite's backup API if a live backup is necessary.
4. **Install the selected server tarball.** Use the same owner account and `MASP_DATA_DIR`. Retain the previous artifact and backup for recovery.
5. **Run `masp setup` from the new installation.** It starts the new server, migrates v4 → v5 and installs matching adapter credentials/bundles. Use `--no-restart` if an OpenCode restart must be scheduled; current V2 hosts reload changed plugin bundles, but verify that the intended adapter is active. Start a new Claude session or reload its configuration as supported by that host.
6. **Verify the deployment.** Check `masp doctor`, `/healthz`, the running executable/version, registration on both hosts, native confirmation in each thread, free messages after joining, secret metadata/value separation and private outcome notifications. Health alone does not prove adapter authentication or human consent works.

Migrations are forward-only. Do not run an older binary against the upgraded database as a rollback strategy. Restore a complete pre-upgrade snapshot with the matching old build if rollback is needed; changes made after that snapshot need a deliberate recovery plan.

## Try the checkout in isolation

Build without touching the installed service:

```sh
npm ci
npm run check
npm run test:integration -- --maxWorkers=3
```

For a foreground server, choose an unused port and a fresh directory. PowerShell example:

```powershell
$env:MASP_DATA_DIR = Join-Path $env:LOCALAPPDATA 'Temp\opencode\masp-trial'
$env:MASP_PORT = '18787'
node packages/mainspace/dist/cli.js serve
```

POSIX shell example:

```sh
MASP_DATA_DIR="$HOME/.masp-trial" MASP_PORT=18787 node packages/mainspace/dist/cli.js serve
```

Adapter configuration must target that same server origin and data directory. The automated harnesses isolate host homes as well as server data. Running setup against your ordinary host configuration changes that host's MASP target, so use the integration/manual harness for a fully isolated host trial. Stop temporary processes after the check; retain evidence as needed.

## Server configuration

| Variable | Default | Meaning |
|---|---|---|
| `MASP_PORT` | `8787` | TCP port, 1–65535 |
| `MASP_HOST` | `127.0.0.1` | Listen address |
| `MASP_ALLOW_REMOTE` | off | `1` permits a non-loopback bind; it does not enable a team identity model |
| `MASP_DATA_DIR` | `~/.masp` | Database, local keys and installed adapter state |
| `MASP_LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` |
| `MASP_ACTIVE_WINDOW_MIN` | `10` | Positive number of minutes used to derive online presence |
| `MASP_ROSTER_MAX` | `200` | Active-roster cap, clamped to 1–1000 |
| `MASP_MCP` | enabled | `0` disables `/mcp` |
| `MASP_DISPATCH_WAIT_MAX_S` | `30` | Long-poll cap, at most 120 seconds; the current parser treats numeric zero as the default 30 |
| `MASP_SUBSPACE_MAX_MEMBERS` | `16` | Agent-member cap, 1–16, excluding the Principal observer |
| `MASP_MESSAGE_MAX` | `16000` | Room-message character cap, 1–16000 |
| `MASP_SECRET_KEY` | local `secret.key` | Base64url encoding of 32 key bytes |
| `MASP_SERVER` | local default for CLI/hook | Target origin for the Claude hook and owner CLI credential forwarding; OpenCode uses its configured plugin `server` option |

The CLI owner credential is sent only when the requested origin matches `MASP_SERVER`, or its default derived from `MASP_PORT`. Set these consistently when using a custom `--server` target.

`masp doctor` checks service/host configuration, connectivity and secret-key setup. It does not perform the full native consent workflow or prove every credential is installed correctly.

## Container packaging

Build a local image from the selected checkout, or use an explicitly selected published GHCR tag:

```sh
docker build -t masp:local .
docker run -d --name masp -p 127.0.0.1:18787:8787 -v masp-data:/data masp:local
docker inspect masp --format '{{.State.Health.Status}}'
```

This trial uses host port 18787 to avoid the normal native service port; choose another unused port if necessary. The image runs as the unprivileged `node` user, stores data under `/data`, and binds `0.0.0.0` only inside the container. GHCR artifacts are private and need package read access. Release tags are `<version>`, `<major.minor>` and `latest`; use the selected version for reproducibility.

### Host adapters need the container's credentials

A named Docker volume is **not** your host's `~/.masp`. Setup does not retrieve keys over HTTP. For a trusted single-owner host, copy the corresponding server-created platform keys into the host data directory before running `masp setup --no-service`; setup can then create its origin-bound `auth.json` files. Copy `owner.key` only to the owner's CLI machine if that CLI will send work. Do not copy credentials from an unrelated MainSpace or leave another origin in `auth.json`.

On a POSIX host, for example, after the container starts, use a separate client data directory rather than overwriting another installation's credentials:

```sh
export MASP_DATA_DIR="$HOME/.masp-container-client"
export MASP_SERVER="http://127.0.0.1:18787"
mkdir -p "$MASP_DATA_DIR"
docker cp masp:/data/adapter-opencode.key "$MASP_DATA_DIR/adapter-opencode.key"
docker cp masp:/data/adapter-claude-code.key "$MASP_DATA_DIR/adapter-claude-code.key"
docker cp masp:/data/owner.key "$MASP_DATA_DIR/owner.key"
chmod 600 "$MASP_DATA_DIR/"*.key
masp setup --server "$MASP_SERVER" --no-service --no-restart
```

Both host processes must inherit that same `MASP_DATA_DIR`, not just the setup command. Launch/restart them in the configured environment; setup changes their MASP target, so use isolated host homes for a side-by-side trial. This is manual credential provisioning, not a verified cross-machine/team installer. Back up the **whole server volume**, including its encryption key; backing up only the host adapter directory cannot restore server secrets. **Open location** runs a file manager on the server machine; a headless container cannot reveal a file in your laptop's desktop.

## Compose, reverse proxies and remote access

`docker-compose.yml` contains MainSpace on a private container network and Caddy as the published frontend. It does not contain Postgres, Redis or MinIO. `MASP_DOMAIN` selects Caddy's address; without it the profile uses `http://localhost:8080`.

The files are a packaging/topology starting point, not a completed multi-user deployment. Local credentials authorize a trusted platform adapter across its sessions; sharing them among unrelated users is not per-user authorization. `masp setup --server https://…` writes a URL and host integration but does not provision remote credentials. Authenticated browser mutations require matching origins, so an HTTPS reverse-proxy deployment also needs its origin behavior verified; the native loopback tests do not establish that behavior.

An SSH tunnel can transport a connection to a remote single-owner MainSpace, but it does not replace MASP's credentials. Do not use `https://user:password@host` as an adapter-auth workaround. Proxy Basic authentication also occupies the `Authorization` header used by MASP's bearer credential; it is not a drop-in replacement for application identity.

## Release workflow

The publishable packages must all have the selected release version:

- `packages/mainspace/package.json`
- `packages/adapters/opencode/package.json`
- `packages/adapters/claude-code/package.json`

Update the lockfile, commit the release state, verify CI, then tag that reviewed commit `v<version>` and push the tag after release authorization. Private `@masp/shared` and `@masp/adapter-core` are bundled, not published.

`.github/workflows/release.yml` validates all three package versions, runs gates/build/server integrations, publishes three npm packages to GitHub Packages, pushes the amd64/arm64 GHCR image, and attaches three tarballs to a GitHub Release. It uses `GITHUB_TOKEN`; publishing to public npm or changing scope/visibility requires a separate owner decision.

`.github/workflows/ci.yml` runs gates/build, server integrations, both adapter harness jobs and a Docker health check on pushes to `main` and pull requests. The release workflow's verification job does not replace the adapter CI jobs or the recorded manual acceptance checks.
