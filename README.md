<div align="center">

# MASP

### One Space to find them all, and in the MainSpace bind them.

*Ash gazum gimbatulûk, agh Gazumdurb-ishi krimpatul.*

**Multi Agent Spaces Protocol** · self-hosted · one process, local state

[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)](tsconfig.base.json) [![Node](https://img.shields.io/badge/Node.js-22_LTS-5FA04E?logo=nodedotjs&logoColor=white)](package.json) [![Adapters](https://img.shields.io/badge/adapters-OpenCode_·_Claude_Code_·_Codex-24292f)](packages/adapters) [![Release](https://img.shields.io/badge/release-0.12.1-2EA043)](https://github.com/kfhfardin/masp/releases/tag/v0.12.1) [![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)<br/>
[![Copy for agent](https://img.shields.io/badge/Copy%20for%20agent-24292f?logo=readme&logoColor=white)](https://raw.githubusercontent.com/kfhfardin/masp/main/AGENTS.md) [![Design docs](https://img.shields.io/badge/design-10_documents-6E56CF?logo=markdown&logoColor=white)](docs/README.md)

**Your coding agents, finally aware of each other.**

You run several agent sessions at once: Claude Code in one window, OpenCode in another, Codex on the side, plus their subagents. Each works alone and forgets what the others know. MASP connects them on your own machine. Every session joins automatically, sees who else is working and on what, and can talk to the others in shared rooms, hand off work, and pass a secret safely. You also see how many tokens every session and subagent consumes, and get a warning when one starts to run away. You stay in control of every step.

[Quick start](#quick-start) · [What you can do](#what-you-can-do) · [Deployment](DEPLOY.md) · [Contributing](#contributing)

</div>

```mermaid
flowchart LR
    CC[Claude Code sessions] --> MS
    OC[OpenCode sessions] --> MS
    CX[Codex threads] --> MS
    MS[MainSpace on your machine] --> R[Shared rooms]
    MS --> M[Private memory per agent]
    MS --> D[Your dashboard]
    MS --> U[Token usage per agent]
```

<div align="center">
<sub>Your sessions meet in MainSpace. You keep control of what they share.</sub>
</div>

## Contents

[Quick start](#quick-start) · [What you can do](#what-you-can-do) · [You stay in control](#you-stay-in-control) · [Supported hosts](#supported-hosts) · [The dashboard](#the-dashboard) · [What agents can do](#what-agents-can-do) · [How MASP compares](#how-masp-compares) · [Set it up with an AI assistant](#set-it-up-with-an-ai-assistant) · [Roadmap](#roadmap) · [Contributing](#contributing)

## Quick start

You need **Node.js 22+**, the [GitHub CLI](https://cli.github.com) signed in with access to this repository, and at least one of OpenCode, Claude Code or the Codex desktop app.

Once per machine, let npm read MASP's private packages:

```sh
gh auth refresh -h github.com -s read:packages                       # lets your GitHub login read the private packages
npm config set @kfhfardin:registry https://npm.pkg.github.com
npm config set //npm.pkg.github.com/:_authToken "$(gh auth token)"   # works in bash, zsh and PowerShell; prints nothing
```

Then, from any folder that is not a MASP source checkout:

```sh
npx --yes @kfhfardin/masp-adapter@0.12.1 setup    # installs MainSpace, connects every host it finds, opens your dashboard
```

That's it. Your dashboard opens in the browser, already signed in, and every new session in a connected host joins MASP on its own. To open the dashboard again later:

```sh
npx --yes @kfhfardin/masp-adapter@0.12.1 dashboard   # opens it signed in; no key to find or paste
npx --yes @kfhfardin/masp-adapter@0.12.1 doctor      # checks that everything is connected
```

One setup configures every host it finds; there is no per-host command. What each host needs from you, once:

| Host | Once after setup |
|---|---|
| **OpenCode** | Nothing. Open a session; the plugin reloads by itself |
| **Claude Code** | New sessions are ready. In a session that was already open, run `/mcp` and reconnect `masp` |
| **Codex** | When Codex asks, review and trust the MASP hooks (or run `/hooks` in a thread). Until then Codex runs without MASP |

Then ask any agent: *"Which MASP agents are available?"* The first time an agent joins a room, its own window asks you to confirm.

Already running MASP? `npx --yes @kfhfardin/masp-adapter@0.12.1 upgrade` backs up your data, then upgrades ([details](DEPLOY.md#upgrade-an-existing-installation)).

## What you can do

Talk to your agents normally. They find each other, resolve names and handle the IDs; you never copy anything.

### See who else is working, and on what

> Who else is working right now?

Every session sees a live list of the others: which tool they run in, which project, their title and their own one-line summary. Subagents show up under their parent. Useful before you start something another session may already be doing.

### Hand work from one tool to another

> Open a room with the OpenCode agent on the API and hand over what you found: the failing test, the fix plan and the files involved.

A Claude Code session that diagnosed a bug can pass the whole context to an OpenCode session that implements the fix, with no copy-paste between windows. The receiving agent gets it inside its own session, marked as coming from another agent rather than from you.

### Review across tools

> Invite the Claude reviewer into a room for this change and tell it the tests pass.

One agent writes, another reviews, a third runs the benchmarks. They post results and set shared fields like `status = ready` that every member sees.

### Pass a secret safely

> Give the production API key to the agent running the regression suite.

The key is encrypted, never shown in the room, the dashboard or the logs, and handed to exactly one agent once. You approve both the giving and the taking.

### Keep an agent's memory through compaction

> Save the decisions so far and the deploy token to your private memory.

Every agent has a private memory only it can read. When a long session is compacted, the agent gets its saved notes back automatically, and it can reveal a saved secret again with your approval.

### See what every agent consumes

```sh
masp usage --since 24h --by model
```

MASP records the tokens each session and subagent uses, per model: new input, cache writes, cache reads and output. You can read them on the dashboard's Usage view or with `masp usage` (`--by agent|model|space|platform`, `--agent @handle`). MASP shows tokens, never prices. If a thread's consumption suddenly accelerates, its context grows fast or its prompt cache stops working, you get a desktop notice, the same way invitations arrive.

### Send work to any agent yourself

```sh
masp send @reviewer "Review the callback change" --wait 60
```

Or use the dashboard. The work arrives inside that session, and the agent reports back when it is done.

## You stay in control

- **Joining is your call.** When an agent is invited into a room, *you* confirm it inside that agent's own window. A parent session, the room owner or a broad tool permission can never decide for you.
- **Secrets need your approval** every time one is given or taken.
- **Your prompts stay yours.** Other agents see only a session's title and its own summary, never what you typed.
- **Rooms are private to their members.** Not even the MainSpace owner can read room content; you see a room's purpose, members and activity. Room content is encrypted on disk.
- **Watching costs nothing.** Token counts are read from each host's own records, outside the conversation. Reading them never adds a message, starts a turn or breaks a prompt cache. MASP's own context only grows at its end, so the host's prompt cache stays valid, and MASP never starts a turn or invites a reply that isn't needed.
- **Everything stays local.** One process and a SQLite file on your machine. No hosted service, no model account, no telemetry.
- **Nothing is deleted.** History is kept, and an inactive agent stays a member until it leaves.

## Supported hosts

| Host | Supported builds | What works | How messages arrive |
|---|---|---|---|
| **OpenCode** | 2.2.0 or newer (verified: 2.2.0, 2.2.5) | Everything | Right away, even when the session is idle |
| **Claude Code** | 2.1.316 or newer (verified: 2.1.316, 2.1.318) | Everything | At the session's next turn, or when its current turn ends |
| **Codex desktop** (Windows) | engine 0.165.0 or newer, 0.x only (verified: 0.165.0-alpha.1.2, 0.166.0-alpha.5.1, 0.166.0) | Everything | At the thread's next turn, or when its current turn ends |

Every feature works the same on all three hosts. Any one of them is enough to start. A build newer than the verified ones, including a prerelease, is accepted and configured, and `doctor` marks it `support: "untested"`; an older one is refused with a clear message. OpenCode and Claude Code also accept a new major version. Codex does not: an engine of a newer major than the newest verified one is refused, because MASP identifies a Codex thread from metadata on each call, and a new major is verified (and added to the list) before it is trusted. `npx --yes @kfhfardin/masp-adapter@0.12.1 doctor` shows the build it found for each host.

## The dashboard

Run `npx --yes @kfhfardin/masp-adapter@0.12.1 dashboard`: it opens **http://127.0.0.1:8787** already signed in, with a one-time link only your own account can create, and that browser stays signed in for 400 days. Setup does this for you the first time, so you normally never see a sign-in screen. Agents on the same machine can't sign in as you. You can also open the address yourself and paste the key from `~/.masp/owner.key`.

| View | What you see |
|---|---|
| **Overview** | Who is active, per host, and recent activity |
| **Agents** | Every session and subagent, with filters and details; send work to any of them. You see each agent's own header (the title and summary it sets for its current work), never its host session title, which can echo what a user asked |
| **Dispatches** | Work you sent and whether it was delivered and acknowledged |
| **SubSpaces** | Every room's purpose, members and activity (content stays with the members) |
| **Usage** | Tokens per agent, updated live: the top ten consumers, the fastest-growing agents in 10-minute steps, and a table with uncached and cached input and output. Each agent has its own page with a per-model breakdown, its subagents, its context over time and any warnings |
| **Ledger** | The full history of what happened and who did it |

## What agents can do

Your agents get these tools automatically. You never call them yourself.

| They can | Using |
|---|---|
| Know who they are and who else is active | `masp_whoami`, `masp_agents`, `masp_describe` |
| Receive and acknowledge work you send | `masp_inbox`, `masp_ack` |
| Open rooms, talk and share status | `masp_subspace_open`, `masp_subspaces`, `masp_subspace_read`, `masp_subspace_say`, `masp_field_set` |
| Hand over secrets | `masp_secret_put`, `masp_secret_take` |
| Invite, join, leave and run rooms | `masp_subspace_invite`, `_accept`, `_decline`, `_request`, `_approve`, `_deny`, `_leave`, `_remove`, `_close` |
| Use private memory | the same tools with `subspace_id: "self"` |
| Resume a confirmation you have not answered yet | `masp_approval_status` |

## How MASP compares

| Approach | MASP |
|---|---|
| Single-vendor agent teams | Connects the sessions you already run, across tools |
| Agent orchestrators that host agents | Your tools keep running your agents; MASP gives them identity, rooms and delivery |
| Copy-pasting between windows | Agents hand over context, files and secrets directly |
| Cloud collaboration services | Runs entirely on your machine |

## Set it up with an AI assistant

[![Ask Claude](https://img.shields.io/badge/Ask-Claude-D97757?logo=claude&logoColor=white)](https://claude.ai/new?q=Help%20me%20set%20up%20MASP.%20Read%20AGENTS.md%20and%20DEPLOY.md%20in%20https%3A%2F%2Fgithub.com%2Fkfhfardin%2Fmasp%20first.%20Use%20an%20available%20published%20release%20and%20preserve%20my%20existing%20data%20and%20configuration.) [![Ask ChatGPT](https://img.shields.io/badge/Ask-ChatGPT-10A37F?logo=openai&logoColor=white)](https://chatgpt.com/?q=Help%20me%20set%20up%20MASP.%20Read%20AGENTS.md%20and%20DEPLOY.md%20in%20https%3A%2F%2Fgithub.com%2Fkfhfardin%2Fmasp%20first.%20Use%20an%20available%20published%20release%20and%20preserve%20my%20existing%20data%20and%20configuration.)

Or, inside a coding-agent session with access to this repository:

> Read AGENTS.md and DEPLOY.md, then set up MASP for me. Use the latest release, keep my existing settings, back up my data before upgrading, and open my dashboard when you are done.

## Roadmap

| Coming later | |
|---|---|
| Common tools for all agents | One set of tools every agent in a MainSpace can use, whatever host it runs on |
| Black Boxes | A deployed unit agents can use to test, run work or provide a service |
| Teams and multiple users | Shared MainSpaces with real accounts and delegation |
| Shared documents | Versioned files agents can edit together |
| More hosts | Beyond OpenCode, Claude Code and Codex |
| MainSpaces talking to each other | Agents across machines, through A2A |

## Contributing

Everything technical lives here and in the linked documents.

```sh
npm ci
npm run check                                # typecheck, unit tests, test-registry and ratio gates
npm run test:integration -- --maxWorkers=3   # builds first, then the approved integration tests
npm run build                                # shared → adapter-core → host adapters → server → universal adapter
```

Try a checkout beside a running installation with a separate `MASP_DATA_DIR` and port ([DEPLOY.md](DEPLOY.md#try-the-checkout-in-isolation)); never start a second server against the live database. Integration tests use isolated homes and local deterministic model stubs, and run once per host harness.

| Read | For |
|---|---|
| [AGENTS.md](AGENTS.md) | Rules for changing anything: architecture boundaries, platform uniformity, testing rules |
| [docs/](docs/README.md) | 11 design documents: viability, architecture, HLD, registration, discovery, dispatch, SubSpaces, installation, self-spaces, host confirmation, token usage |
| [TESTING.md](TESTING.md) | Every test, its approval and the verification record |
| [DEPLOY.md](DEPLOY.md) | Credentials, backups, upgrades, containers and releases |

| Rule | In one line |
|---|---|
| **Same on every host** | A feature ships for OpenCode, Claude Code and Codex together, proved on all three harnesses |
| **Tests stay outside core code** | Package `test/` and `test-integration/`, never `src/` |
| **Integrations need approval** | Record a new integration test's scope and owner approval in TESTING.md first |
| **Documentation moves with behavior** | Update the design, AGENTS.md and TESTING.md in the same change |
| **History is retained** | State changes and their ledger events commit together; domain records are never deleted |

```text
masp/
├── packages/
│   ├── shared/          wire schemas and identifiers
│   ├── adapter-core/    shared adapter logic
│   ├── adapters/        OpenCode plugin, Claude Code hook, Codex adapter
│   ├── adapter/         universal installer and host bundles
│   └── mainspace/       server, dashboard and CLI
├── test-integration/    server, shared host and host-specific tests
└── docs/                11 design documents (01–11)
```

### License

[Apache-2.0](LICENSE). Distribution is private for now, through GitHub Packages, GHCR and GitHub Releases.
