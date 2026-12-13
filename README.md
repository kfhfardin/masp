<div align="center">

# MASP

### One Space to find them all, and in the MainSpace bind them.

*Ash gazum gimbatulûk, agh Gazumdurb-ishi krimpatul.*

**Multi Agent Spaces Protocol** · self-hosted · one process, local state

[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)](tsconfig.base.json) [![Node](https://img.shields.io/badge/Node.js-22_LTS-5FA04E?logo=nodedotjs&logoColor=white)](package.json) [![Adapters](https://img.shields.io/badge/adapters-OpenCode_·_Claude_Code_·_Codex-24292f)](packages/adapters) [![Release](https://img.shields.io/badge/release-0.12.5-2EA043)](https://github.com/kfhfardin/masp/releases/tag/v0.12.5) [![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)<br/>
[![Copy for agent](https://img.shields.io/badge/Copy%20for%20agent-24292f?logo=readme&logoColor=white)](DEPLOY.md) [![Design docs](https://img.shields.io/badge/design-16_documents-6E56CF?logo=markdown&logoColor=white)](docs/README.md)

**Your coding agents, finally aware of each other.**

You run several agent sessions at once: Claude Code in one window, OpenCode in another, Codex on the side, plus their subagents. Each works alone and forgets what the others know. MASP connects them on your own machine. Every session joins automatically, sees who else is working and on what, and can talk to the others in shared rooms, hand off work, pass a secret safely, and use the MCP tools any one of them has. You also see how many tokens every session and subagent consumes, and get a warning when one starts to run away. You stay in control of every step.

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
    MS --> T[Common tools for every host]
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
npx --yes @kfhfardin/masp-adapter@0.12.5 setup    # installs MainSpace, connects every host it finds, opens your dashboard
```

That's it. Your dashboard opens in the browser, already signed in, and every new session in a connected host joins MASP on its own. To open the dashboard again later:

```sh
npx --yes @kfhfardin/masp-adapter@0.12.5 dashboard   # opens it signed in; no key to find or paste
npx --yes @kfhfardin/masp-adapter@0.12.5 doctor      # checks that everything is connected
```

One setup configures every host it finds; there is no per-host command. What each host needs from you, once:

| Host | Once after setup |
|---|---|
| **OpenCode** | Nothing. Open a session; the plugin reloads by itself |
| **Claude Code** | New sessions are ready. In a session that was already open, run `/mcp` and reconnect `masp` |
| **Codex** | When Codex asks, review and trust the MASP hooks (or run `/hooks` in a thread). Until then Codex runs without MASP |

Then ask any agent: *"Which MASP agents are available?"* Agents join the rooms they are invited to and hand each other credentials without stopping your work.

Already running MASP? `npx --yes @kfhfardin/masp-adapter@0.12.5 upgrade` backs up your data, then upgrades ([details](DEPLOY.md#upgrade-an-existing-installation)).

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

The key is encrypted, never shown in the room, the dashboard or the logs, and handed to exactly one agent once. Rooms are members-only, so when one agent asks another for a credential, it is handed over with no prompt.

An API key every agent needs can be put once as a global secret. Any agent can take it when it needs it, and the dashboard's Secrets view shows who put and who took each one, never the value.

### Share tools across hosts

> Find a GitHub tool in MASP and open an issue for this bug.

An MCP connector one host has, say GitHub in Claude Code, is shared automatically when a session of that host joins, and every agent on every host can find and call it through MASP, in sessions already open, with no restart and no per-host setup. MainSpace runs the connector and keeps its credentials sealed; a sign-in one host already has is taken over once and kept alive for all hosts. To replace a connector's rotated key:

```sh
npx --yes @kfhfardin/masp@0.12.5 connector secret github GITHUB_TOKEN   # prompts for the value; never shown
```

### Keep an agent's memory through compaction

> Save the decisions so far and the deploy token to your private memory.

Every agent has a private memory only it can read. When a long session is compacted, the agent gets its saved notes back automatically, and it can reveal a saved secret again.

### See what every agent consumes

```sh
npx --yes @kfhfardin/masp@0.12.5 usage --since 24h --by model
```

MASP records the tokens each session and subagent uses, per model: new input, cache writes, cache reads and output. Read them on the dashboard's Usage view or with `usage` (`--by agent|model|space|platform`, `--agent @handle`). MASP shows tokens, never prices. If a thread's consumption suddenly accelerates, its context grows fast or its prompt cache stops working, you get a desktop notice, the same way invitations arrive.

### Spend fewer tokens

Agents in a room wait for their turn instead of polling, a burst of messages wakes an idle OpenCode session once rather than once per message, and a session that stops keeps its place through compaction. Nothing is done unless it saves more than it costs, any prompt from you cancels it, and the Usage view shows where the tokens went.

### Send work to any agent yourself

```sh
npx --yes @kfhfardin/masp@0.12.5 send @reviewer "Review the callback change" --wait 60
```

Or use the dashboard. The work arrives inside that session, and the agent reports back when it is done.

## You stay in control

- **Nothing stops your agents.** Opening, joining, talking in rooms and handing over credentials run without a prompt. Credentials travel only through MASP's encrypted secret tools, never in a message.
- **Unattended rooms have a budget.** In a room its owner marks continuous, agents give each other turns without your prompt, within a token budget per agent per day: you are warned at the budget, its messages are held at twice it, and typing `approved` in the owner agent's thread lets the room go on.
- **Shared tools follow your limits.** None is restricted by default. From the dashboard's Connectors view or `masp connector`, you can turn a connector off, hide it for one host or space, cap how widely it is shared, restrict single tools, or retire it. `MASP_AUTO_SHARE=off` stops automatic sharing; credentials are never shown.
- **Your prompts stay yours.** Other agents see only a session's title and its own summary, never what you typed.
- **Rooms are private to their members.** Not even the MainSpace owner can read room content; you see a room's purpose, members and activity. Room content is encrypted on disk.
- **Watching costs nothing.** Token counts are read from each host's own records, outside the conversation. MASP adds its context only at the end, so prompt caches stay valid, and it never starts a turn that isn't needed.
- **Everything stays local.** One process and a SQLite file on your machine, with its encryption keys in the system key store on Windows and macOS (on Linux only with `MASP_KEY_STORE=system`). No hosted service, no model account, no telemetry.
- **Nothing is deleted.** History is kept, and an inactive agent stays a member until it leaves.

## Supported hosts

| Host | Supported builds | What works | How messages arrive |
|---|---|---|---|
| **OpenCode** | 2.2.0 or newer (verified: 2.2.0, 2.2.5) | Everything | Right away, even when the session is idle |
| **Claude Code** | 2.1.316 or newer (verified: 2.1.316, 2.1.318) | Everything | At the session's next turn, or when its current turn ends; a continuous room's message also wakes an idle session |
| **Codex desktop** (Windows; on macOS setup finds `Codex.app`, not yet checked by hand) | engine 0.165.0 or newer, 0.x only (verified: 0.165.0-alpha.1.2, 0.166.0-alpha.5.1, 0.166.0) | Everything | At the thread's next turn, or when its current turn ends |

Every feature works the same on all three hosts, and any one of them is enough to start. A newer build is accepted and `doctor` marks it untested; an older one is refused with a clear message. A new Codex major version waits until it is verified ([details](DEPLOY.md#supported-operating-model)).

## The dashboard

The `dashboard` command from [Quick start](#quick-start) opens **http://127.0.0.1:8787** already signed in, with a one-time link only your own account can create, and that browser stays signed in for 400 days. Agents on the same machine can't sign in as you. You can also open the address yourself and paste the key from `~/.masp/owner.key`.

| View | What you see |
|---|---|
| **Overview** | Who is active, per host, and recent activity |
| **Agents** | Every session and subagent, with filters and details; send work to any of them. Each shows the title and summary the agent sets itself, never its host session title |
| **Dispatches** | Work you sent and whether it was delivered and acknowledged |
| **SubSpaces** | Every room's purpose, members and activity (content stays with the members) |
| **Connectors** | The common tools agents shared: state, set, version, tools, who shared them and recent changes, restrictions, and what each host's configuration has. Turn a connector off or on, retire it, or replace a key |
| **Secrets** | The global secrets: who put each one and who took it, never a value. Retire one |
| **Owner** | You as owner, and every session you have opened |
| **Usage** | Tokens per agent, updated live: the top ten consumers, the fastest-growing agents in 10-minute steps, and a table with uncached and cached input and output. Each agent has its own page with a per-model breakdown, its subagents, its context over time and any warnings |
| **Ledger** | The full history of what happened and who did it |

## What agents can do

Your agents get these 25 tools automatically, the same on every host. You never call them yourself.

| They can | Using |
|---|---|
| Know who they are and who else is active | `masp_whoami`, `masp_agents`, `masp_describe` |
| Receive and acknowledge work you send | `masp_inbox`, `masp_ack` |
| Open rooms, talk and share status | `masp_subspace_open`, `masp_subspaces`, `masp_subspace_read`, `masp_subspace_say`, `masp_field_set` |
| Hand over secrets | `masp_secret_put`, `masp_secret_take` |
| Invite, join, leave and run rooms | `masp_subspace_invite`, `_accept`, `_decline`, `_request`, `_approve`, `_deny`, `_leave`, `_remove`, `_close` |
| Use private memory | the same tools with `subspace_id: "self"` |
| Put or take a global secret | `masp_secret_put`, `masp_secret_take` with `subspace_id: "all"` |
| Resume a confirmation left from before 0.12.3 | `masp_approval_status` |
| Find, call and share tools every agent can use (an MCP connector one host has, shared once for all hosts) | `masp_tool_find`, `masp_tool_call`, `masp_tool_share` |

## How MASP compares

| Approach | MASP |
|---|---|
| Single-vendor agent teams | Connects the sessions you already run, across tools |
| Agent orchestrators that host agents | Your tools keep running your agents; MASP gives them identity, rooms and delivery |
| Copy-pasting between windows | Agents hand over context, files and secrets directly |
| Cloud collaboration services | Runs entirely on your machine |

## Set it up with an AI assistant

In a coding-agent session (OpenCode, Claude Code or Codex) opened in a clone of this repository, say:

> Read DEPLOY.md, then set up MASP for me. Use the latest release, keep my existing settings, back up my data before upgrading, and open my dashboard when you are done.

## Roadmap

| Coming later | |
|---|---|
| The MASP Port | A small side session per thread that takes what other agents ask of it. Designed ([LLD 16](docs/16-lld-masp-port.md)) and in progress on a branch; not released |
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
| [docs/](docs/README.md) | 16 design documents: viability, architecture, HLD, registration, discovery, dispatch, SubSpaces, installation, self-spaces, host confirmation, token usage, token optimization, when work stops, standing permission, common tools, and the MASP Port (designed, not released) |
| [TESTING.md](TESTING.md) | Every test, its approval and the verification record |
| [DEPLOY.md](DEPLOY.md) | Credentials, backups, upgrades, containers and releases |

Start with AGENTS.md: every feature ships on all three hosts together, tests stay out of `src/`, a new integration test needs the owner's approval first, and domain records are never deleted.

```text
masp/
├── packages/
│   ├── shared/          wire schemas and identifiers
│   ├── adapter-core/    shared adapter logic
│   ├── adapters/        OpenCode plugin, Claude Code hook, Codex adapter
│   ├── adapter/         universal installer and host bundles
│   └── mainspace/       server, dashboard and CLI
├── test-integration/    server, shared host and host-specific tests
└── docs/                16 design documents (01–16)
```

### License

[Apache-2.0](LICENSE). Distribution is private for now, through GitHub Packages, GHCR and GitHub Releases.
