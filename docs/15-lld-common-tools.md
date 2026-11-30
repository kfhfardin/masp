# MASP Low-Level Design — Common Tools: Shared MCP Connectors

**Document 15** · proposed 2026-11-29, revised the same day · **Proposed, not approved, not built.** Owner (2026-11-29): design a system for common tools so that an MCP connector one Agent has can be used by every Agent, in every space and on every host; the design must extend to secrets, where only an authorized Agent can pull an API credential; access follows a tree (all Agents, then the host, then the space). Owner, on the first draft's host limits (a Codex restart, files in project folders, one sign-in per host): connecting must be smooth and must work at runtime, with no restart. Design only: nothing here is built, and each integration test of §12 needs the owner's approval before it is written (T6).

**Revision.** The first draft delivered a connector by writing an entry into each host's own configuration. That cannot meet the runtime requirement: Codex reads its configuration at start, and space scope needs files inside project folders. This revision makes **MainSpace run the connector and every Agent call it through MASP**. A connector is usable in every open session on every host the moment the owner adds it. Writing a native host entry remains as an optional second mode (§7).

Part A (§1 to §8, §10 to §15) is the connector catalog, runtime delivery and connector credentials. Part B (§9) outlines an Agent pulling an API credential for its own use and needs its own review before a build. This takes the roadmap item "Common tools for all agents" (HLD §3 and Appendix A) out of the roadmap.

## 1. Problem

An MCP connector (an MCP server: GitHub, a database, a browser, an internal API) is configured per host today. Each host has its own file, format and scope rules. On the owner's machine (measured 2026-11-29) Claude Code has 11 connectors at user level and more in 6 projects; Codex has 3. A Codex thread asked to do the same work as a Claude Code session cannot, because the tool is not there.

What is needed:

1. One place where the owner registers a connector once.
2. A rule for which Agents get it: all of them, the Agents of one host, or the Agents of one space.
3. Availability **at once**, in sessions that are already open, with no restart, no per-host setup and no file in a project folder.
4. One sign-in or one stored key per connector, not one per host, and the key never visible to a model.
5. Later: an API credential that only authorized Agents can obtain.

## 2. What similar systems do

Research of 2026-11-29 (sources in §16; unverified items are marked there).

| Pattern | Projects | How it works | Cost |
|---|---|---|---|
| Aggregating proxy | MetaMCP, MCPHub, MCPJungle, IBM ContextForge, agentgateway, 1MCP | Clients connect to one gateway that fans out to the upstream servers; tools are renamed `server__tool` | The client's tool list grows and changes with the catalog; one large list in every context |
| Config distribution | ToolHive (`thv client setup`), Docker MCP Toolkit (`docker mcp client connect`) | Writes an entry into each client's own config file | Tracks every client's format; takes effect when the client reloads |
| Container runtime | Docker MCP Gateway, ToolHive | Each stdio server in its own container, secrets injected there | Needs a container engine |
| Meta-tools | ToolHive optimizer (`find_tool`, `call_tool`), 1MCP lazy mode (`tool_list`, `tool_schema`, `tool_invoke`), Docker Dynamic MCP, Composio | The model sees two or three fixed tools and finds the rest through them | One extra step to find a tool |

Scoping in every project is a named subset (namespace, group, profile) or a subset bound to the caller's token. **None documents a tree** such as all, then host, then project.

For credentials, **injection** (a broker adds the credential on the way out; the agent never holds it: Claude Managed Agents vaults, Docker, ToolHive, agentgateway) and **pull** (an authorized identity fetches the value, ideally once and short-lived: HashiCorp Vault response wrapping, `op run`, `doppler run`). Precedence: Vault is deny by default with the most specific path winning; GitHub Actions is organization, repository, environment with the lowest level winning.

What this design takes:

- **Meta-tools on a gateway MASP already has.** Every session already holds a connection to MainSpace with its identity bound. Two fixed tools give every Agent every connector with no change to any host. Claude Code and Codex already defer MCP tools behind a tool search, so "find, then call" is the step their models take for any MCP tool today.
- **Lowest level wins, deny by default** in the scope tree.
- **Injection, reference not value, one destination per credential, write-only values with retained records.**
- **Single-use, short-lived release** where a pull cannot be avoided (Part B).

