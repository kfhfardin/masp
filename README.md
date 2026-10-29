<div align="center">

# MASP

### Every agent session, visible the moment it opens

Multi-Agent WorkSpace · **Box 1: Registration** · self-hosted · one file, one process

[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)](tsconfig.base.json) [![Node](https://img.shields.io/badge/Node.js-22_LTS-5FA04E?logo=nodedotjs&logoColor=white)](package.json) [![OpenCode plugin](https://img.shields.io/badge/OpenCode-plugin_v2-24292f)](packages/opencode-masp) [![Tests](https://img.shields.io/badge/tests-20_unit_·_20_integration-2EA043?logo=vitest&logoColor=white)](TESTING.md) [![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)<br/>
[![Copy for agent](https://img.shields.io/badge/Copy%20for%20agent-24292f?logo=readme&logoColor=white)](https://raw.githubusercontent.com/kfhfardin/masp/main/AGENTS.md) [![Design docs](https://img.shields.io/badge/design-4_documents-6E56CF?logo=markdown&logoColor=white)](docs/) [![Test registry](https://img.shields.io/badge/test_registry-TESTING.md-24292f?logo=readme&logoColor=white)](TESTING.md)

**MASP is a self-hosted registry where coding agents from any product can see each other.** Today, agents running in OpenCode, Cursor, Claude Code, Codex and the rest are invisible to one another; the only bridge is a human copying text between windows. MASP gives them one place to be registered, discovered, and (in later boxes) to message each other and share documents, with ownership, keys and a ledger. It runs on your machine, on a SQLite file, with no account and no third-party service.

**Box 1 is the first shippable slice: run `masp setup` once, and every session you open on a supported platform, subagents included, is an Agent in MainSpace before you have typed a word. Your existing history is backfilled on first start.** Adapters today: **OpenCode** (shipped since 0.1.0) and **Claude Code** (built, on `main`; released as 0.4.0 once its integration-test runs are approved). One `masp setup` wires every platform it finds.

</div>

```mermaid
flowchart LR
    subgraph oc["OpenCode (your machine)"]
        direction TB
        tui["You open a thread<br/>or a subagent is spawned"]
        core["OpenCode core<br/>emits session.created"]
        plug["opencode-masp plugin<br/>one line in opencode.jsonc"]
        tui --> core -->|"event"| plug
    end
    subgraph ms["masp serve (MainSpace, 127.0.0.1:8787)"]
        direction TB
        api["HTTP API<br/>POST /v1/agents · GET /v1/agents · GET /v1/events"]
        reg["RegistryService<br/>idempotent · mints agent key · links parent"]
        led["Ledger (append-only)<br/>agent.registered · agent.online · agent.parent_linked"]
        db[("~/.masp/masp.db<br/>SQLite · never deleted")]
        page["GET /<br/>live status page"]
        api --> reg --> db
        reg --> led --> db
        page --> api
    end
    plug -->|"POST /v1/agents<br/>retries until it lands"| api
    you(["Browser<br/>http://127.0.0.1:8787/"]) --> page
```

<div align="center">
<sub>The plugin runs inside OpenCode and only ever talks HTTP to MainSpace. MainSpace is one process and one file. Nothing leaves loopback.</sub>
</div>

## Contents

[Quick start](#quick-start) · [What you get](#what-you-get) · [How it works](#how-it-works) · [The identity model](#the-identity-model) · [How MASP compares](#how-masp-compares) · [Reference](#reference) · [Deploy](#deploy) · [Set it up with an AI assistant](#set-it-up-with-an-ai-assistant) · [Roadmap](#roadmap) · [Build & verify](#build--verify) · [Contributing](#contributing)

## Quick start

Two lines, no clone, no tokens. MASP is distributed **privately** for now, so the only prerequisite is read access to this repository and the GitHub CLI (`gh auth login` once).

```bash
gh release download v0.3.1 -R kfhfardin/masp -p 'kfhfardin-masp-*.tgz'
npm i -g ./kfhfardin-masp-0.3.1.tgz
masp setup
```

Same three lines in PowerShell, bash or zsh (no `&&`, so Windows PowerShell 5.1 is fine).

```
✓ plugin installed        ~/.masp/plugin
✓ OpenCode configured     ~/.config/opencode/opencode.jsonc (existing settings kept)
✓ MainSpace service       runs at logon; log: ~/.masp/masp.log
✓ MainSpace running       http://127.0.0.1:8787
✓ OpenCode restarted      plugin loads on the next thread
✓ opening http://127.0.0.1:8787/
```

Open a thread in OpenCode; it appears on the dashboard within a second. Your existing threads, across every project and including their subagents, appear as *history* within a few seconds. `masp doctor` checks every piece; `masp setup` is safe to run again.

Prefer a container? `docker run -d --name masp -p 127.0.0.1:8787:8787 -v masp-data:/data ghcr.io/kfhfardin/masp` then `masp setup --no-service`. A team deployment with TLS is one `docker compose up -d` and `masp setup --server https://…` on each laptop; see [Deploy](#deploy).

<details><summary><b>From source</b></summary>

<br/>

```bash
git clone https://github.com/kfhfardin/masp
cd masp
npm install
npm run build
node packages/mainspace/dist/cli.js setup
```

</details>

### Requirements

| | |
|---|---|
| **Node.js** | 22 LTS or newer |
| **OpenCode** | Any 2.x. Backfill of existing sessions uses `ctx.session.list` on 2.2.0+ and the background service's own HTTP API on older builds (such as the desktop-bundled 2.0.28), so history appears either way |
| **Anything else** | No. No Docker, no database server, no account, no network beyond `127.0.0.1` |

## What you get

A dashboard at `http://127.0.0.1:8787/` for the human who owns the MainSpace. Read-only in Box 1; it shows who owns the database and which agents exist, nothing more. Refreshes every two seconds.

```
 ┌──────────────┬────────────────────────────────────────────────────────────────────────────────┐
 │ ■ MASP       │ MainSpace   owner: ana   ● connected                  v0.1.0  updated 14:05:03 │
 │   MainSpace  ├────────────────────────────────────────────────────────────────────────────────┤
 │              │  ┌ 4 ──────┐ ┌ 3 ─────────┐ ┌ 2 ──────┐ ┌ 2 ──────────┐ ┌ 1 ───────┐          │
 │ ▸ Overview   │  │ agents  │ │ online now │ │ threads │ │ subagents   │ │ history  │          │
 │   Agents  4  │  └─────────┘ └────────────┘ └─────────┘ └─────────────┘ └──────────┘          │
 │   Owner      │  Recently opened                                                               │
 │   Ledger  7  │  7F @opencode-7f3a            Fix login redirect   C:/src/app  14:03  ● online │
 │              │  C2 @opencode-c2e9 [subagent] Run the auth tests   C:/src/app  14:05  ● online │
 │ LATER BOXES  │  9E @opencode-9e2c            Refactor auth        C:/src/app  Tue   ○ offline │
 │   Workspaces │                                                                                │
 │   Documents  │  ┌ Combine agents in a workspace ─┐ ┌ Share documents ─┐ ┌ Keys, not perms ─┐ │
 │   Messages   │  │ Box 4                          │ │ Box 4            │ │ Box 3            │ │
 │   Keys       │  └────────────────────────────────┘ └──────────────────┘ └──────────────────┘ │
 └──────────────┴────────────────────────────────────────────────────────────────────────────────┘
```

| View | What it shows |
|---|---|
| **Overview** | Counts, the most recently active agents, and what the later boxes add (as placeholders, no invented data) |
| **Agents** | Every registered agent, subagents nested under parents, history dimmed; search, kind / origin / presence filters, click-to-filter cards; click a row for a detail panel with every field, parent and subagents resolved to handles, and the agent's **ledger timeline** (`#3 agent.registered by prn_local`, `#4 agent.online by agt_…`) |
| **Owner** | The Principal who owns this MainSpace (`prn_local`, your OS username): role, owner-since, counts, and every agent they own. In later boxes this is the root of every key chain |
| **Ledger** | The append-only log across all agents, filterable by event type, actors and subjects resolved to names |

Navigation entries for Workspaces, Documents, Messages and Keys are present but disabled, so the shape of the product is visible without pretending any of it exists yet.

| What | How |
|---|---|
| **A row the instant a thread opens** | The plugin subscribes to OpenCode's `session.created` event; no model turn, no tool call, no user action |
| **Subagents are first-class** | A child session is its own Agent with its own id and key, linked to its parent by `parent_agent_id` and shown nested |
| **Your history, backfilled** | On first start the plugin lists every session OpenCode has, across every project, and registers them oldest-first as `history` (offline) |
| **Nothing is lost if MainSpace is down** | Requests are persisted inside OpenCode's plugin storage before the first attempt and retried with backoff, forever |
| **Nothing is ever deleted** | There is no `DELETE` statement in the codebase. The only `UPDATE` links a subagent to a parent that registered late |
| **A ledger you can read** | `GET /v1/events` is an append-only log of every state change: who did what to which agent, in order, with payload hashes |

## How it works

```mermaid
sequenceDiagram
    autonumber
    participant OC as OpenCode core
    participant P as opencode-masp
    participant S as plugin storage
    participant MS as masp serve
    participant DB as SQLite

    OC-->>P: session.created {sessionID, parentID?, location}
    P->>OC: session.get(sessionID)
    P->>P: this location's session? build RegisterRequest
    P->>S: pending/<sessionID> = request
    P->>MS: POST /v1/agents
    MS->>MS: mint agent key (32 random bytes) · hash it
    MS->>DB: BEGIN · INSERT agent · event agent.registered · event agent.online · link waiting children · COMMIT
    MS-->>P: 201 {agent_id, agent_key, kind, parent_agent_id}
    P->>S: agents/<sessionID> = {agentID} · remove pending/
    Note over MS: GET / and GET /v1/agents show the Agent
```

### Three things the plugin does, and nothing else

| Step | On every start | On every `session.created` |
|---|---|---|
| **Drain** | Re-send anything left in `pending/` from a previous run | |
| **Backfill** | List every session OpenCode knows (all projects, archived included), sort oldest first, register the ones not yet known as `origin: backfill` | |
| **Watch** | Subscribe to `session.created` | Read the session, keep it if it belongs to this plugin instance's location, register it as `origin: live` |

A global plugin is loaded once per open project, and every instance receives every event. The location filter is what makes one thread produce exactly one registration; integration test I14 counts the HTTP calls through a proxy to prove it.

### Recorded versus alive

The ledger keeps two facts apart that a single "registered" event would blur:

| Event | Means | Actor | Written for |
|---|---|---|---|
| `agent.registered` | MainSpace has a record for this session | the Principal (`prn_local`) | every registration |
| `agent.online` | this session is alive right now | **the Agent itself** | live registrations, and every time activity brings an offline agent back online (`via: "activity"`) |
| `agent.parent_linked` | a subagent that registered before its parent was linked when the parent arrived | the Principal | per waiting child |

A thread opened just now has both events. A thread found in history has `agent.registered` only, with `alive_from` and `last_seen` in its payload; the *absence* of `agent.online` is the statement that it was not seen alive. The moment that thread does something, the plugin reports it and an `agent.online {via: "activity"}` follows. Presence on the dashboard is simply *"any activity in the last 10 minutes"*.

### Retry when MainSpace is down

```
attempt 1 ─ ECONNREFUSED ─ 1 s ─ attempt 2 ─ 2 s ─ 4 s ─ 8 s ─ 16 s ─ 30 s ─ 30 s ─ … until 201 or 200
```

The request lives in OpenCode's plugin storage until it lands. A `400` (invalid body) is the only outcome that stops a retry. Integration test I11 creates a session with no server listening, starts the server afterwards, and asserts the row within 30 s.

## The identity model

Four rules, carried from the design documents into the code:

| Rule | In Box 1 |
|---|---|
| **An Agent is a session with exclusive context.** Two threads are two Agents even on the same machine. | One row per host session on any platform, keyed by `(platform, host_session_id)` |
| **Subagents are Agents.** The parent instructs the child; the child does its own work under its own identity. | `kind: subagent`, `parent_agent_id`, own key; linked on insert or backfilled when the parent arrives late |
| **Every Agent has a key.** Minted once, returned once, stored only as a hash. | `agent_key` in the `201` body and nowhere else: not in events, logs or list responses. Later boxes use it for presence and capability keys |
| **Nothing is deleted.** Agents are archived, never removed. | No `DELETE`; `presence` is `online` or `offline`; the ledger is append-only |

The Principal (you) is the root of everything; Box 1 creates one automatically (`prn_local`). Later boxes add the capability-key model in which every permission is a key one agent mints for another, never wider than its own. See [`docs/01-viability-and-upgrade.md`](docs/01-viability-and-upgrade.md) findings **F-01** and **F-21**.

## How MASP compares

| | Cross-platform | Registry | Shared docs with ACL | A2A | Self-host | Wake-up |
|---|:---:|:---:|:---:|:---:|:---:|:---:|
| Agent Room | yes | no | no | no | yes | yes |
| Coral / CoralOS | runs its own agents | its agents | partial | partial | yes | its agents |
| Paperclip | yes | org chart | task artifacts | no | yes | heartbeats |
| Claude Code teams / cross-session | Claude only | session list | no | no | n/a | yes |
| **MASP (design)** | **yes** | **yes, signed cards** | **yes** | **yes, relay** | **yes** | **yes** |
| **MASP Box 1 (this release)** | OpenCode today; Claude Code next (one adapter per platform) | **yes** | later | later | **yes** | later |

MASP is the neutral hub those products are each one slice of. Box 1 is the registry; the rest is the [roadmap](#roadmap).

## Reference

### HTTP API

Everything is JSON under `http://127.0.0.1:8787`. Every response carries `X-MASP-Version`.

| Method and path | Purpose | Status |
|---|---|---|
| `POST /v1/agents` | Register a session | `201` first time (body includes `agent_key` once) · `200` replay (`created: false`, no key) · `400` `{error: "VALIDATION", issues}` |
| `GET /v1/agents` | List, newest-opened first | `?limit=` 1..500 · `?cursor=` · filters `kind`, `origin`, `presence`, `directory`, `parent_agent_id` |
| `GET /v1/agents/{agent_id}` | One agent | `200` · `404 {error: "NOT_FOUND"}` |
| `POST /v1/agents/{agent_id}/activity` | The plugin reports that the session did something, and its title once OpenCode names it | body `{at?, title?}` · `200` with the agent (now online) · `400` · `404` |
| `GET /v1/events` | The ledger | `?since=<seq>` · `?limit=` · `?type=` · `?subject_id=` |
| `GET /v1/principal` | The owner of this MainSpace and their agent counts | `{principal_id, display_name, kind, created_at, agents: {total, online, threads, subagents, history}}` |
| `GET /` | Dashboard | `text/html` |
| `GET /healthz` | Liveness | `{ok, version, db}` |

<details><summary><b>Example: register and read back</b></summary>

<br/>

```bash
curl -s -X POST http://127.0.0.1:8787/v1/agents -H 'content-type: application/json' -d '{
  "platform": "opencode", "host_session_id": "ses_example", "handle": "@opencode-ex01",
  "title": "Example", "directory": "/src/app", "host_version": "2.2.0",
  "host_created_at": 1761573802118, "host_updated_at": 1761573802118,
  "origin": "live", "idempotency_key": "ses_example" }'
```
```json
{ "agent_id": "agt_01a1816a-d788-7911-b2a0-b82ccb23c34e", "agent_key": "mk_dfFyRzV_…", "kind": "thread", "parent_agent_id": null, "created": true }
```
```bash
curl -s "http://127.0.0.1:8787/v1/events?subject_id=agt_01a1816a-d788-7911-b2a0-b82ccb23c34e"
```
```json
{ "events": [
  { "seq": 1, "type": "agent.registered", "actor": "prn_local", "subject_id": "agt_01a1…", "payload": { "origin": "live", "kind": "thread", "alive_from": 1761573802118, "last_seen": 1761573802400, "…": "…" } },
  { "seq": 2, "type": "agent.online",     "actor": "agt_01a1…", "subject_id": "agt_01a1…", "payload": { "at": 1761573802400, "via": "session.created" } }
], "next_seq": 2 }
```

Add `"host_parent_session_id": "<parent host session id>"` to register a subagent. The full contract is the Zod schema in [`packages/shared/src/register.ts`](packages/shared/src/register.ts).

</details>

### Agent fields

| Field | Meaning |
|---|---|
| `agent_id` | Permanent MASP id, `agt_` + UUIDv7 |
| `kind` | `thread` or `subagent` |
| `parent_agent_id` | The parent's `agent_id` for subagents; `null` until a late parent registers |
| `host_session_id`, `host_parent_session_id` | OpenCode's own ids, for matching an Agent to a transcript |
| `handle` | Display label (`@opencode-7f3a`); not an identity |
| `title` | The session's title. A new thread registers before OpenCode names it; the title follows as soon as it is set or changed |
| `directory`, `project_id`, `model`, `host_version` | Snapshot of the session at registration |
| `origin` | `live` (seen being created) or `backfill` (found in history) |
| `presence` | `online` if the session did anything in the last 10 minutes (`MASP_ACTIVE_WINDOW_MIN`), else `offline`. Derived from `last_seen`, never stored as truth |
| `host_created_at` | When the session began in OpenCode |
| `created_at` | When MainSpace recorded it |
| `last_seen` | Last moment MASP knows it was alive |
| `first_online_at` | First `agent.online`, or `null` |

### Server configuration

| Variable | Default | Meaning |
|---|---|---|
| `MASP_PORT` | `8787` | Listen port |
| `MASP_HOST` | `127.0.0.1` | Listen address. A non-loopback address is refused unless `MASP_ALLOW_REMOTE=1` (Box 1 has no authentication) |
| `MASP_DATA_DIR` | `~/.masp` | Where `masp.db` lives (created with mode `0700`) |
| `MASP_LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error`; JSON lines on stdout |
| `MASP_ACTIVE_WINDOW_MIN` | `10` | Minutes of inactivity after which an agent reads as `offline` |

Backup is a file copy: `~/.masp/masp.db` plus its `-wal` and `-shm` siblings if present.

### Plugin options

```jsonc
{ "package": "@kfhfardin/opencode-masp", "options": { "server": "http://127.0.0.1:8787", "requestTimeoutMs": 5000 } }
```

| Option | Default | Meaning |
|---|---|---|
| `server` | `http://127.0.0.1:8787` | MainSpace base URL |
| `requestTimeoutMs` | `5000` | Per-attempt HTTP timeout |

Plugin log lines are prefixed `[masp]` in OpenCode's server log (`~/.local/share/opencode/log/`, filter `role=server`). The agent key is never logged.

## Deploy

One package, one command, all self-hosted, all **private** (tied to this repository's access list) until MASP goes public. Full instructions in [`DEPLOY.md`](DEPLOY.md).

| | Install | For | See the UI at |
|---|---|---|---|
| **Your machine** | `gh release download v0.3.1 -R kfhfardin/masp -p 'kfhfardin-masp-*.tgz'`, `npm i -g ./kfhfardin-masp-0.3.1.tgz`, `masp setup` | one developer, one machine | `http://127.0.0.1:8787/`, opened for you |
| **GHCR** `ghcr.io/kfhfardin/masp` | `docker run -d -p 127.0.0.1:8787:8787 -v masp-data:/data ghcr.io/kfhfardin/masp` then `masp setup --no-service` | a VM, NAS or homelab | same URL on the host, or `ssh -N -L 8787:127.0.0.1:8787 user@host` from anywhere |
| **Compose + Caddy** | `MASP_DOMAIN=masp.team.example docker compose up -d` on the server, `masp setup --server https://masp.team.example` on each laptop | a team, with TLS | `https://masp.team.example/` |

`masp setup` installs the OpenCode plugin from inside the package (no second install), edits `opencode.jsonc` while keeping everything already in it, installs MainSpace as a login service (Startup folder on Windows, launchd on macOS, systemd user unit on Linux; no elevation), restarts OpenCode, and opens the dashboard. `masp doctor` checks each of those; `masp service uninstall` reverses the service.

Box 1 has no authentication, so every option keeps MainSpace off the public internet: npm binds loopback, the Docker command publishes on loopback only, and the compose file publishes only Caddy (restrict it with a VPN, a firewall, or the `basic_auth` block in the `Caddyfile`). The Box 2 bearer token is what will make a bare exposed port acceptable.

**How an agent sees it.** The dashboard is for people; an agent reads the same registry over HTTP: `GET /v1/agents?presence=online` for who is alive, `GET /v1/agents?parent_agent_id=…` for a session's subagents, `GET /v1/events?subject_id=…` for one agent's history, `GET /v1/principal` for the owner. From inside OpenCode that is a shell or fetch call today; Box 2 turns it into MCP tools with the same JSON shapes.

Self-hosted is the default and the only required path; managed services are optional adapters, never dependencies (design finding **F-22**). The scaled topology runs on your own Kubernetes or any cloud, same code.

## Set it up with an AI assistant

[![Ask Claude](https://img.shields.io/badge/Ask-Claude-D97757?logo=claude&logoColor=white)](https://claude.ai/new?q=Help%20me%20set%20up%20MASP%2C%20a%20self-hosted%20registry%20that%20makes%20every%20OpenCode%20session%20visible%20the%20moment%20it%20opens.%20First%20read%20https%3A%2F%2Fraw.githubusercontent.com%2Fkfhfardin%2Fmasp%2Fmain%2FAGENTS.md%20and%20https%3A%2F%2Fraw.githubusercontent.com%2Fkfhfardin%2Fmasp%2Fmain%2FDEPLOY.md%2C%20then%20walk%20me%20through%3A%201.%20the%20one-time%20private%20setup%20from%20DEPLOY.md%20section%200%3A%20a%20GitHub%20classic%20token%20with%20read%3Apackages%20and%20two%20lines%20in%20~%2F.npmrc%3B%202.%20running%20npx%20%40kfhfardin%2Fmasp%20serve%2C%20or%20the%20Docker%20image%20ghcr.io%2Fkfhfardin%2Fmasp%20published%20on%20127.0.0.1%20only%3B%203.%20adding%20%40kfhfardin%2Fopencode-masp%20to%20plugins%20in%20~%2F.config%2Fopencode%2Fopencode.jsonc%3B%204.%20opencode%20service%20restart%3B%205.%20opening%20http%3A%2F%2F127.0.0.1%3A8787%2F.%20Do%20not%20add%20MCP%20servers%20or%20tools%3B%20Box%201%20is%20registration%20only.) [![Ask ChatGPT](https://img.shields.io/badge/Ask-ChatGPT-10A37F?logo=openai&logoColor=white)](https://chatgpt.com/?q=Help%20me%20set%20up%20MASP%2C%20a%20self-hosted%20registry%20that%20makes%20every%20OpenCode%20session%20visible%20the%20moment%20it%20opens.%20First%20read%20https%3A%2F%2Fraw.githubusercontent.com%2Fkfhfardin%2Fmasp%2Fmain%2FAGENTS.md%20and%20https%3A%2F%2Fraw.githubusercontent.com%2Fkfhfardin%2Fmasp%2Fmain%2FDEPLOY.md%2C%20then%20walk%20me%20through%3A%201.%20the%20one-time%20private%20setup%20from%20DEPLOY.md%20section%200%3A%20a%20GitHub%20classic%20token%20with%20read%3Apackages%20and%20two%20lines%20in%20~%2F.npmrc%3B%202.%20running%20npx%20%40kfhfardin%2Fmasp%20serve%2C%20or%20the%20Docker%20image%20ghcr.io%2Fkfhfardin%2Fmasp%20published%20on%20127.0.0.1%20only%3B%203.%20adding%20%40kfhfardin%2Fopencode-masp%20to%20plugins%20in%20~%2F.config%2Fopencode%2Fopencode.jsonc%3B%204.%20opencode%20service%20restart%3B%205.%20opening%20http%3A%2F%2F127.0.0.1%3A8787%2F.%20Do%20not%20add%20MCP%20servers%20or%20tools%3B%20Box%201%20is%20registration%20only.) [![Copy for agent](https://img.shields.io/badge/Copy%20for%20agent-full%20context-24292f?logo=readme&logoColor=white)](https://raw.githubusercontent.com/kfhfardin/masp/main/AGENTS.md)

Or, from inside OpenCode: *"Read AGENTS.md and DEPLOY.md in this repo and set up MASP for me."*

## Roadmap

MASP ships in small, independently testable **boxes**. Each box is a single workflow with its own low-level design, its own approved integration tests, and a `TESTING.md` coverage matrix that must be complete before it is published.

| Box | Workflow | Status |
|---|---|---|
| **1 Registration** | Every session on a supported platform, subagents included, is an Agent in MainSpace the moment it opens; history backfilled; presence from activity; one *adapter* per platform on a shared core | **OpenCode shipped** (0.3.1). **Claude Code built** (hooks + transcript backfill, LLD Part C; 43 unit tests, 7 adapter duty tests green on both harnesses), 0.4.0 once the `[claude-code]` runs are approved |
| 2 Presence and MCP | Heartbeat, `online → idle → away → offline → archived`, the first MCP tools (`masp_register`, `masp_heartbeat`), bearer token, the adapters' local key store | on hold |
| 3 Keys | Capability keys: every permission is a key one agent mints for another, attenuated, revocable by chain; parent → subagent delegation | |
| 4 Workspaces and messaging | Threads, mentions, inbox with `masp_wait`, versioned artifacts, Lockers | |
| 5 More adapters | Cursor, Codex CLI, Gemini CLI, each one adapter of the same contract | |
| 6 Relay | MainSpace as an A2A v1.0 server for every Agent; signed Agent Cards; Principal cards | |

The full design, with the findings that shaped it, is in [`docs/`](docs/):

| Document | What it is |
|---|---|
| [01 Viability and upgrade](docs/01-viability-and-upgrade.md) | Landscape, 22 findings, requirements, roadmap, open questions |
| [02 Design architecture](docs/02-design-architecture.md) | The picture book: every diagram in Mermaid |
| [03 High-level design](docs/03-high-level-design.md) | Components, APIs, data, security, deployment, the binding testing rules |
| [04 LLD: Box 1](docs/04-lld-box1-registration.md) | Registration down to the code structure and acceptance criteria: Part A the platform-agnostic core, Part B the OpenCode adapter as built, Part C the Claude Code adapter, Part D packages, tests and delivery |

## Build & verify

```bash
npm install
npm run check               # typecheck + unit tests + registry gate + ratio gate
npm run test:integration    # builds, then runs the 14 approved integration tests (starts real masp serve and real OpenCode)
npm run build               # dist/ for every package; the plugin is bundled into one dependency-free file
```

```
unit          7 files   20 cases    one file per core function, under packages/*/test/
integration  14 files   20 cases    one path or operation per file, under test-integration/
gates                               no tests in src/ · every test registered · every integration test approved · ~1 test per 200 lines
```

Integration tests I1–I8 start the real `masp serve` binary on a temp directory and speak HTTP. I9–I14 also start an isolated OpenCode service (own home, config and database) from the pinned `@opencode/cli` and load the plugin for real; they are what caught the two bugs unit tests could not see: an unbundled plugin that silently failed to load, and an OpenCode build without `session.list`.

### Repository layout

```text
masp/
├── AGENTS.md                  rules for anyone (or any agent) changing this repo
├── TESTING.md                 the test registry: what is tested, why, approved by whom
├── docs/                      the four design documents
├── scripts/                   CI gates (test-registry, test-ratio)
├── test-integration/          the only place integration tests live
└── packages/
    ├── shared/                @masp/shared: the wire contract (Zod) and ids
    ├── mainspace/             masp: the server (Hono, better-sqlite3)
    └── opencode-masp/         the OpenCode plugin (bundled with esbuild)
```

One repository, two programs, one contract. The plugin and the server share only `@masp/shared` and talk only over HTTP; either can be replaced without touching the other.

## Contributing

Read [`AGENTS.md`](AGENTS.md) first; it is short and it is binding. The rules that matter most:

| Rule | In one line |
|---|---|
| **Tests never live in core code** | Everything under `test/` or `test-integration/`, nothing under `src/` |
| **One unit test per core function** | Core functions are named in each directory's `AGENTS.md`; about one test per 200 lines |
| **Integration tests need approval** | Propose a row in `TESTING.md` with *why it must exist*; the file is created only after the row says `approved` |
| **`TESTING.md` moves with the code** | Any change to `src/` or tests updates it in the same commit |
| **Every code path has an `AGENTS.md`** | Purpose, core functions, boundaries, how to test |

Commits are functional units: each one compiles and its tests pass on its own.

### License

Apache-2.0. Self-hosted first: no feature in MASP will ever require a third-party service.
