# Deploying MASP

How to run MainSpace without cloning the repository, and how you (or an agent) see what is in it. Everything here is self-hosted: nothing depends on a third-party service (design rule F-22).

| | Install | Best for | UI at |
|---|---|---|---|
| **Your machine** | `gh release download …`, `npm i -g …`, `masp setup` | One developer, one machine | `http://127.0.0.1:8787/` (opens by itself) |
| **Docker (GHCR)** | `docker run … ghcr.io/kfhfardin/masp` | A VM, a NAS, a homelab, anyone without Node | `http://127.0.0.1:8787/` on the host, or via SSH tunnel |
| **Docker Compose + Caddy** | `docker compose up -d` | A team: TLS, one shared MainSpace | `https://masp.team.example/` |

Box 1 has **no authentication**. Every option below keeps MainSpace off the public internet; the Box 2 bearer token is what will make a bare exposed port acceptable.

MASP is distributed **privately** for now: the only prerequisite is **read access to the repository** `kfhfardin/masp` (the owner adds you as a collaborator). One package contains everything: the server, the dashboard, the OpenCode plugin and the `masp setup` command.

---

## 1. Your machine (single developer)

Three lines, using the GitHub CLI you already have (`gh auth login` once if you have never used it). They are the same in PowerShell, bash and zsh:

```bash
gh release download v0.3.1 -R kfhfardin/masp -p 'kfhfardin-masp-*.tgz'
npm i -g ./kfhfardin-masp-0.3.1.tgz
masp setup
```

`masp setup` does the rest and prints what it did:

```
✓ MainSpace service       runs at logon; log: ~/.masp/masp.log
✓ MainSpace running       http://127.0.0.1:8787
✓ OpenCode plugin         ~/.masp/opencode
✓ OpenCode configured     ~/.config/opencode/opencode.jsonc (existing settings kept)
✓ OpenCode restarted      plugin loads on the next thread
✓ Claude Code hook        ~/.masp/claude-code/hook.js
✓ Claude Code configured  ~/.claude/settings.json (existing settings kept); hooks load with each new session
✓ Claude Code 2.1.308
✓ Claude Code history     backfilling in the background from ~/.claude
✓ opening http://127.0.0.1:8787/
```

Open a project in OpenCode and open a thread; it appears on the dashboard within a second. Run `masp doctor` any time to check every piece; `masp service uninstall` removes the login service; running `masp setup` again is always safe.

| `masp setup` flag | Effect |
|---|---|
| `--server URL` | Point the plugin at a shared MainSpace instead of starting one here (see section 3) |
| `--port N` | Local port (default 8787) |
| `--no-service` | Configure OpenCode but do not install the login service; run `masp serve` yourself |
| `--no-restart` | Do not restart OpenCode (do it yourself when convenient) |
| `--no-open` | Do not open the dashboard |

<details><summary><b>Without <code>gh</code>: GitHub Packages with a token</b></summary>

<br/>

Create a GitHub **classic** personal access token with `read:packages` (Settings → Developer settings → Tokens (classic)), then:

```
# ~/.npmrc
@kfhfardin:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=ghp_your_token_here
```
```bash
npx @kfhfardin/masp setup
```

Same result. The plugin is installed from the package itself, so OpenCode never needs the token.

</details>

| Variable | Default |
|---|---|
| `MASP_PORT` | `8787` |
| `MASP_DATA_DIR` | `~/.masp` |
| `MASP_LOG_LEVEL` | `info` |

Backup: copy `~/.masp/masp.db` (and `-wal`, `-shm` if present). Upgrade: download the new tarball, `npm i -g` it, `masp setup` again.

---

## 2. Docker (one container)

```bash
docker run -d --name masp \
  -p 127.0.0.1:8787:8787 \
  -v masp-data:/data \
  ghcr.io/kfhfardin/masp:latest
```