What it avoids, from documented weaknesses: a gateway whose tool list changes under open sessions, proxy tokens that become code execution (CVE-2025-49596, CVE-2025-6514), default-open modes, a default encryption salt, shared tokens with no identity.

## 3. Principles

1. **One catalog, the owner's.** Only the owner creates, changes or scopes a connector. An Agent cannot register one: a stdio connector is a command MainSpace will run.
2. **Usable at once, everywhere.** Adding a connector needs no restart, no reconnect and no host configuration on any host. The first call after the owner's change sees it.
3. **The tree decides, at call time.** Each call is checked against the tree for the calling Agent's host and space, so a change of scope takes effect on the next call.
4. **Deny by default.** A connector reaches nobody until a set holds it.
5. **The tool list never changes after the release that ships this.** Two tools are added once. Connectors come and go behind them, so no open conversation's prompt cache is touched by a catalog change.
6. **A credential is never seen by a model.** MainSpace holds it encrypted and attaches it when it starts or calls the connector.
7. **Platform uniformity.** One implementation in MainSpace, reached the same way from OpenCode, Claude Code and Codex.
8. **Self-hosted first.** No container engine, no outside service, no embedding model.
9. **Domain records are retained.** A connector is retired, never deleted. Every change writes its ledger event in the same transaction.

## 4. The contract

**For the owner**

- Register a connector once: a name, how to start it (a command, or a URL), and its credentials.
- Put it in a set: `all`, a host, or a space. Every Agent covered can use it immediately, including sessions already open.
- Share a connector one host already has with everyone in one step (§6.8).
- Sign in to an OAuth connector once, for all hosts (§6.6).
- See which Agents use which connector, and how often.

**For an Agent**

- Two new tools: `masp_tool_find` and `masp_tool_call`.
- Its context names the common tools it has (names only). A later addition reaches it as a one-line notice at its next prompt.
- It never configures, installs or signs in to anything, and it never holds a credential.

**What does not change**: room confidentiality, the adapter credential model, the other 22 tools and their text.

## 5. The scope tree

Three levels. Every Agent sits on exactly one path:

```
all                          every Agent in this MainSpace
└── host/<platform>          every Agent on one host: opencode, claude-code, codex
    └── space/<key>          every Agent whose space is this project (Box 2 space key)
```

Each level holds a **set**: a map from a connector name to a definition or `off`.

**Resolution** for an Agent on host `H` in space `S`: for each name, look in `space/S`, then `host/H`, then `all`. The first level that holds the name decides. A definition means the Agent has that connector; `off` means it does not; a name no level holds is not available.

| Name | `all` | `host/codex` | `space/masp` | Codex Agent in masp | Claude Code Agent in masp | Codex Agent elsewhere |
|---|---|---|---|---|---|---|
| `github` | definition A | — | — | A | A | A |
| `postgres` | — | — | definition B | B | B | none |
| `browser` | definition C | `off` | — | none | C | none |
| `linear` | definition D | — | definition E | E | E | D |
| `sentry` | — | definition F | `off` | none | none | F |

- **Lowest level wins, whole entry.** Fields are never merged across levels.
- **`off` is an entry**: it hides a broader definition and can be overridden by a narrower one.
- **Names** match `^[a-z][a-z0-9_]{0,31}$`; `masp` is reserved.
- **Space matching** is the exact Box 2 space key (Q4).
- A space is narrower than a host. "Only Codex Agents in masp" needs a fourth level (Q3).
- Credential grants for an Agent's own use add one level below the space: a single Agent (§9).

Because resolution happens in MainSpace at call time, the tree is exact on every host. None of the first draft's per-host gaps remain.

## 6. Design

### 6.1 The two tools

Added to the shared tool contract, identical on every host (in process on OpenCode, through the bound relay on Claude Code and Codex). The caller's identity is bound as for every MASP tool.

**`masp_tool_find`** — "Find common tools your user has connected for every agent (for example GitHub, a database, a browser). Give words that describe what you need, or a connector name to list its tools. Returns each tool's name, what it does and its input schema. Call a found tool with masp_tool_call."

| Input | |
|---|---|
| `query` | Optional words to match against tool names and descriptions |
| `connector` | Optional connector name; with no `query`, lists that connector's tools |
| `limit` | Optional, default 5, at most 20 |

