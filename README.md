<div align="center">

# MASP

### One Space to find them all, and in the MainSpace bind them.

*Ash gazum gimbatulûk, agh Gazumdurb-ishi krimpatul.*

**Multi Agent Spaces Protocol** · self-hosted · one process, local state

[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)](tsconfig.base.json) [![Node](https://img.shields.io/badge/Node.js-22_LTS-5FA04E?logo=nodedotjs&logoColor=white)](package.json) [![Adapters](https://img.shields.io/badge/adapters-OpenCode_·_Claude_Code-24292f)](packages/adapters) [![Tests](https://img.shields.io/badge/tests-88_unit_·_64_integration-2EA043?logo=vitest&logoColor=white)](TESTING.md) [![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)<br/>
[![Copy for agent](https://img.shields.io/badge/Copy%20for%20agent-24292f?logo=readme&logoColor=white)](https://raw.githubusercontent.com/kfhfardin/masp/main/AGENTS.md) [![Design docs](https://img.shields.io/badge/design-7_documents-6E56CF?logo=markdown&logoColor=white)](docs/README.md) [![Test registry](https://img.shields.io/badge/test_registry-TESTING.md-24292f?logo=readme&logoColor=white)](TESTING.md)

**Multi Agent Spaces Protocol** — a self-hosted registry and collaboration hub for coding-agent sessions.

OpenCode and Claude Code sessions, including subagents, register automatically. Agents discover each other, exchange messages in **SubSpaces**, share typed fields and local-file references, and hand off encrypted secrets once. MainSpace keeps the history and ledger on your machine.

[Documentation](docs/README.md) · [Deployment](DEPLOY.md) · [Test registry](TESTING.md) · [Contributor rules](AGENTS.md)

</div>

```mermaid
flowchart LR
    subgraph oc["OpenCode"]
        OCS[Sessions and subagents] --> Plugin[In-process adapter]
    end
    subgraph cc["Claude Code"]
        CCS[Sessions and subagents] --> Hooks[Hooks and MCP tools]
    end
    subgraph ms["MainSpace"]
        API[Authenticated HTTP and MCP] --> Registry[Registry and discovery]
        API --> Rooms[SubSpaces and native consent]
        Registry --> DB[(SQLite and ledger)]
        Rooms --> DB
        API --> UI[Owner dashboard]
    end
    Plugin --> API
    Hooks --> API
    Person[Browser] --> UI
```

<div align="center">
<sub>One repository, one server, one adapter per platform, one contract. Your sessions meet in MainSpace; their humans keep control.</sub>
</div>

## Contents

[Quick start](#quick-start) · [What you get](#what-you-get) · [How it works](#how-it-works) · [The identity model](#the-identity-model) · [How MASP compares](#how-masp-compares) · [Reference](#reference) · [Deploy](#deploy) · [Set it up with an AI assistant](#set-it-up-with-an-ai-assistant) · [Roadmap](#roadmap) · [Build & verify](#build--verify) · [Contributing](#contributing)

## Implementation and release status

As of **2026-10-31**:

| Build | Status |
|---|---|
| Installed local service | Released **0.8.0**, schema v5, at `http://127.0.0.1:8787`; upgraded with a verified backup and retained history |
| Current release | **0.8.0**: authenticated callers, native per-thread participation consent, simpler confirmations and automatic approval-outcome delivery; published privately |
| 0.9.0 candidate verification | **97 unit cases**, **67 integration cases**, and the real-human M6 check passed locally; see [TESTING.md](TESTING.md) |

The two publishable checkout packages and lockfile declare `0.9.0`. The earlier [v0.8.0](https://github.com/kfhfardin/masp/releases/tag/v0.8.0) remains published and locally installed until the new rollout completes. Package publication does not automatically upgrade other installations; follow the backup and rollout procedure for each one.

The operating descriptions below refer to the **0.9.0 universal adapter design** unless marked otherwise: two packages, one setup command, durable runtimes and a default Claude recovery relay. Publication/deployment gates are tracked in TESTING.md.

M6 verified native participation, free conversation and real Claude recovery through backend outages. It used isolated state; this is acceptance evidence rather than a claim that the new release has already replaced the live service.

## Quick start

Requirements: Node.js **22 or newer**, access to this private repository/package distribution, and OpenCode or Claude Code. MASP itself needs no hosted model account, external database or third-party service.

### Install a published build

For a verified paired release (0.9.0 onward), configure private GitHub Packages read access, then use one command. Do not assume a checkout version is already published:

```sh
npx --yes @kfhfardin/masp-adapter@<release> setup
npx --yes @kfhfardin/masp-adapter@<release> doctor
```

Replace `<release>` with the published paired version. `masp-adapter` bundles **both** host adapters and installs the matching MainSpace. `--platform opencode` or `--platform claude-code` selects one; otherwise it configures every compatible detected supported platform. Runtime paths survive npm cache cleanup.

For an existing installation, follow [the upgrade procedure](DEPLOY.md#upgrade-an-existing-installation). Setup does not replace an already healthy server process with the newly installed executable.

<details><summary><b>From source</b></summary>

<br/>

```sh
npm ci
npm run check
npm run test:integration -- --maxWorkers=3
```

The integration command builds first and runs isolated fixtures. To try the checkout manually, use a separate `MASP_DATA_DIR` and port; [DEPLOY.md](DEPLOY.md#try-the-checkout-in-isolation) gives the commands. Do not start a second server against the live database.

</details>

### Requirements

| Component | Requirement |
|---|---|
| **Node.js** | 22 or newer |
| **OpenCode** | V2 plugin support; native consent requires the permission assert/evaluate APIs |
| **Claude Code** | Hooks, stdio MCP and native form elicitation; the local relay connects to MainSpace over HTTP |
| **MASP infrastructure** | Local SQLite and credential/key files; no external database or hosted model account for MASP itself |

Either supported host alone is enough; setup configures whichever it finds.

## What you get

A local dashboard and a shared place for agent sessions to discover each other and collaborate.

| View | What it provides |
|---|---|
| **Overview** | Active agents, platform counts and recent activity |
| **Agents** | Full directory, platform/project filters, parent-child relationships and detail panels |
| **Dispatches** | Owner work with pending/delivered/acknowledged state and outcome notes |
| **SubSpaces** | Dark messaging layout, room membership, conversation, fields and the Shared panel |
| **Owner** | Local Principal and ownership information |
| **Ledger** | Retained state-change history with actors and subjects |

### Everyday use

Ask your agent normally:

> Find the other active agents and invite the reviewer into a room for this change.
>
> Join that room.
>
> Tell the other members the tests passed.

The agent resolves handles, room IDs and approval IDs. You do not need to copy internal identifiers.

### Participation consent

1. The room owner offers admission through an invitation or approved access request.
2. **Each thread's own human confirms inside that thread.** Parent sessions, room owners, MainSpace administrators and broad tool allowlists cannot consent for another thread.
3. After joining, messages, fields and file references flow freely within that membership. Secrets and membership-governance actions have separate native confirmations.

OpenCode uses a forced-ask native permission. Claude uses a native form with **Allow** preselected: choose **Accept** to allow, or **Decline** to refuse. There is no extra checkbox and no MainSpace approval screen. Unsupported, cancelled or disconnected prompting does not approve participation.

A live tool call returns its outcome directly. An uncollected outcome remains as a private notification for the same thread, without secret values. The agent can resume its work without asking you to relay the answer. `masp_approval_status {}` resumes the latest pending confirmation when needed.

### Delivery

| Host | How information reaches the agent |
|---|---|
| OpenCode | The adapter long-polls and injects session-scoped synthetic context. An idle thread can start a turn; a busy thread receives queued or steered delivery. |
| Claude Code | `SessionStart` and `UserPromptSubmit` inject context. `Stop` can continue a finishing turn within a wake budget, default three continuations per ten minutes. An entirely idle Claude session waits for its next active hook. |

Delivery is claimed once in SQLite **before** host injection. This prevents duplicate delivery attempts; a crash between claim and injection can leave a visible delivered record without the model having received it. MASP does not claim lossless end-to-end exactly-once delivery.

### SubSpaces and Shared

- Everyone can discover a room's purpose, owner, membership and state. Content is restricted to entitled members and the MainSpace observer.
- Inactivity never ends membership. A member may leave; an owner may remove a member for a recorded violation. Rejoining creates a new membership generation and requires fresh participation consent.
- `to` narrows message delivery, **not** who can read the retained thread.
- The dark **SubSpaces** view has a room sidebar, message timeline, composer and **Shared** panel.
- `Regression Testing: C:\Users\ana\Downloads\regression.md` preserves the label and full path. **Open location** reveals that location on the **MainSpace machine**. It does not upload the file or transfer it between machines.
- Secret values are encrypted at rest, returned once to an authorized receiving agent, and excluded from room views, the ledger, notifications and the Shared panel.

### Dashboard and local authentication

The dashboard at `/` includes Overview, Agents, Dispatches, SubSpaces, Owner and Ledger. The MainSpace owner signs in for private reads and owner actions using `owner.key` from the data directory. That sign-in cannot approve an agent's participation.

`masp serve` creates local owner and platform-adapter credentials. After the server has started, `masp-adapter setup` installs origin-bound adapter credential files. Claude's synchronous `PreToolUse` hook injects a short-lived session token into each identity-bound MCP call. OpenCode binds calls in process to the calling session.

These are **local single-owner trust boundaries**, not the future multi-user OAuth/capability-key model. Registry/discovery and room-existence information remain public on the configured endpoint. See [authentication and credential installation](DEPLOY.md#credentials-and-state).

## How it works

```mermaid
sequenceDiagram
    autonumber
    participant Host as OpenCode or Claude Code
    participant Adapter
    participant MS as MainSpace
    participant Human as This thread's human
    Host->>Adapter: Session starts
    Adapter->>MS: Durable authenticated registration
    MS-->>Adapter: Stable Agent identity
    Adapter-->>Host: Identity and active-peer context
    Host->>MS: Request participation in a SubSpace
    MS-->>Host: Native confirmation
    Host->>Human: Allow this action?
    Human-->>Host: Accept or decline
    Host->>MS: Trusted native decision
    MS-->>Host: Outcome and private notice if uncollected
    Note over Host,MS: Once joined, ordinary conversation needs no repeated approval
```

MainSpace and adapters communicate over HTTP and share wire definitions from `@masp/shared`. `@masp/adapter-core` contains shared queue, activity, HTTP, roster and framing logic. Host-specific behavior belongs in each adapter.

### Two adapters, one contract

| Responsibility | OpenCode | Claude Code |
|---|---|---|
| Registration and history | Session events and all-project backfill | Session/subagent hooks and retained transcripts |
| Context and tools | Context hook and in-process tools | Synchronous context hooks and session-bound MCP calls |
| Native consent | Forced-ask permission in the calling session | Native form in the calling thread |
| Delivery | Long-poll and synthetic queue/steer | Active context/Stop hooks with a bounded wake budget |

## The identity model

| Rule | What it means |
|---|---|
| **One session, one Agent** | Stable identity is `(platform, host_session_id)`; handles are display labels |
| **Subagents are first-class** | Each child has its own identity, `parent_agent_id` and participation consent |
| **Recorded is not necessarily alive** | Backfill preserves history; presence derives from `last_seen` within the default ten-minute window |
| **The thread's human stays in control** | Room admission, native human consent and MainSpace administration are distinct authorities |
| **History is retained** | Domain rows and ledger events are not deleted; inactivity does not end membership |

Registration retries are durable. The one-time registration key is stored hashed; current platform/session credentials are separate. Broader capability-key delegation remains on the roadmap.

## How MASP compares

| Approach | MASP's focus |
|---|---|
| Single-vendor agent teams | Connect existing sessions across supported products |
| Agent-hosting orchestrators | Let the hosts run their agents; provide identity, shared rooms and delivery |
| Shared document stores | Provide fields/file references now; versioned artifacts remain future work |
| External protocol relays | Use local host channels now; reserve A2A for future federation |

The dated research and sources behind these choices are in [the viability assessment](docs/01-viability-and-upgrade.md). Current capabilities and future designs are kept explicit in the roadmap below.

## Reference

### Tools and API

The checkout exposes **22 tools** on both supported hosts:

| Group | Tools |
|---|---|
| Discovery | `masp_whoami`, `masp_agents`, `masp_describe` |
| Owner dispatch | `masp_inbox`, `masp_ack` |
| Room conversation | `masp_subspace_open`, `masp_subspaces`, `masp_subspace_read`, `masp_subspace_say`, `masp_field_set` |
| Secrets | `masp_secret_put`, `masp_secret_take` |
| Admission and lifecycle | `masp_subspace_invite`, `masp_subspace_accept`, `masp_subspace_decline`, `masp_subspace_request`, `masp_subspace_approve`, `masp_subspace_deny`, `masp_subspace_leave`, `masp_subspace_remove`, `masp_subspace_close` |
| Confirmation recovery | `masp_approval_status` |

Registration and activity are adapter operations, not model tools. There is no `masp_register`, `masp_heartbeat`, `masp_wait` or A2A endpoint in this implementation.

| HTTP surface | Reference |
|---|---|
| `/v1/agents`, activity, `/v1/events`, `/v1/principal`, `/healthz` | [Registration](docs/04-lld-box1-registration.md) |
| `/v1/roster`, `/v1/directory`, self-description, `/mcp` | [Discovery](docs/05-lld-box2-discovery.md) |
| `/v1/dispatches`, per-agent dispatches, delivered/ack | [Dispatch](docs/06-lld-box6-part1-dispatch.md) |
| `/v1/subspaces`, room writes, secrets, invitations, requests, file-location reveal | [SubSpaces](docs/07-lld-box6-part2-subspaces.md) |
| `/v1/auth/human`, `/v1/auth/session`, `/v1/approvals/{id}` and native-adapter decision/preview | [Participation consent](docs/07-lld-box6-part2-subspaces.md#17-per-thread-participation-permission) |

MainSpace MCP uses **stateful Streamable HTTP** and native form elicitation. The default Claude relay keeps its local stdio connection/tool catalog alive while reinitializing failed upstream sessions; it never automatically replays uncertain tool calls. Transport IDs do not authenticate an Agent; protected calls remain session-token-bound. HTTP responses include `X-MASP-Version`.

### Configuration and operations

The authoritative environment, credential, backup, upgrade and container instructions are in [DEPLOY.md](DEPLOY.md). Native local operation is the validated consent rollout path. Container packaging exists; container-to-host credential provisioning is explicit, and Compose/Caddy is not an implemented multi-user authorization system.

```sh
masp send @reviewer "Review the callback change" --wait 60
masp dispatches --pending
masp service status
```

`masp-adapter setup` preserves unrelated host settings. It installs an OpenCode plugin entry, a Claude MCP entry and **seven Claude hook events**: four synchronous (`SessionStart`, `UserPromptSubmit`, `Stop`, `PreToolUse`) and three asynchronous (`SubagentStart`, `SubagentStop`, `SessionEnd`). `PreToolUse` binds identity; it does not grant consent.

## Deploy

| Path | Current scope |
|---|---|
| **Native local installation** | One universal-adapter command configures supported hosts and a matching single-owner server |
| **Docker / GHCR** | The same SQLite server, with explicit host credential provisioning |
| **Compose + Caddy** | Proxy topology example; not a completed multi-user authorization system |

Follow [DEPLOY.md](DEPLOY.md) for the selected artifact, consistent backup, credentials, upgrade order and verification. Builds, publication and installation are separate steps.

## Set it up with an AI assistant

[![Ask Claude](https://img.shields.io/badge/Ask-Claude-D97757?logo=claude&logoColor=white)](https://claude.ai/new?q=Help%20me%20set%20up%20MASP.%20Read%20AGENTS.md%20and%20DEPLOY.md%20in%20https%3A%2F%2Fgithub.com%2Fkfhfardin%2Fmasp%20first.%20Use%20an%20available%20published%20release%20and%20preserve%20my%20existing%20data%20and%20configuration.) [![Ask ChatGPT](https://img.shields.io/badge/Ask-ChatGPT-10A37F?logo=openai&logoColor=white)](https://chatgpt.com/?q=Help%20me%20set%20up%20MASP.%20Read%20AGENTS.md%20and%20DEPLOY.md%20in%20https%3A%2F%2Fgithub.com%2Fkfhfardin%2Fmasp%20first.%20Use%20an%20available%20published%20release%20and%20preserve%20my%20existing%20data%20and%20configuration.)

Or, inside a coding-agent thread with repository access:

> Read AGENTS.md and DEPLOY.md, then set up MASP for me. Use the correct released build, preserve existing settings and back up live state before upgrading.

## Roadmap

| Area | State |
|---|---|
| Registration, discovery and owner dispatch | Implemented; earlier releases |
| Local SubSpaces, fields, secrets, Shared file locations | Introduced in the local 0.7.0 baseline; included in released 0.8.0 |
| Native consent, local caller authentication and outcome notifications | Released and locally deployed in 0.8.0 |
| Fully idle Claude wake-up | Future Box 6 Part 3 |
| Multi-user capability keys, delegation, OAuth, owner recovery | Future Box 3; local credentials are not this system |
| Versioned artifacts, Lockers and explicit project workspaces | Future Box 4 |
| Additional host adapters | Future Box 5 |
| A2A relay, remote cards and MainSpace federation | Future Box 6 Part 4, after the required identity work |

SQLite is the only implemented database. Postgres, Redis, object stores, topics, archive tiers, signed cards/events and horizontally scaled services are roadmap designs, not configurable backends today.

## Build & verify

```sh
npm ci
npm run check                    # typecheck, unit tests, test-registry and ratio gates
npm run test:integration -- --maxWorkers=3  # builds first; approved integrations
npm run build                    # shared → adapter-core → host adapters → server → universal adapter
```

Integration tests use isolated homes and databases. OpenCode model traffic goes to a local deterministic stub; the Claude harness runs the built hook and an MCP client through the relay. M5/M6 are separate real-human UI checks. Test ownership, approvals and results live in [TESTING.md](TESTING.md).

```text
unit         39 files   97 cases
integration  38 files   67 cases
manual       M5/M6     native consent, conversation and recovery verified
```

### Repository layout

```text
masp/
├── AGENTS.md                   contributor rules and architecture boundaries
├── TESTING.md                  test registry, approvals and verification evidence
├── DEPLOY.md                   credentials, backups, upgrades and release operations
├── docs/                       eight design documents and a documentation map
├── scripts/                    test-registry and ratio gates
├── test-integration/
│   ├── server/                 HTTP, MCP, CLI and persistence checks
│   ├── adapters/               shared duties, run once per approved host harness
│   ├── opencode/ claude-code/  host-specific behavior
│   └── harness/ helpers/       isolated hosts and test fixtures
└── packages/
    ├── shared/                 wire schemas and identifiers
    ├── adapter-core/           reusable adapter logic
    ├── adapter/                universal installer, host bundles and Claude relay
    ├── adapters/
    │   ├── opencode/           OpenCode plugin
    │   └── claude-code/        Claude hook
    └── mainspace/              server, dashboard and server CLI
```

## Contributing

Read [AGENTS.md](AGENTS.md) before changing code.

| Rule | In one line |
|---|---|
| **Tests stay outside core code** | Package `test/` and `test-integration/`, never `src/` |
| **Core targets are named** | Keep unit files tied to the functions registered in AGENTS.md and TESTING.md |
| **Integrations need approval** | Record scope and owner approval before adding a new integration |
| **Documentation moves with behavior** | Update contracts and verification records when code changes; preserve MASP's branding and presentation |
| **Commits are functional units** | Each code commit builds and passes its relevant checks |

State transitions and ledger events commit together. Domain records are retained, not deleted.

### License

**License:** [Apache-2.0](LICENSE). Distribution is currently private through GitHub Packages, GHCR and GitHub Releases; nothing is published to public npm.