- The image is private (it inherits the repository's visibility): `echo <token> | docker login ghcr.io -u <github-username> --password-stdin` first, with a classic token that has `read:packages`.
- Runs as the unprivileged `node` user; data lives on the `masp-data` volume at `/data/masp.db`.
- The container binds `0.0.0.0` *inside* its network namespace so Docker can map the port. The `-p 127.0.0.1:8787:8787` above publishes it on the host's loopback only. **Do not write `-p 8787:8787`** on a machine with a public address.
- Image tags: `latest`, `0.1`, `0.1.0`. `linux/amd64` and `linux/arm64`.
- Health: `docker inspect masp --format '{{.State.Health.Status}}'`.

On the same machine, configure OpenCode with `masp setup --no-service` (the plugin defaults to `http://127.0.0.1:8787`). Plugins on **other** machines need option 3, or an SSH tunnel per developer:

```bash
ssh -N -L 8787:127.0.0.1:8787 user@that-host      # now 127.0.0.1:8787 on your laptop is the remote MainSpace
```

**See the UI:** <http://127.0.0.1:8787/> on the host, or through the same SSH tunnel from anywhere. The tunnel is the recommended way to look at a remote Box 1 MainSpace: SSH is the authentication.

Build it yourself instead of pulling: `docker build -t masp .` from the repository root.

---

## 3. Docker Compose with Caddy (team)

```bash
git clone https://github.com/kfhfardin/masp && cd masp     # only for the compose file and Caddyfile; no build needed
MASP_DOMAIN=masp.team.example docker compose up -d
```

What you get:

- `masp` (the image above) on a private compose network, **not** published on any host port.
- `caddy` on 80/443, terminating TLS with an automatic Let's Encrypt certificate for `MASP_DOMAIN`, proxying to `masp:8787`.
- Without `MASP_DOMAIN`: plain `http://localhost:8080` for a local trial.

Each developer then runs, on their own machine:

```bash
masp setup --server https://masp.team.example
```

which installs the plugin, points it at the team MainSpace, restarts OpenCode, and starts no local server.

**Restrict access until Box 2.** Caddy is reachable by anyone who can reach the host. Pick one:

- Put the host behind your VPN or a firewall rule limited to your team's addresses.
- Uncomment `basic_auth` in `Caddyfile` (`docker run --rm caddy:2 caddy hash-password --plaintext 'secret'`). Plugins then need the credentials in the URL (`masp setup --server https://user:secret@masp.team.example`) until the plugin grows an auth option in Box 2.

**See the UI:** <https://masp.team.example/>. Updating: `docker compose pull && docker compose up -d`. Backup: the `masp-data` volume.

---

## How a human sees it

The dashboard at `/` has four views: **Overview** (counts, recently opened, what later boxes add), **Agents** (every session, subagents nested, filters, a detail panel with the agent's ledger), **Owner** (the Principal who owns the MainSpace), **Ledger** (the append-only event log). It refreshes every two seconds and is read-only.

| Deployment | URL |
|---|---|
| npm or Docker on your machine | `http://127.0.0.1:8787/` |
| Docker on another machine | `ssh -N -L 8787:127.0.0.1:8787 user@host`, then the same URL |
| Compose with a domain | `https://<MASP_DOMAIN>/` |

## How an agent sees it

The dashboard is for people. An agent reads the same registry over plain HTTP; every page on the dashboard is one of these calls:

| What | Request |
|---|---|
| Everyone registered, last used first | `GET /v1/agents?limit=200` |
| Only what is alive right now | `GET /v1/agents?presence=online` |
| One agent | `GET /v1/agents/{agent_id}` |
| The subagents of one agent | `GET /v1/agents?parent_agent_id={agent_id}` |
| What happened, in order | `GET /v1/events?since=0` |
| The life of one agent | `GET /v1/events?subject_id={agent_id}` |
| Who owns this MainSpace | `GET /v1/principal` |
| Is it up | `GET /healthz` |

```bash
curl -s http://127.0.0.1:8787/v1/agents?presence=online | jq '.agents[] | {handle, kind, title, directory}'
```

From inside OpenCode, an agent can do this today with its shell or fetch tool against the same base URL the plugin uses. **Box 2 adds the MCP tools** (`masp_register`, `masp_heartbeat`, then `masp_agents`) so an agent can ask "who else is here?" as a first-class tool call instead of an HTTP request; the JSON shapes stay the same as above.

Rules that hold at every surface: the response never contains an agent key or its hash; `agent.registered` means recorded, `agent.online` means alive now; nothing is ever deleted.

---

## Releasing (maintainers)

```bash
# bump both package versions to the same number, commit, then:
git tag v0.3.0
git push origin v0.3.0
```

`.github/workflows/release.yml` verifies the tag matches both `package.json` versions, runs the gates and the server integration tests, then publishes `@kfhfardin/masp` (server + dashboard + bundled plugin + `setup`) and `@kfhfardin/opencode-masp` (the plugin alone, for people who prefer to reference it by name) to **GitHub Packages**, pushes `ghcr.io/kfhfardin/masp:{version,major.minor,latest}` for amd64 and arm64, and creates a GitHub Release whose tarballs are what `gh release download` fetches. All of it stays private with the repository. No secrets to configure; everything uses the built-in `GITHUB_TOKEN`.

**Going public later** is a small change: drop the `@kfhfardin/` scope and `publishConfig` from both `package.json` files, point the `packages` job at `https://registry.npmjs.org` with an `NPM_TOKEN` secret and `--provenance --access public`, and make the repository public. The install then becomes `npx masp setup`.

`.github/workflows/ci.yml` runs on every push and pull request: typecheck, unit tests, the registry and ratio gates, the server integration tests, the plugin integration tests inside a real OpenCode, and a Docker build that must answer `/healthz`.
