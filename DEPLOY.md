# Deploying MASP

Three ways to run MainSpace without cloning the repository, and how you (or an agent) see what is in it. Everything here is self-hosted: nothing depends on a third-party service (design rule F-22).

| | Install | Best for | UI at |
|---|---|---|---|
| **npm (GitHub Packages)** | `npx @kfhfardin/masp serve` | One developer, one machine | `http://127.0.0.1:8787/` |
| **Docker (GHCR)** | `docker run … ghcr.io/kfhfardin/masp` | A VM, a NAS, a homelab, anyone without Node | `http://127.0.0.1:8787/` on the host, or via SSH tunnel |
| **Docker Compose + Caddy** | `docker compose up -d` | A team: TLS, one shared MainSpace | `https://masp.team.example/` |

Box 1 has **no authentication**. Every option below keeps MainSpace off the public internet; the Box 2 bearer token is what will make a bare exposed port acceptable.

---

## 0. Private distribution: one-time setup per machine

MASP is currently distributed **privately**. Nothing is on the public npm registry. The packages live on GitHub Packages and the image on GHCR, both tied to this private repository, so a consumer needs two things:

1. **Read access to the repository** `kfhfardin/masp` (the owner adds you as a collaborator or your team).
2. **A GitHub personal access token** with the `read:packages` scope: GitHub → Settings → Developer settings → Personal access tokens → **Tokens (classic)** → Generate, tick `read:packages`. (Fine-grained tokens do not work with GitHub Packages for npm.)

Then, on each machine that will install the packages:

```bash
# ~/.npmrc  (npm, npx, and OpenCode's plugin installer all read this)
@kfhfardin:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=ghp_your_token_here
```

```bash
# for the Docker image
echo ghp_your_token_here | docker login ghcr.io -u <your-github-username> --password-stdin
```

That is the only difference from a public install: scoped names (`@kfhfardin/masp`, `@kfhfardin/opencode-masp`) and the token. When MASP goes public the scope is dropped and this section disappears.

---

## 1. npm (single developer)

```bash
npx @kfhfardin/masp serve
# MainSpace 0.1.0 listening on http://127.0.0.1:8787  (data: ~/.masp/masp.db)
```

```jsonc
// ~/.config/opencode/opencode.jsonc
{ "plugins": ["@kfhfardin/opencode-masp"] }
```

```bash
opencode service restart
```

Pin a version with `npx @kfhfardin/masp@0.1.0 serve` and `"@kfhfardin/opencode-masp@0.1.0"`. Run it in the background with your OS's service manager, or just leave a terminal open; the plugin retries until it is up, so order does not matter. If OpenCode logs that it cannot install the plugin, the `~/.npmrc` from section 0 is missing or its token has expired.

**See the UI:** open <http://127.0.0.1:8787/>.

| Variable | Default |
|---|---|
| `MASP_PORT` | `8787` |
| `MASP_DATA_DIR` | `~/.masp` |
| `MASP_LOG_LEVEL` | `info` |

Backup: copy `~/.masp/masp.db` (and `-wal`, `-shm` if present).

---

## 2. Docker (one container)

```bash
docker run -d --name masp \
  -p 127.0.0.1:8787:8787 \
  -v masp-data:/data \
  ghcr.io/kfhfardin/masp:latest
```

- The image is private (it inherits the repository's visibility); `docker login ghcr.io` from section 0 first.
- Runs as the unprivileged `node` user; data lives on the `masp-data` volume at `/data/masp.db`.
- The container binds `0.0.0.0` *inside* its network namespace so Docker can map the port. The `-p 127.0.0.1:8787:8787` above publishes it on the host's loopback only. **Do not write `-p 8787:8787`** on a machine with a public address.
- Image tags: `latest`, `0.1`, `0.1.0`. `linux/amd64` and `linux/arm64`.
- Health: `docker inspect masp --format '{{.State.Health.Status}}'`.

Plugins on the same machine point at `http://127.0.0.1:8787` (the default). Plugins on **other** machines need option 3, or an SSH tunnel per developer:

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

Each developer's plugin then points at the team URL:

```jsonc
{ "plugins": [{ "package": "@kfhfardin/opencode-masp", "options": { "server": "https://masp.team.example" } }] }
```

**Restrict access until Box 2.** Caddy is reachable by anyone who can reach the host. Pick one:

- Put the host behind your VPN or a firewall rule limited to your team's addresses.
- Uncomment `basic_auth` in `Caddyfile` (`docker run --rm caddy:2 caddy hash-password --plaintext 'secret'`). Plugins then need the credentials in the URL (`https://user:secret@masp.team.example`) until the plugin grows an auth option in Box 2.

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
| Everyone registered, newest first | `GET /v1/agents?limit=200` |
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
git tag v0.1.0 && git push origin v0.1.0
```

`.github/workflows/release.yml` verifies the tag matches both `package.json` versions, runs the gates and the server integration tests, then publishes `@kfhfardin/masp` and `@kfhfardin/opencode-masp` to **GitHub Packages**, pushes `ghcr.io/kfhfardin/masp:{version,major.minor,latest}` for amd64 and arm64, and creates a GitHub Release with the tarballs. All three stay private with the repository. No secrets to configure; everything uses the built-in `GITHUB_TOKEN`.

**Going public later** is a small change: drop the `@kfhfardin/` scope and `publishConfig` from both `package.json` files, point the `packages` job at `https://registry.npmjs.org` with an `NPM_TOKEN` secret and `--provenance --access public`, make the repository public, and delete section 0 above.

`.github/workflows/ci.yml` runs on every push and pull request: typecheck, unit tests, the registry and ratio gates, the server integration tests, the plugin integration tests inside a real OpenCode, and a Docker build that must answer `/healthz`.