Returns `{ connectors: [{ name, summary }], tools: [{ connector, tool, description, input_schema }] }`. With neither input it returns the Agent's connectors and no schemas. Matching is plain keyword scoring over tool names and descriptions; no embedding model. Descriptions are cut to a fixed length so one result cannot flood the context.

**`masp_tool_call`** — "Call a common tool found with masp_tool_find."

| Input | |
|---|---|
| `connector` | The connector name |
| `tool` | The tool name as the connector defines it |
| `arguments` | An object matching the tool's input schema |

Returns the connector's own result content unchanged (text and other MCP content blocks), or `{ error }` with one of `CONNECTOR_NOT_AVAILABLE` (the tree gives this Agent no such connector), `TOOL_NOT_ALLOWED`, `TOOL_NOT_FOUND`, `CONNECTOR_UNAVAILABLE` (it failed to start or answer; the hint says whether a retry helps), `SIGN_IN_REQUIRED` (the owner has not signed in yet), `ARGUMENTS_INVALID` (with the schema error, checked in MainSpace before the call).

The tool list goes from 22 to 24 once. These descriptions then never change.

### 6.2 MainSpace: catalog

New service `ConnectorService` (core functions `resolve`, `put`, `retire`), owner-only routes, schema v11 (additive).

| Table | Columns | Notes |
|---|---|---|
| `connector` | `id` (`con_` UUIDv7), `scope_kind` (`all`, `host`, `space`), `scope_value`, `name`, `revision`, `state` (`on`, `off`), `definition` (JSON, null when `off`), `definition_hash`, `created_at`, `superseded_at`, `retired_at` | One row per revision; a change inserts a new revision and stamps the old one. At most one current row per (`scope_kind`, `scope_value`, `name`). |
| `connector_credential` | `id` (`crd_`), `connector_id`, `slot` (an env or header name), `ciphertext`, `created_at`, `retired_at` | The value of one slot of one connector. AES-256-GCM with the existing server key; the connector id and slot are the additional authenticated data, so a ciphertext moved to another row does not decrypt. Retiring destroys the ciphertext and keeps the row. |
| `connector_token` | `connector_id`, `ciphertext`, `expires_at`, `updated_at` | OAuth tokens of a remote connector (§6.6), sealed the same way. Upserted on refresh. |
| `connector_tools` | `connector_id`, `revision`, `tools_hash`, `tools` (JSON), `listed_at` | The connector's last tool list, for search and for change detection (§8). |
| `connector_use` | `agent_id`, `connector_id`, `day`, `calls`, `errors` | Additive counters. Never arguments or results. |

**Definition** (`ConnectorDefinition` in `@masp/shared`):

```json
{ "kind": "stdio", "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github@2025.4.8"],
  "env": { "GITHUB_PERSONAL_ACCESS_TOKEN": { "from_vault": true } },
  "instance": "shared", "tools": { "allow": ["create_issue", "list_issues"] } }
```

```json
{ "kind": "http", "url": "https://mcp.linear.app/mcp", "auth": "oauth" }
```

- An `env` or header value is a literal, `{ "from_vault": true }` (the value is in `connector_credential` for that slot) or `{ "from_env": "NAME" }` (read from MainSpace's own environment). A literal that looks like a credential is refused, with a message that names the vault.
- `instance` says how many copies run (§6.3). `tools.allow` and `tools.deny` limit which tools Agents can find and call.
- `auth` for `http` is `none`, `header` (slots as above) or `oauth`.

**Routes** (owner session or owner key; never an agent key)

| Route | Purpose |
|---|---|
| `GET /v1/connectors` | Every current entry of every set, its run state, sign-in state and use counts. Never a value. |
| `PUT /v1/connectors/{scope}/{name}` | Create or revise an entry (a definition, or `off`). |
| `PUT /v1/connectors/{scope}/{name}/credentials/{slot}` | Store a value. Write-only: no route returns it. |
| `POST /v1/connectors/{scope}/{name}/retire` | One-time retirement. |
| `POST /v1/connectors/{scope}/{name}/login` | Start the OAuth sign-in (§6.6). |
| `POST /v1/connectors/{scope}/{name}/test` | Start it once and return its tool names, for the owner to check before scoping. |

Agents reach connectors only through the two tools.

**Ledger events**, each in the transaction of its change: `connector.put` (scope, name, revision, definition hash, kind; never argument or credential values), `connector.retired`, `connector.credential_set` (slot name only), `connector.signed_in`, `connector.tools_changed` (old and new hash). Tool calls are not ledger events: they are counted in `connector_use`.

**Allowed mutations** added to the database rules: the `superseded_at` and `retired_at` stamps, the one-time credential retirement, the token upsert, the tool-list upsert and the additive use counters.

### 6.3 MainSpace: running connectors

New `ConnectorRuntime` in MainSpace: an MCP client per running connector instance (the MCP SDK is already a MainSpace dependency).

- **Lazy start.** An instance starts on the first `masp_tool_find` or `masp_tool_call` that needs it, not when it is registered. Nothing runs for a connector nobody uses.
- **Idle stop.** An instance with no call for 10 minutes is stopped. The next call starts it again.
- **Instances.** `instance` decides how many copies exist:

  | `instance` | Copies | Working directory | Use for |
  |---|---|---|---|
  | `shared` | One for the machine | MainSpace's data directory | Remote servers and stateless API servers. Default for `http`. |
  | `space` | One per space that uses it | That space's directory | Servers that act on the project folder (files, git, a local database). Default for `stdio`. |
  | `agent` | One per calling Agent | The Agent's directory | Servers that hold state between calls (a browser). Stopped when the Agent goes offline. |

- **One copy serves many Agents.** With 11 connectors and 7 open sessions, native configuration runs up to 77 server processes; `shared` runs at most 11. On a machine that has been short of memory this matters.
- **Environment.** A stdio instance gets a minimal environment (path, home, temp, locale) plus the definition's `env`. It does not inherit MainSpace's own environment, so MainSpace's keys never reach a connector.
- **Failure.** A crashed or unresponsive instance is restarted with backoff on the next call; the Agent gets `CONNECTOR_UNAVAILABLE` with a hint. Start and failure are logged without argument values.
- **Limits.** Call timeout 120 seconds by default (per connector, up to the relay's 600). Result size is capped (default 100,000 characters of text; the excess is cut with a clear marker) so a single result cannot flood a conversation. Calls to one instance run concurrently, as MCP allows.
- **What is not carried.** Tools only. A connector's resources, prompts, sampling and elicitation requests are not relayed; MainSpace declines them. A connector that needs them uses native mode (§7).
- **Tool list changes** from the connector (`list_changed`) are handled inside MainSpace: the cached list is refreshed. No client is told anything, so no conversation is disturbed.

### 6.4 The call path

1. The Agent calls `masp_tool_call {connector, tool, arguments}`. The host adapter binds its identity as for any MASP tool.
2. MainSpace resolves the tree for the Agent's host and space. No definition: `CONNECTOR_NOT_AVAILABLE`.
3. The tool is checked against `tools.allow` / `tools.deny`, and the arguments against the cached input schema.
4. The runtime picks or starts the instance for this Agent (`shared`, its space, or itself), and sends the call.
5. The result returns unchanged, within the size cap. `connector_use` is incremented in its own short transaction.

Arguments and results pass through MainSpace's memory and are never stored, logged or shown in the dashboard.

**Relay changes** (Claude Code and Codex). The relay holds one call at a time today, because a native form had to belong to exactly one caller. `masp_tool_find` and `masp_tool_call` never raise a form, and models call tools in parallel, so the relay lets these two run concurrently with each other and with one ordinary MASP call. This also requires the two relay faults found this week to be closed first: the dropped connection after a cancelled call (fixed in #20) and the stale session after MainSpace restarts (§13).

**OpenCode.** The plugin calls the same MainSpace operation over HTTP in process. Under OpenCode 2 Code Mode the two tools are reached through `execute` like the other MASP tools.

### 6.5 What the Agent is told

- **Context block** (at session start, all hosts, through `renderContext`): one line, names only, for example `Common tools (use masp_tool_find, then masp_tool_call): github, linear, postgres`. Omitted when the Agent has none.
- **A later change** to the Agent's set (added, removed) is delivered as a one-line notice at its next prompt, through the existing notice channel, so the context only grows at its tail. An idle session learns at its next turn; `masp_tool_find` always answers from the live catalog either way.
- **MASP rules**: one sentence added, the same on every host: "Common tools are tools your user connected for every agent; find them with masp_tool_find and call them with masp_tool_call instead of asking your user to install them." This rule text changes once, in the release that ships this.

### 6.6 Credentials for connectors

- **A key or token**: the owner stores it once (`masp connector secret github GITHUB_PERSONAL_ACCESS_TOKEN`, read from a prompt, never from the command line; or the dashboard field). MainSpace sets it in the instance's environment (stdio) or adds the header (http). No host file and no model ever holds it.
- **OAuth** (a remote connector with `auth: "oauth"`): `masp connector login linear` opens the system browser; MainSpace is the OAuth client (dynamic client registration and PKCE as the MCP authorization specification defines, a loopback redirect to MainSpace); the tokens are sealed in `connector_token` and refreshed by MainSpace. **One sign-in serves every host.** Until it is done, calls return `SIGN_IN_REQUIRED` and the dashboard shows a "Sign in" button.
- **Who can use a connector's credential**: exactly the Agents the tree gives that connector to, and only by calling it. There is no way to read it.
- **Token handling rules** from the MCP specification are kept: MainSpace never forwards an Agent's MASP credential upstream, and an upstream token is used only for the connector it was issued for.

### 6.7 Owner surface

**CLI** (`masp`, server package):

```
masp connector add <name> --scope all|host/<platform>|space/<path> (--command <cmd> [--arg …] | --url <url> [--oauth])
                          [--env KEY=<literal>|vault] [--header H=vault] [--instance shared|space|agent]
masp connector secret <name> <slot> [--scope …]        # prompts for the value
masp connector login <name> [--scope …]                # OAuth sign-in in the browser
masp connector test <name> [--scope …]                 # start once, print tool names
masp connector off <name> --scope …
masp connector list [--for @handle]                    # what one Agent has, and from which level
masp connector retire <name> --scope …
masp connector import --from claude-code|codex|opencode <name> [--scope all]
```

**Dashboard**: a Connectors panel with the tree on the left (all, each host, each space that has a set), the entries of the selected set with their state (`ready`, `idle`, `starting`, `failed`, `needs sign-in`, `off`), the tool count, the Agents reached now and the calls per Agent. Fields for credentials are write-only.

### 6.8 Sharing a connector one host already has

The owner's starting point: Claude Code has it, the others do not.

- `masp-adapter doctor` and the dashboard gain a read-only **inventory**: for each host, the names and kinds of the MCP entries found at user level. Values are never shown.
- **"Share with all Agents"** on an inventory row runs on the owner's machine through the installer: the command, arguments or URL are copied into a catalog entry at `all`; each `env` and header value is sent once to the write-only credential route and stored sealed; the host's own entry is left as it is.
- From that moment every Agent on every host can call it through MASP. The host that already had it keeps its native copy too (Q6 asks whether to offer removing the duplicate).
- **Not importable**: a claude.ai account connector (for example Slack or Gmail connected in a claude.ai account) is not in any local file. The owner registers that service's MCP URL in MASP once and signs in once (§6.6); then every host has it, Claude Code included.
- An entry that signs in with OAuth inside one host cannot have its token copied out. Import registers the URL and asks for one sign-in in MASP.

## 7. Native mode (optional, per connector)

A connector may additionally be written into the hosts' own configuration, for the cases the runtime path does not carry: resources, prompts, elicitation, or a host feature tied to a native entry. `--native` on `masp connector add`.

The mechanics are those of the first draft, kept short here: the installer's watcher resolves `all` and `host` sets to user-level entries and `space` sets to per-project entries, translates each definition to the host's format, writes only entries it owns (recorded by hash in `install/connectors.json`), reports `conflict` for a same-named entry it did not write and `modified` for one edited by hand, and removes only what it wrote.

| | Claude Code | Codex | OpenCode |
|---|---|---|---|
| User level | `~/.claude.json` `mcpServers` | `~/.codex/config.toml`, a managed block | `~/.config/opencode/opencode.jsonc` (`mcp.servers` on version 2, `mcp` on version 1) |
| Space level | `~/.claude.json` local scope | `.codex/config.toml` in the project | `.opencode/opencode.jsonc` in the project |
| Takes effect | New session or `/mcp` | App restart | New session |
| Credentials | `${NAME}` reference | by variable name only | `{env:NAME}` reference |

Native mode carries **the limits the owner rejected for the default path**: a Codex restart, a file in the project folder for space scope on Codex and OpenCode, one sign-in per host, variable names instead of vault values, and no rename of a forwarded variable on Codex. It is off unless asked for, and the dashboard marks a native connector with those limits.

## 8. Security

- **Who can add a connector.** Only the owner. No agent key reaches the connector routes.
- **MainSpace runs the command.** A stdio connector is a process started by MainSpace as the owner's user. `masp connector add` shows the exact command, arguments, scope and the number of Agents reached before the write. A command that does not pin a version (`npx pkg`, `@latest`, `uvx pkg` without `==`) needs `--allow-unpinned`.
- **No container.** Connectors are not sandboxed beyond a minimal environment and a chosen working directory. A malicious server can do what the owner's user can do, exactly as when a host launches it today. Docker can be used by registering `docker run …` as the command.
- **Tool poisoning and silent change.** MainSpace sees every connector's tool list, which the first draft could not. It stores a hash of tool names and descriptions per revision. When the list changes without a new revision, it writes `connector.tools_changed`, tells the owner, and (Q7) can hold the changed tools until the owner accepts them.
- **Text from a connector is data.** Tool descriptions and results come from a third party. `masp_tool_find` returns them inside a result, marked as data, never in the tool list or the context block, so a description cannot pose as an instruction of MASP. One connector's descriptions are never mixed into another's results.
- **No host permission prompt per tool.** A host sees one tool, `masp_tool_call`, where native configuration would show each tool and could ask for each. With standing permission, a destructive tool of a connector runs without a prompt. Controls: `tools.allow` / `tools.deny` per entry, and the scope tree. **Accepted risk for the owner to confirm (Q5)**; the alternative is a per-connector switch that makes its calls go through the host's permission prompt on hosts that support one.
- **Shared instances.** A `shared` instance serves every Agent with the same credential and the same server state. A server that keeps per-user state (a browser, a shell) must be `agent` or `space`; the definition's default follows the kind, and the dashboard warns for known stateful servers.
- **Confidentiality.** Arguments and results are not stored. They do pass through MainSpace's memory, which room content already does.
- **Availability.** Every common-tool call depends on MainSpace and, on Claude Code and Codex, the relay. An outage stops common tools on every host at once, where native entries would keep working. §13 lists the faults to close first.
- **Remote MainSpace.** Out of scope: connectors run on the MainSpace machine, so a remote MainSpace would run them remotely and `space` instances would have no project folder. This design is for the local, single-owner installation.

## 9. Part B — An Agent pulls a credential for its own use (outline, not approved)

Part A covers a credential used **by a connector**. Part B is for an API key an Agent needs in its own commands (a script, a CLI). The owner's direction: only an authorized Agent can pull it; MainSpace knows each Agent by the hash of its key.

**Grant tree**: the same tree with one more level, deny by default, narrowest wins:

```
all → host/<platform> → space/<key> → agent/<agent_id>
```

**Release, single use, value out of the conversation**:

1. The Agent calls `masp_secret_take {subspace_id: "common", name}`: the existing tool with a new reserved space name, so the tool list does not change again. MainSpace checks the caller's bound identity against the grant tree and returns a **ticket**: opaque, single use, valid 60 seconds, bound to that Agent and name. Not the value.
2. The Agent runs its command through the launcher: `masp-adapter run --ticket <t> --as STRIPE_KEY -- node script.js`. The launcher redeems the ticket once, sets the variable for the child process only and masks the value in its output.

A ticket used twice fails and is reported, which exposes interception (the response-wrapping property). Every release writes `credential.released` (Agent, platform, space, name, decision, time) in the same transaction, and a release that cannot be logged does not happen. Q8 asks whether a plain reveal into the conversation should exist for common credentials at all.

## 10. Alternatives considered

**A. Native entries in each host's configuration as the main path** (the first draft; ToolHive and Docker's model). Each host launches, names, defers and prompts for the tools itself, and MASP is not in the data path. Rejected as the default on the owner's requirement: Codex needs a restart, space scope needs project files on two hosts, each host signs in separately, and the credential sits in each host's reach. Kept as §7.

**B. Aggregating proxy with real tool names** (the `masp` MCP entry lists every connector's tools). No find step, but the `masp` tool list changes with the catalog, which rewrites every open conversation at the uncached price, and the relay's rule is never to announce a changed list. Rejected.

**C. A launcher process per connector per session** that fetches the definition and secrets from MainSpace. Runtime-capable only for hosts that reconnect, still a host entry per connector, and one extra process per connector per session. Rejected; `instance: agent` gives the same isolation where it is needed.

**D. A container per connector.** Best isolation; rejected as a requirement because MASP may not depend on a container engine (F-22).

## 11. Wire, data and documentation

- `@masp/shared`: `ConnectorDefinition`, `ConnectorScope`, the two tool schemas and descriptions, error codes, id helpers `con_`, `crd_`.
- MainSpace: `ConnectorService`, `ConnectorRuntime`, the routes of §6.2, schema v11 (five tables, additive, no data rewritten), dashboard panel, CLI `masp connector`.
- `@masp/adapter-core`: the context line and the MASP rules sentence in `renderContext`; the change notice.
- Adapters: the two tools in OpenCode's tool set and the relay catalog; relay concurrency for the two tools; the Claude Code hook's tool lists.
- `@kfhfardin/masp-adapter`: the inventory reader and `import` (and §7's watcher step, only if native mode is built).
- Core functions (unit-test targets): `ConnectorService.resolve` (the tree), `searchTools` (matching and limits), `planInstance` (which instance a call uses), `sealCredential`.
- Documents: `AGENTS.md` (scope, tool count 24, allowed mutations, id prefixes), package `AGENTS.md` files, `DEPLOY.md`, `README.md`, HLD Appendix A, LLD 08 §9 for the relay concurrency.
- **Cost**: two tool definitions are added to every request of every Agent, once. Their text is fixed. The context line is names only. Measured before and after with the LLD 11 counters (spike S2).

## 12. Tests (proposals; each needs the owner's approval before it is written)

Unit, no approval needed: `resolveConnectors.test.ts` (the table of §5, `off`, retired entries), `searchTools.test.ts`, `planInstance.test.ts`, `sealCredential.test.ts` (a ciphertext bound to its connector and slot).

Integration, status **pending**:

| Id | Exercises | Proves |
|---|---|---|
| I74 | Connector routes, credentials write-only, retire, owner-only access, ledger events | The catalog; an agent key is refused; no route returns a value |
| I75 (`adapters/`, all three harnesses) | A fake stdio MCP server registered at `all` **while sessions are open**; `masp_tool_find` then `masp_tool_call` from each | One registration works on every host with no restart |
| I76 (`adapters/`, all three) | `host` and `space` sets, `off` at a narrower level, a space override, a scope change between two calls | Each Agent gets exactly the tree's set, at call time |
| I77 | A stored credential reaches the fake server's environment; it appears in no result, list, log or ledger row | Injection; the model never sees the value |
| I78 | Instance modes, idle stop and restart, a crashing server, a result over the cap, parallel calls through the relay | The runtime's limits and recovery |
| M12 (manual) | Share an existing Claude Code connector; call it from an open Codex thread and an OpenCode session; sign in once to an OAuth connector | The owner's scenario end to end |

## 13. Spikes and prerequisites

| # | Question | Decides |
|---|---|---|
| S1 | Do models on each host reach a tool through `masp_tool_find` and `masp_tool_call` reliably from the context line alone, including under OpenCode 2 Code Mode | §6.1, §6.5 wording |
| S2 | Token cost of the two definitions and the context line per request, per host | §11 |
| S3 | Result content other than text (images) through the relay and through an OpenCode plugin tool | §6.1 return contract |
| S4 | The MCP SDK's OAuth client against two real remote servers from a background service on Windows (browser launch, loopback redirect, refresh) | §6.6 |
| S5 | A stdio server started by the MainSpace background service on Windows: `npx` and `uvx` resolution, the minimal environment, clean stop of the process tree | §6.3 |
| S6 | Concurrent calls through the relay and the Codex binding | §6.4 |
| S7 | Memory of MainSpace with five connectors running `shared` | §6.3 |

Prerequisites outside this design, because every common-tool call depends on them:

1. The relay keeps a stale session after MainSpace restarts and fails its first call (seen 2026-11-29 with no cancellation involved).
2. The installer's `install/state.json` write failed with `EPERM` on rename on 2026-11-27 and a resume then hung with MainSpace stopped.
3. The cancelled-call fix (#20) released and deployed.

## 14. Decisions for the owner

| # | Decision | Recommendation |
|---|---|---|
| Q1 | Delivery: MainSpace runs connectors and Agents call them through two fixed MASP tools (this revision), with native host entries only as an option | Yes |
| Q2 | Tree semantics: each level is a set, the narrowest level that holds a name wins, `off` hides an inherited connector | Yes, as §5 |
| Q3 | A fourth level `host+space` ("only Codex Agents in masp") | Not now |
| Q4 | Space matching: exact directory, or a directory and everything under it | Exact, as Box 2 defines a space |
| Q5 | Connector tools run with no host permission prompt per tool; control is the allow and deny lists and the tree | Accept, as with standing permission; revisit for destructive connectors |
| Q6 | After "Share with all", offer to remove the host's own duplicate entry | Offer, never automatic |
| Q7 | When a connector's tool descriptions change without the owner changing it: tell the owner only, or hold the changed tools until accepted | Hold |
| Q8 | Part B: may a common credential ever be revealed into a conversation, or only through a ticket and the launcher | Ticket only |
| Q9 | Build native mode (§7) at all in the first release | No; add when a connector needs it |
| Q10 | OAuth connectors in the first release, or keys and headers first | Keys and headers first, OAuth next |

## 15. Order of work

1. Prerequisites of §13; spikes S1 to S3 and S5.
2. `@masp/shared` types and tool schemas; `ConnectorService.resolve` and `searchTools` with unit tests.
3. Schema v11, catalog routes, sealed credentials, ledger events, `masp connector` CLI (I74).
4. `ConnectorRuntime`: stdio and http, instances, idle stop, limits (I77, I78).
5. The two tools on all three hosts, relay concurrency, context line, rules sentence, change notice (I75, I76).
6. Inventory and import; dashboard panel (M12).
7. OAuth sign-in (S4), then Part B after its review.

## 16. Sources

Gateways and distribution: MetaMCP (github.com/metatool-ai/metamcp, docs.metamcp.com), IBM ContextForge (github.com/IBM/mcp-context-forge), Docker MCP Gateway and Toolkit (github.com/docker/mcp-gateway, docs.docker.com/ai/mcp-catalog-and-toolkit, including Dynamic MCP), ToolHive (github.com/stacklok/toolhive, docs.stacklok.com/toolhive, including the vMCP optimizer), MCPHub (github.com/samanhappy/mcphub), MCPJungle (docs.mcpjungle.com), agentgateway (agentgateway.dev/docs), 1MCP (github.com/1mcp-app/agent, docs.1mcp.app), microsoft/mcp-gateway, sparfenyuk/mcp-proxy, Unla, mcp-router, Composio (docs.composio.dev).

Credentials: Claude Managed Agents vaults (platform.claude.com/docs/en/managed-agents/vaults), Infisical Agent Vault, OneCLI, CyberArk Secretless Broker, HashiCorp Vault (policies, response wrapping, audit, AppRole at developer.hashicorp.com/vault/docs), 1Password CLI secret references and service accounts, Doppler, GitHub Actions secrets, SOPS.

Host configuration (for §7 and import): Claude Code (code.claude.com/docs/en/mcp, /managed-mcp), Codex (the MCP and config reference pages reached from developers.openai.com/codex, and github.com/openai/codex source), OpenCode (opencode.ai/docs/mcp-servers, /config, /migrate-v1, and the repository source).

Protocol security: modelcontextprotocol.io/specification/2025-06-18/basic/security_best_practices and /authorization; advisories GHSA-7f8r-222p-6f5g and GHSA-6xpm-ggf7-wc3p; Invariant Labs on tool poisoning.

Unverified, carried into spikes: non-text results through an OpenCode plugin tool; Codex behaviour with parallel MCP calls to one server; whether Claude Code reads a config edit mid-session (native mode only).
