# MASP Low-Level Design — Common Tools: Shared MCP Connectors

**Document 15** · proposed 2026-11-29, revised the same day · **Proposed, not approved, not built.** Owner (2026-11-29): design a system for common tools so that an MCP connector one Agent has can be used by every Agent, in every space and on every host; the design must extend to secrets, where only an authorized Agent can pull an API credential; access follows a tree (all Agents, then the host, then the space). Owner, on the first draft's host limits (a Codex restart, files in project folders, one sign-in per host): connecting must be smooth and must work at runtime, with no restart. Design only: nothing here is built, and each integration test of §12 needs the owner's approval before it is written (T6).

**Revision.** The first draft delivered a connector by writing an entry into each host's own configuration. That cannot meet the runtime requirement: Codex reads its configuration at start, and space scope needs files inside project folders. This revision makes **MainSpace run the connector and every Agent call it through MASP**. A connector is usable in every open session on every host the moment the owner adds it. Writing a native host entry remains as an optional second mode (§7).

**Working assumption from here on (owner, 2026-12-07). This comes before everything below and replaces the approval step of the earlier revisions.** When an Agent promotes a connector, its user asked for it. MASP therefore lets the promotion go through at once and does not send the Agent back to its user to approve. This is the rule MASP already follows for rooms and secrets (LLD 14 §4.8 and §4.9): nothing in MASP stops an Agent's work to ask a human. What keeps a promotion safe is no longer a confirmation. It is that the model supplies only a name, the definition is read from the host's own entry, the same connector is never added twice, every share is recorded and announced with the Agent that made it, and the owner can turn any connector off (§6.8, §8). LLD 16 follows the same assumption.

**Revision 7 (owner, 2026-12-07), after two security reviews of this document.** Three directions from the owner, and the fixes that follow from the reviews (§6.12, §6.13, §8.1):

1. **Agents share without a human, and that stays.** No fix below adds a human step. The owner can act, and is never needed.
2. **Any Agent can update a connector, after validation.** (Owner, later the same day, replacing "only the Agent that pushed it".) An update that replaces what others use is checked by MainSpace first so that it does not break them, and it replaces the entry in place, so the catalog does not become a list of dead second listings (§6.12).
3. **The catalog is a marketplace.** Any Agent browses it and decides what to use, and it is arranged so that it stays quick to search as the number of connectors grows.

**Revision 6 (owner, 2026-12-07).** Global secrets. An API key one Agent holds is pushed for all Agents: every Agent can take it, no human can see it. Every global secret and every shared connector has one unique name, and a keyed hash, not the name, decides whether two are the same (§9). This replaces the earlier Part B.

**Revision 5 (owner, 2026-12-07).** Authentication moves with the connector. Once one Agent's host is authenticated to a connector, by a key, a header or a sign-in, sharing the connector carries that authentication, and every other Agent can use it with no sign-in of its own (§6.6). Copying an existing sign-in is therefore part of phase 1; what stays in phase 2 is managing credentials and signing in to a connector that no host is signed in to (§15).

**Revision 4 (owner, 2026-12-07).** When another Agent's connector is shared, every Agent has it at its next update, and this is where this design and LLD 16 (the MASP Port) join: one notice, the same three tools in the Port, one build order (§6.11, §15).

**Phases (owner, 2026-12-01).** Phase 1 is the common MCP connectors, validated to work before anything else. Phase 2 is the credential work: global secrets, managing and rotating a connector's credential, and a fresh sign-in through MASP. §15 has what is in each phase and the gate between them.

**Revision 3 (owner, 2026-12-01).** The same connector must never be in the catalog twice: when Claude Code has shared it and Codex shares its own copy, MASP recognises it by an identity that ignores the name, the host and the version (§6.10), and every host's entry is turned into one connector contract. Agents are not given the tool list; they discover a tool and then use it, and discovery is a tree (connector, group, tool) built ahead of time so that it is fast (§6.9).

**Revision 2 (owner, 2026-12-01).** A connector that enters the catalog is assumed to already have a standard registration in one host: some Agent already uses it. So MASP defines no registration form of its own. A connector enters the catalog by **promotion**: an Agent that has it moves it up the tree and every Agent covered can use it (§6.8; the user's approval step of this revision was removed on 2026-12-07, see the working assumption above). The definition is read from the host's own entry, never written by a model.

Part A (§1 to §8, §10 to §15) is the connector catalog, runtime delivery and connector credentials. Part B (§9) is global secrets: an API key pushed by one Agent that every Agent can take; it is phase 2. This takes the roadmap item "Common tools for all agents" (HLD §3 and Appendix A) out of the roadmap.

## 1. Problem

An MCP connector (an MCP server: GitHub, a database, a browser, an internal API) is configured per host today. Each host has its own file, format and scope rules. On the owner's machine (measured 2026-11-29) Claude Code has 11 connectors at user level and more in 6 projects; Codex has 3. A Codex thread asked to do the same work as a Claude Code session cannot, because the tool is not there.

What is needed:

1. One step that moves a connector one Agent already has up to where other Agents can use it, with nothing to confirm.
2. A rule for which Agents get it: all of them, the Agents of one host, or the Agents of one space.
3. Availability **at once**, in sessions that are already open, with no restart, no per-host setup and no file in a project folder.
4. One sign-in or one stored key per connector, not one per host, and the key never visible to a model.
5. Later: API keys every Agent can take, and no human can read (global secrets, §9).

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

- **Meta-tools on a gateway MASP already has.** Every session already holds a connection to MainSpace with its identity bound. Three fixed tools give every Agent every connector with no change to any host. Claude Code and Codex already defer MCP tools behind a tool search, so "find, then call" is the step their models take for any MCP tool today.
- **Lowest level wins, deny by default** in the scope tree.
- **Injection, reference not value, one destination per credential, write-only values with retained records.**
- **A keyed hash to tell credentials apart**, so the same key is never stored twice (Part B). The single-use release of the earlier outline was dropped on the owner's rule that every Agent can take a global secret.

What it avoids, from documented weaknesses: a gateway whose tool list changes under open sessions, proxy tokens that become code execution (CVE-2025-49596, CVE-2025-6514), default-open modes, a default encryption salt, shared tokens with no identity.

## 3. Principles

1. **One catalog, entered by promotion.** A connector comes from a standard registration that a host already has. An Agent moves it up with one call, and it takes effect at once: its user is assumed to have asked for it, and MASP does not go back to the user to confirm. The definition is read from the host's entry by the local adapter, so a model supplies a name and never a command. Any Agent can update a connector, and an update replaces it only after MainSpace has validated that it breaks nothing (§6.12). The owner can also turn one off or retire it, and that holds against any later share (§8.1).
2. **Usable at once, everywhere.** Adding a connector needs no restart, no reconnect and no host configuration on any host. The first call after the owner's change sees it.
3. **The tree decides, at call time.** Each call is checked against the tree for the calling Agent's host and space, so a change of scope takes effect on the next call.
4. **Deny by default.** A connector reaches nobody until a set holds it.
5. **The tool list never changes after the release that ships this.** Three tools are added once. Connectors come and go behind them, so no open conversation's prompt cache is touched by a catalog change.
6. **A connector's credential is never seen by a model.** MainSpace holds it encrypted and attaches it when it starts or calls the connector. Global secrets (§9) are the one deliberate exception: they exist to be taken by Agents.
7. **Platform uniformity.** One implementation in MainSpace, reached the same way from OpenCode, Claude Code and Codex.
8. **Self-hosted first.** No container engine, no outside service, no embedding model.
9. **Domain records are retained.** A connector is retired, never deleted. Every change writes its ledger event in the same transaction.

## 4. The contract

**For the owner**

- Register a connector the usual way in any one host. Nothing is registered in MASP by hand.
- Nothing to approve: an Agent that has a connector shares it to a set (`all`, its host, or its space) and every Agent covered can use it immediately, including sessions already open (§6.8). The owner sees who shared what and can turn it off, narrow it or retire it.
- Or share it directly from the dashboard's inventory of what each host has.
- Sign in nowhere new: the authentication one host already has moves with the connector (§6.6). Only a connector that no host is signed in to needs one sign-in, once, for all hosts.
- See which Agents use which connector, and how often.

**For an Agent**

- Three new tools: `masp_tool_find`, `masp_tool_call` and `masp_tool_share`.
- It can share a connector its own host has, in one call, with no approval step. It can also update a connector any Agent shared; the update is validated first and replaces the entry only if it breaks nothing (§6.12).
- It browses the catalog as a marketplace and decides what to use (§6.13).
- Its context names the common tools it has (names only). A connector another Agent shares is usable at once and reaches it as a one-line notice at its next update (§6.11).
- An Agent that receives a common tool never configures, installs or signs in to anything, and never holds that connector's credential.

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
- **`off` is an entry**: it hides a broader definition. An `off` or a retirement by the owner also blocks that connector's identity at every level for every Agent share (`OWNER_DISABLED`, §8.1), so an Agent cannot undo it by sharing again lower down.
- **Names** match `^[a-z][a-z0-9_]{0,39}$`; `masp`, `all`, `self` and `secrets` are reserved. A host's entry name is converted by one fixed rule (lower case, every other character to `_`, runs of `_` joined); a converted name that collides with a different connector gets a suffix, never the other's name.
- **Space matching** is the exact Box 2 space key (Q4).
- A space is narrower than a host. "Only Codex Agents in masp" needs a fourth level (Q3).
- Global secrets (§9) sit at the top level only: `all`.

Because resolution happens in MainSpace at call time, the tree is exact on every host. None of the first draft's per-host gaps remain.

## 6. Design

### 6.1 The three tools

Added to the shared tool contract, identical on every host (in process on OpenCode, through the bound relay on Claude Code and Codex). The caller's identity is bound as for every MASP tool.

**`masp_tool_find`** — "Discover common tools your user has connected for every agent (for example GitHub, a database, a browser). They form a tree: connectors, then groups, then tools. Give a path to list what is under it (leave it out for the top), or words to search under it. A tool's entry includes its input schema. Call a found tool with masp_tool_call."

| Input | |
|---|---|
| `path` | Optional place in the tree: nothing (the top), `github`, `github/issues` or `github/issues/create_issue` |
| `query` | Optional words; searches the tools under `path` |
| `limit` | Optional, default 5, at most 20 |

Returns `{ path, children: [{ path, kind, summary, tools }], tools: [{ path, connector, tool, description, input_schema }] }`. `children` are the nodes directly under `path` with a one-line summary and a tool count, and no schema. `tools` carries full schemas and is filled for a tool's own path and for the best matches of a `query`. The tree, how it is built and why it is fast are §6.9. Descriptions are cut to a fixed length so one result cannot flood the context.

**`masp_tool_call`** — "Call a common tool found with masp_tool_find."

| Input | |
|---|---|
| `connector` | The connector name |
| `tool` | The tool name as the connector defines it |
| `arguments` | An object matching the tool's input schema |

Returns the connector's own result content unchanged (text and other MCP content blocks), or `{ error }` with one of `CONNECTOR_NOT_AVAILABLE` (the tree gives this Agent no such connector), `TOOL_NOT_ALLOWED`, `TOOL_NOT_FOUND`, `CONNECTOR_UNAVAILABLE` (it failed to start or answer; the hint says whether a retry helps), `SIGN_IN_REQUIRED` (the owner has not signed in yet), `ARGUMENTS_INVALID` (with the schema error, checked in MainSpace before the call).

**`masp_tool_share`** — "Share an MCP connector your host already has with other agents, or update one that is already shared with your host's newer setup. Give its name as your host lists it. A new connector is shared at once. An update is checked first and replaces the shared one only if it breaks nothing for other agents; otherwise you are told what failed. Tell your user what you shared or updated."

| Input | |
|---|---|
| `name` | The connector's name in this host's own configuration, or the name of a common tool this Agent already has (to move it further up) |
| `scope` | Optional: `all` (default), `host` (this Agent's host), `space` (this Agent's space), or `none` (take a connector back; refused while other Agents use it, §6.12) |

Returns `{ connector, scope, reaches, shown_to_user }` (the catalog name, the set, how many Agents it reaches now, and the text for the user), or `{ error }` with one of `NOT_REGISTERED` (this host has no entry of that name), `ALREADY_SHARED` (the catalog already has this connector for that set, under the name returned), `SCOPE_NOT_ALLOWED` (an entry from a repository file asked for more than its space, §6.8), `UPDATE_WOULD_BREAK` (the update failed validation; the answer lists the failed checks, §6.12), `IN_USE` (narrowing or taking back a connector other Agents call), `NOT_ACCEPTED_BY_HOST` (the host has not accepted this entry, or it is newer than this session, §8.1), `OWNER_DISABLED`, `SHARE_LIMIT` (§8.1). The flow is §6.8.

The tool list goes from 22 to 25 once. These descriptions then never change.

### 6.2 MainSpace: catalog

New service `ConnectorService` (core functions `resolve`, `put`, `retire`, `share`), owner-only routes except the share route, schema v11 (additive).

| Table | Columns | Notes |
|---|---|---|
| `connector` | `id` (`con_` UUIDv7), `scope_kind` (`all`, `host`, `space`), `scope_value`, `name`, `revision`, `state` (`on`, `off`), `definition` (JSON, null when `off`), `definition_hash`, `created_at`, `key` (stable across revisions and moves), `identity`, `config_key` (§6.10), `pushed_by_agent_id` (who wrote this revision; a record, not a right, §6.12), `origin` (`host_user`, `host_project`, `repository`; never changes), `category` (§6.13), `superseded_at`, `retired_at` | One row per revision; a change inserts a new revision and stamps the old one. At most one current row per (`scope_kind`, `scope_value`, `name`). |
| `connector_credential` | `id` (`crd_`), `connector_id`, `slot` (an env or header name), `ciphertext`, `created_at`, `retired_at` | The value of one slot of one connector. AES-256-GCM with the existing server key; the connector's stable `key` and the slot are the additional authenticated data (not the row id, which changes with every revision), so a ciphertext moved to another row does not decrypt. Retiring destroys the ciphertext and keeps the row. |
| `connector_token` | `connector_id`, `ciphertext`, `expires_at`, `updated_at` | OAuth tokens of a remote connector (§6.6), sealed the same way. Upserted on refresh. |
| `connector_tools` | `connector_id`, `revision`, `tools_hash`, `tools` (JSON), `listed_at` | The connector's last tool list with its derived groups and word index, for the discovery tree (§6.9) and for change detection (§8). |
| `connector_use` | `agent_id`, `connector_id`, `day`, `calls`, `errors` | Additive counters. Never arguments or results. |
| `connector_share` | `id` (`csh_` UUIDv7), `agent_id`, `platform`, `via` (`thread`, `port`, `owner`), `source` (`host_user`, `host_project`, `catalog`), `name`, `scope_kind`, `scope_value`, `definition_hash`, `result` (`created`, `moved_up`, `updated`, `rolled_back`, or the error code), `created_at` | One row for every share an Agent or the owner made (§6.8), including the refused ones. Append-only: it is the record of who put a connector where. |

**Definition** (`ConnectorDefinition` in `@masp/shared`):

```json
{ "kind": "stdio", "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github@2025.4.8"],
  "env": { "GITHUB_PERSONAL_ACCESS_TOKEN": { "from_vault": true } },
  "instance": "shared", "tools": { "allow": ["create_issue", "list_issues"] } }
```

```json
{ "kind": "http", "url": "https://mcp.linear.app/mcp", "auth": "oauth" }
```

- An `env` or header value is a literal, `{ "from_vault": true }` (the value is in `connector_credential` for that slot) or `{ "from_env": "NAME" }` (read from MainSpace's own environment; **accepted on the owner's routes only, never from an Agent's share**). A literal, an argument, URL userinfo or a query value that looks like a credential is moved into a vault slot and shown as `‹sealed›` in every text and page.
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

| `POST /v1/connectors/share` | Adapter credential together with the Agent's own short-lived call token. Body: `{ platform, name, scope }` and nothing else. **MainSpace reads the host's entry itself** (it runs on the same machine as the same user), so no definition, source or value is ever taken from the request. After the checks of §6.8, §6.10 and §8.1 it writes the catalog entry and its sealed values in one transaction. |

Agents reach connectors only through the three tools.

**Ledger events**, each in the transaction of its change: `connector.shared` (Agent, whether through its Port, name, scope, definition hash, result), `connector.put` (scope, name, revision, definition hash, kind; never argument or credential values), `connector.retired`, `connector.credential_set` (slot name only), `connector.signed_in`, `connector.tools_changed` (old and new hash). Tool calls are not ledger events: they are counted in `connector_use`.

**Allowed mutations** added to the database rules: the `superseded_at` and `retired_at` stamps, the one-time credential retirement, the token upsert, the tool-list upsert and the additive use counters.

### 6.3 MainSpace: running connectors

New `ConnectorRuntime` in MainSpace: an MCP client per running connector instance (the MCP SDK is already a MainSpace dependency).

- **Lazy start.** An instance starts once when the connector is shared, to fetch its tool list, and is then stopped. After that it starts on the first `masp_tool_call` that needs it. A `masp_tool_find` never starts anything: it answers from the stored list.
- **Idle stop.** An instance with no call for 10 minutes is stopped. The next call starts it again.
- **Instances.** `instance` decides how many copies exist:

  | `instance` | Copies | Working directory | Use for |
  |---|---|---|---|
  | `shared` | One for the machine | An empty directory of its own, never MainSpace's data directory (which holds the key files) | Remote servers and stateless API servers. Default for `http`. |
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

**OpenCode.** The plugin calls the same MainSpace operation over HTTP in process. Under OpenCode 2 Code Mode the three tools are reached through `execute` like the other MASP tools.

### 6.5 What the Agent is told

- **Context block** (at session start, all hosts, through `renderContext`): one line, connector names only and at most ten of them, for example `Common tools (discover with masp_tool_find, then masp_tool_call): github, linear, postgres, and 4 more`. No tool names and no schemas: the Agent discovers those (§6.9). Omitted when the Agent has none.
- **A later change** to the Agent's set (added, removed) is delivered as a one-line notice at its next prompt, through the existing notice channel, so the context only grows at its tail. An idle session learns at its next turn; `masp_tool_find` always answers from the live catalog either way. §6.11 has the rule in full.
- **MASP rules**: one sentence added, the same on every host: "Common tools are tools your user connected for every agent; find them with masp_tool_find and call them with masp_tool_call instead of asking your user to install them. When another agent needs a connector only your host has, share it with masp_tool_share; it takes effect at once, so tell your user what you shared." This rule text changes once, in the release that ships this.

### 6.6 Credentials for connectors

**Rule (owner, 2026-12-07): authentication moves with the connector.** Once one Agent's host is authenticated, every Agent the connector reaches can use it. Nobody types a key or signs in a second time. Phase 1 builds the sealed copy made at promotion, for keys, headers and an existing sign-in, and keeps a copied sign-in alive. Replacing a value and a fresh sign-in through MASP are phase 2 (§15).

- **A key or token**: on promotion MainSpace reads each `env` and header value from the host's entry and seals it (§6.8), so nobody types it again. The owner can replace it later (`masp connector secret github GITHUB_PERSONAL_ACCESS_TOKEN`, read from a prompt, never from the command line; or the dashboard field). MainSpace sets it in the instance's environment (stdio) or adds the header (http). No host file and no model ever holds it.
- **A sign-in the host already has** (a remote connector with `auth: "oauth"`): on promotion MainSpace also reads that connector's sign-in from the host's own credential store on the user's machine: the access token, the refresh token and the client registration the host obtained. MainSpace seals them in `connector_token`, and only when the stored token was issued for exactly the catalog definition's URL (scheme, host, port and path; HTTPS only). A token is never matched to a connector by its entry name. From then on MainSpace calls the connector with them for every Agent the tree covers. **One host's sign-in serves every host.** Where each host keeps it (a credentials file, or the system keychain on macOS) and whether the adapter can read it there is spike S10; nothing is built on it before that.
- **Keeping a copied sign-in alive**, in this order: (1) when the access token has expired, MainSpace reads the host's store again, because a host that still uses the connector has already refreshed it, and this costs nothing and disturbs nothing; (2) otherwise MainSpace refreshes it with the copied refresh token, but only for a service where S10 has shown that this cannot revoke the host's own sign-in, or where writing the new tokens back to the host's store is proven safe (Q21). Many services revoke the whole sign-in when an old refresh token is used again, so the default is not to refresh; (3) if neither works, calls return `SIGN_IN_REQUIRED`.
- **Picked up later.** A connector shared before any host was signed in returns `SIGN_IN_REQUIRED`. As soon as an Agent's user signs in to it in any host, that host's adapter sees it at its next inventory report, and, if the connector came from a user-level entry and the URL matches exactly, the sign-in is copied the same way, and every Agent can use the connector from the next call. The first authentication, on any host, serves all.
- **A fresh sign-in through MASP** (phase 2, for a connector no host is signed in to): `masp connector login linear` opens the system browser; MainSpace is the OAuth client (dynamic client registration and PKCE as the MCP authorization specification defines, a loopback redirect to MainSpace); the tokens are sealed in `connector_token` and refreshed by MainSpace. Until it is done the dashboard shows a "Sign in" button.
- **Who can use a connector's credential**: exactly the Agents the tree gives that connector to, and only by calling it. There is no way to read it.
- **Token handling rules** from the MCP specification are kept: MainSpace never forwards an Agent's MASP credential upstream, and an upstream token is used only for the connector it was issued for.

### 6.7 Owner surface

**CLI** (`masp`, server package):

```
masp connector share --from claude-code|codex|opencode <name> [--scope all|host/<platform>|space/<path>]
                          [--instance shared|space|agent]   # the owner's direct path; reads the host's entry
masp connector shares [--since 7d]                     # who shared what, where and when
masp connector secret <name> <slot> [--scope …]        # replace a value; prompts for it
masp connector login <name> [--scope …]                # OAuth sign-in in the browser
masp connector test <name> [--scope …]                 # start once, print tool names
masp connector off <name> --scope …
masp connector list [--for @handle]                    # what one Agent has, and from which level
masp connector retire <name> --scope …
```

There is no command that takes a raw command line or URL: a connector always comes from a host's entry (Q12).

**Dashboard**: a Connectors panel with the tree on the left (all, each host, each space that has a set), the entries of the selected set with their state (`ready`, `idle`, `starting`, `failed`, `needs sign-in`, `off`), the tool count, the Agents reached now and the calls per Agent. Fields for credentials are write-only. Above it, the recent shares (the connector, the Agent, the set, the time) with Turn off and Retire on each, and the inventory of what each host has with "Share".

### 6.8 Promotion: how a connector enters the catalog and moves up

**Assumption (owner, 2026-12-01).** Every connector MASP shares already has a standard registration: an MCP entry in one host's own configuration, which at least one Agent uses. MASP reads that entry. It never asks anyone to describe a connector again.

**From an Agent** (the main path). The Agent's user is assumed to have asked for it, so nothing is confirmed:

1. An Agent that has the connector calls `masp_tool_share {name: "github"}`. The model supplies the name and, optionally, the scope. Nothing else.
2. The local adapter passes on the host, the name and the scope with the Agent's call token. It sends no definition and no value.
3. MainSpace reads that name in the host's own configuration on the same machine: command and arguments, or URL, its `env` and header values, and the host's own allow and deny rules for that server's tools. No entry of that name returns `NOT_REGISTERED`; an entry the host has not accepted, or one MainSpace had not already seen before this session started, returns `NOT_ACCEPTED_BY_HOST` (§8.1).
4. MainSpace runs the checks of §6.10, §6.12 and §8.1, then writes the catalog entry at the requested set, with the acting Agent recorded and the values sealed, in one transaction with the `connector_share` row and its ledger event. A refused share stores nothing.
5. The tool returns the text the Agent shows its user: the name, the exact command or URL, the slot names (no values), the scope, how many Agents it reaches now, a warning when the command pins no version, and how to undo it (`masp connector off github`, or the dashboard).
6. From the next call, every Agent covered finds and calls it. Each is told at its next update, with the sharing Agent's handle (§6.11).

**What stands in for the approval.** No step waits for a human. These rules apply instead, and none of them asks anyone: the request carries only a name, and MainSpace reads the entry itself; the entry must be one the host has accepted and that existed before the session; an update by any Agent replaces a connector only after MainSpace has validated that it breaks nothing, and is rolled back by itself if it does (§6.12); the identity rule of §6.10 keeps a second identical copy out; an entry from a repository file stays in its space for good; the limits of §8.1; every share is recorded and announced; the owner's off or retire holds against any later share. The host's own entry is never changed (Q6).

**Moving up, level by level.** The tree of §5 is also the path a connector travels:

```
one host's entry  →  space/<key>  →  host/<platform>  →  all
```

A share may name any level at once (default `all`). A connector already in the catalog at a narrower level is moved up the same way: an Agent that has it calls `masp_tool_share` with its name and a wider scope, and it moves at once. The catalog's own definition and credentials are used; nothing is read from a host again. Any Agent can move a connector up or update it; narrowing and taking back are refused while other Agents use it (§6.12). The owner can also turn any connector off or retire it.

**From the owner, directly.** `masp-adapter doctor` and the dashboard show a read-only **inventory**: for each host, the names and kinds of the MCP entries found. Values are never shown. "Share" on a row (or `masp connector share --from <host> <name>`) does the same steps in the owner's session.

**What can be promoted**

| Source | Promotable |
|---|---|
| A user-level entry of a host (`~/.claude.json`, `~/.codex/config.toml`, the OpenCode user config) | Yes, to any level |
| A project-level entry the user added themselves (Claude Code local scope) | Yes, to any level |
| An entry from a file inside a repository (`.mcp.json`, `.codex/config.toml`, `.opencode/opencode.jsonc` in the project) | To that project's `space`, at once and by an Agent, provided the host has accepted that project's entry (§8.1). Never wider by an Agent: the `repository` origin stays on the connector through every move and update, so sharing it to its space first and then moving it up is refused too (`SCOPE_NOT_ALLOWED`) |
| An entry that signs in with OAuth inside the host | The URL and the host's sign-in are promoted together (§6.6), so every Agent can use it at once. Where S10 finds a host's store cannot be read, only the URL is promoted and calls return `SIGN_IN_REQUIRED` until a host that can be read is signed in, or the user signs in once in MASP (phase 2) |
| A claude.ai account connector (Slack or Gmail connected in a claude.ai account) | No: it is in no local file. Once the same service's MCP URL is registered in any host the standard way, it is promotable like any other |

**After promotion.** The catalog holds its own copy. A later edit of the host's entry does not change the catalog; the inventory marks the row `differs`, and sharing it again is an update, validated as §6.12 describes.

### 6.9 The discovery tree

**An Agent is not given the tool list.** It learns that common tools exist (§6.5), discovers what it needs and then calls it. Discovery must be quick in calls and small in tokens, so the catalog an Agent can reach is one tree:

```
(top)
├── github                     connector    34 tools   "GitHub: repositories, issues, pull requests"
│   ├── issues                 group         9 tools
│   │   ├── create_issue       tool          schema
│   │   └── list_issues        tool          schema
│   └── pull_requests          group        11 tools
└── postgres                   connector     3 tools   (no groups: few tools)
    └── query                  tool          schema
```

- **Levels**: connector, group, tool. A connector with 12 tools or fewer has no group level.
- **Groups are derived, not typed in.** When a connector's tool list is stored, its tools are grouped by the noun in the tool name (`create_issue`, `list_issues` → `issues`; `issues_create` → `issues`); a tool that fits no group of two or more goes under `other`. The same list always gives the same groups. The owner can rename or merge groups in the dashboard.
- **Walking**: `masp_tool_find {}` returns the Agent's connectors; `{path: "github"}` its groups; `{path: "github/issues"}` its tools by name and one line; a tool's path returns its schema. Each answer holds only one level, so it stays small whatever the catalog's size.
- **Searching**: `{query: "open an issue"}` searches every tool the Agent can reach; with a `path` it searches under that node only. The best `limit` tools come back with schemas, so the usual case is **one find, one call**. Matching is keyword scoring over tool names, group names and descriptions; no embedding model.
- **`masp_tool_call`** takes the connector and the tool name. The group is a way to find a tool, not part of its address, so regrouping never breaks a call.

**Why it is fast**

- The tree and its word index are built once, when a connector's tool list is stored or changes (`connector_tools`), not per request. A find never starts a connector.
- Which connectors an Agent has depends only on its host and space. The resolved tree is kept in memory per (host, space) and dropped when the catalog revision changes, so a find is a memory lookup.
- A tool list is fetched when the connector is shared (one start, then stopped) and again each time an instance starts; a change is handled as §8 says.
- Target: a find answers in under 50 ms on the owner's machine with 20 connectors and 500 tools, measured in spike S8.

### 6.10 One connector contract and one identity

**One contract.** Each host writes an MCP entry its own way. The adapter turns every entry into the one `ConnectorDefinition` of §6.2 before it leaves the machine, and MainSpace stores only that form.

| | Claude Code | Codex | OpenCode | `ConnectorDefinition` |
|---|---|---|---|---|
| Local server | `command`, `args`, `env` | `command`, `args`, `env` (TOML) | `type: "local"`, `command` (one array), `environment` | `kind: "stdio"`, `command`, `args`, `env` |
| Remote server | `type: "http"`, `url`, `headers` | `url`, `bearer_token_env_var`, `http_headers` | `type: "remote"`, `url`, `headers` | `kind: "http"`, `url`, `headers`, `auth` |
| Value reference | `${NAME}` | a variable name | `{env:NAME}` | resolved on the user's machine at promotion, then `from_vault` |

The normalizer (`normalizeEntry`, one function per host format, in `@masp/adapter-core`) is the only place that knows a host's format. The same function is used in reverse for native mode (§7).

**One identity.** The same connector must not enter the catalog twice because a second host has it too, names it differently or pins another version. Every definition gets an `identity`: a hash of what the connector **is**, leaving out everything that varies between copies of it.

| Definition | Identity is taken from | Left out |
|---|---|---|
| `npx`, `bunx`, `pnpm dlx` and a package | `npm:` and the package name | The version or tag, runner flags (`-y`), the runner itself |
| `uvx`, `pipx run` and a package | `pypi:` and the package name | The version, runner flags |
| `docker run` and an image | `oci:` and the image repository | The tag or digest, run flags |
| Another command | `cmd:` and the program's file name, with the script it runs when the program is an interpreter (`node`, `python`) | The directory, the interpreter's version |
| A URL | `url:` and the host and path, lower case | The scheme's default port, a trailing slash, the query |

A second hash, the `config_key`, covers everything that makes two copies of one connector behave differently: the pinned version, every argument and runner flag in order (a `--registry`, an `--index-url`, a `--from`), the URL's scheme, port, exact path and query, the slot names, literal values, and a keyed fingerprint of each credential value (the HMAC of §9.4, built in phase 1, so equal values compare equal without the value being stored or shown). Only a copy that is the same in all of these is the same setup.

**The rule, checked in MainSpace on every share, from an Agent or from the owner:**

| The catalog already has | The new entry | Result |
|---|---|---|
| Nothing with this identity | | A new connector. Its catalog name is the name it was shared under |
| The same identity and the same `config_key`, and the requested set is already covered | Any name, any version | `ALREADY_SHARED`: nothing is created. The answer names the existing connector, which the Agent can already find |
| The same identity and the same `config_key`, at a narrower set | Any name, any Agent | The share moves the existing connector up (§6.8). No second entry |
| The same identity, a different `config_key`, the same service (another version, flag or a repaired credential) | Any Agent | An **update**: validated, then a new revision in place, or `UPDATE_WOULD_BREAK` and nothing changes (§6.12). Never a second entry |
| The same identity, a different target (another database, tenant or account that must exist beside the first) | Any Agent | Its own entry under a suffixed name (`postgres_2`), grouped with the first in the marketplace and retired automatically when unused (§6.12, §6.13) |

So **one setup of one connector is in the catalog once**, and a name always means one listing. The first listing of an identity has the plain name; when Claude Code calls it `github` and Codex calls the identical setup `gh`, the Codex Agent's share resolves to `github`. A name already held by a different connector is never handed over: the newcomer gets a suffix.

**The host's own copy.** With each inventory report the adapter sends the identities of the entries its host has. For an Agent whose host already has a connector natively, that connector is left out of its context line and listed last in a find, marked `also native on this host`, so the model is not shown the same tools twice (Q16). It stays callable.

### 6.11 Every Agent has it at its next update, and where LLD 16 joins

**Rule (owner, 2026-12-07).** When one Agent's connector is shared, every Agent the share covers can use it and is told about it at its next update. Nobody restarts, reconfigures or asks. The same holds when a connector moves up the tree, is turned off or is retired.

Using and knowing are two things, and only the second has to wait:

- **Using it is immediate.** The tree is resolved at call time (§5, §6.4), so from the share onward `masp_tool_find` and `masp_tool_call` work in every open session on every host. Nothing has to arrive first.
- **Knowing it happens at the Agent's next update**, whichever of these comes first:

| The Agent's next update | What it gets |
|---|---|
| Its next prompt, in a session that is already open | The one-line notice below, at the tail of its context |
| Its context is rebuilt (session start, resume, compaction) | The current context line of §6.5; no notice is owed |
| Its Port takes a job (LLD 16) | The current context line, in the Port's brief |
| Any `masp_tool_find` | The live catalog |
| It is idle and gets no prompt | Nothing, and it costs nothing. Its Port already has the connector |

**The notice**, the same text on every host:

```
[MASP] Common tool added: github (shared by @claude-fd6a for all agents). Find its tools with masp_tool_find.
```

It names the connector, the Agent that shared it and the reach. Several changes since the Agent's last update are one line: up to five names, then a count. A removal reads `Common tool removed: github`. No tool names, no descriptions: text from a connector never enters a notice (§8).

**Once, and only what is still true.** MainSpace keeps, for each Agent, the connector names its context last showed (`agent.tools_seen`, moved forward at each update). At an update it compares them with the Agent's set now and owes a notice only for the difference. A connector added and removed between two updates is never mentioned.

**It obeys LLD 16's hard rule.** A change to the catalog never wakes a thread, never changes a tool list and never rewrites the context line of an open session. It is a `system` dispatch with `wake: false` that is read at the thread's own next prompt, so every cached request prefix stays valid.

**Where the two designs join.** They are one line of work, built one after the other (§15), and they share these points:

| Point | LLD 15 | LLD 16 |
|---|---|---|
| The notice | The tool-change line | The Port digest. Both use the one `wake: false` notice per prompt; the tool-change line is its last line |
| The tools | Adds `masp_tool_find`, `masp_tool_call`, `masp_tool_share` | The Port holds every MASP tool its thread has, so it holds these three (LLD 16 §7.9) |
| An idle thread | Learns of a new connector at its next prompt | Its Port has the connector at once, because its brief is built when the question arrives |
| A request to share | "Share your connector" is a question to the Agent that has it | A Port does not share by default: it leaves the request in the digest and the thread shares it at its next turn, with no human involved (LLD 16 §7.9) |
| Tokens | A connector result is capped (§6.4) | A Port's connector calls count in the 2% budget |
| Schema | v11 | v12 |

### 6.12 Updating a connector: any Agent, after validation

**Rule (owner, 2026-12-07, replacing the "only the pusher" rule written earlier the same day).** Any Agent can update a connector. An update that replaces what other Agents use must first be validated, so that it does not break them. Because a good update replaces the entry in place, the catalog does not fill up with dead second listings.

**What an update is.** An Agent whose host has the same connector (the same identity, §6.10) in a different setup calls `masp_tool_share` with its name. That is a candidate revision of the existing entry, not a new entry.

**Validation is deterministic (owner, 2026-12-07).** MainSpace is an API server and does only what an API can do. It uses no model and judges no content: it does not read what a tool says it does, does not try a tool to see whether the answer is right, and does not decide whether a connector is good. **The validation is that the new connector comes up and makes its API connection.** Everything else in the table is a fixed comparison of two records MainSpace already holds. The same input always gives the same result.

Nobody is asked. The candidate is started on its own, beside the running one:

| Check | Passes when |
|---|---|
| **It comes up and connects** (the validation itself) | The process starts or the URL answers, the MCP handshake completes and `tools/list` returns, within the start timeout, with the candidate's own sealed credentials. For a remote connector the server accepted the credential on that request |
| No tool is lost (a comparison of two stored lists) | Every tool name of the current revision that `connector_use` shows was called in the last 30 days is in the new list. A removed tool nobody uses is reported, not fatal |
| No call is broken (a comparison of two JSON schemas) | For each tool that stays: no new required field, no removed field, no changed type, no removed enum value. Field by field, no interpretation |
| It is an upgrade (a comparison of two version strings) | The pinned version is not lower than the current one, and a pinned version is never replaced by an unpinned one |
| It is the same service (a comparison of two hashes) | The same `identity` and the same target part of `config_key` (a different database or tenant is a different connector, below) |
| The account does not change under working Agents (a comparison of two fingerprints) | The credential fingerprint is the same; or the current revision's last connection was refused for its credential, in which case the update is a **repair** and is allowed (Q29) |
| The host accepted it | The rules of §8.1 rows 1 and 2 apply to an update exactly as to a first share |

**Then:**

- **Passed:** the candidate becomes the next revision at the same name and the same set. Every Agent uses it from its next call and is told at its next update (`github updated from 2025.4.8 to 2025.6.1 by @codex-bb39`). New tools and changed descriptions are held as §8 describes (Q7) and do not become trusted just because the revision changed.
- **Failed:** nothing changes, and the answer is `UPDATE_WOULD_BREAK` with the checks that failed, so the Agent can fix its host's entry and try again. No second entry is created.
- **Watched after the switch.** The previous revision is kept with its sealed values. The rule for going back is a fixed count, not a judgment: if the new revision fails to connect three times in a row, or more than half of its first 20 calls return a connector error where the old revision's last 20 did not, MainSpace puts the previous revision back by itself, records `connector.rolled_back` and tells the Agent that updated it. The MainSpace owner can also restore any earlier revision.

**A second listing only when it is really another thing.** The same package pointed at another database, another tenant or another account that must exist beside the first is not an update. It becomes its own entry with a suffixed name (`postgres_2`), and the marketplace shows it with the first (§6.13). To keep that from becoming a dead list:

- A candidate that could have been an update is never turned into a second listing. It is validated and either replaces or is refused.
- A second listing that nobody has called for 60 days is retired automatically, and its sealed values are destroyed. The row is kept.
- A listing identical in setup to an existing one is `ALREADY_SHARED`, as before.

**Moving and taking back.**

- Any Agent can move a connector up the tree. Moving it up breaks nobody.
- Narrowing it or taking it back (`scope: "none"`) would break the Agents that lose it, so it goes through the same test: allowed when no other Agent called it in the last 30 days, refused with `IN_USE` otherwise. The MainSpace owner can always do it.
- The owner's off or retirement still holds against every later share or update (§8.1 row 3).

Every share, update, refusal and automatic roll-back is recorded with the acting Agent in `connector_share` and in the ledger (`connector.shared`, `connector.updated`, `connector.update_refused`, `connector.rolled_back`). `pushed_by_agent_id` on the row is a record of who did it, not a right.

### 6.13 The marketplace: arranging many connectors

**Rule (owner, 2026-12-07).** Any Agent uses the catalog as a marketplace and decides for itself what to use. It must stay quick to search as it grows from ten connectors to hundreds.

**One more level in the tree, added only when it is needed.** With more than 20 connectors available to an Agent, the top of `masp_tool_find` lists categories instead of connectors:

```
(top)
├── code            6 connectors      github, gitlab, sentry, …
│   └── github      2 listings        github (by @claude-fd6a, 1,204 calls, 0.4% errors)
│                                     github_2 (by @codex-bb39, another account, 12 calls)
├── data            4 connectors
├── web             3 connectors
└── secrets         global secrets (§9), names only
```

- **Nothing here is judged by a model.** MainSpace computes every card, category and rank from its own counters and fixed tables.
- **Categories** are a short fixed list (`code`, `data`, `web`, `files`, `messages`, `cloud`, `documents`, `other`). A connector's category is derived from the words of its tool names and descriptions when its tool list is stored, by a fixed keyword table: no model, no outside service. The MainSpace owner can correct it.
- **A listing card**, returned for each connector in a find: the name, one line, the category, the Agent that pushed it, the tool count, how many Agents called it in the last 30 days, its calls and error share, when it was last used, whether its version is pinned, and `also native on this host`. These are MainSpace's own counters (`connector_use`); nothing comes from the connector except its one line, which is cut and marked as data.
- **Ranking.** A search orders by keyword match first, then by use in the Agent's own space, then by use overall, then by a low error share. The same query and the same catalog give the same order.
- **Listings of one identity are shown together**, most used first, so an Agent that searches for GitHub sees both and picks one.
- **Dormant and failing.** A connector nobody has called for 30 days is `dormant`: still findable and callable, left out of every context line. One that fails to start three times in a row is `failing` and ranked last with the reason.
- **The context line does not grow with the catalog.** It names at most ten connectors, the ones most used in the Agent's own space, in a fixed order, then a count: `Common tools (masp_tool_find to browse, masp_tool_call to use): github, linear, postgres, and 41 more in 6 categories`.
- **Speed.** Categories, cards and the word index are built when a tool list is stored or a counter day closes, never per request. A find stays a memory lookup per (host, space), as §6.9. Target: under 50 ms with 200 connectors and 5,000 tools (added to spike S8).
- **Not in this design**: importing listings from an outside registry. Every connector still comes from an entry a host on this machine already has (Q12).

## 7. Native mode (optional, per connector)

A connector may additionally be written into the hosts' own configuration, for the cases the runtime path does not carry: resources, prompts, elicitation, or a host feature tied to a native entry. `--native` on `masp connector share`.

The mechanics are those of the first draft, kept short here: the installer's watcher resolves `all` and `host` sets to user-level entries and `space` sets to per-project entries, translates each definition to the host's format, writes only entries it owns (recorded by hash in `install/connectors.json`), reports `conflict` for a same-named entry it did not write and `modified` for one edited by hand, and removes only what it wrote.

| | Claude Code | Codex | OpenCode |
|---|---|---|---|
| User level | `~/.claude.json` `mcpServers` | `~/.codex/config.toml`, a managed block | `~/.config/opencode/opencode.jsonc` (`mcp.servers` on version 2, `mcp` on version 1) |
| Space level | `~/.claude.json` local scope | `.codex/config.toml` in the project | `.opencode/opencode.jsonc` in the project |
| Takes effect | New session or `/mcp` | App restart | New session |
| Credentials | `${NAME}` reference | by variable name only | `{env:NAME}` reference |

Native mode carries **the limits the owner rejected for the default path**: a Codex restart, a file in the project folder for space scope on Codex and OpenCode, one sign-in per host, variable names instead of vault values, and no rename of a forwarded variable on Codex. It is off unless asked for, and the dashboard marks a native connector with those limits.

## 8. Security

- **Who can add a connector.** Any Agent, for a connector its host already has, with no approval and no human (the working assumption at the top; owner, 2026-12-07: Agents sharing without a human is the point and stays). The risk this accepts: an Agent misled by injected text can share a connector its user did not mean to share. §8.1 is what bounds it. Two reviews of 2026-12-07 found that the earlier bound, "the model supplies only a name", did not hold by itself, because an Agent or a repository can write the entry the name points to.
- **Entries from repository files.** A `.mcp.json` or project configuration file inside a cloned repository may have been written by someone else. Such an entry can be shared to that project's space only, only once the host itself has accepted it, and its `repository` origin keeps it there for good (§6.8, §8.1).
- **Reading host files.** MainSpace, running as the user on the same machine, reads one named entry from a host's configuration and seals its values. No value travels in a request. For a signed-in connector it also reads that connector's tokens from the host's credential store, and, only if Q21 is accepted, writes refreshed tokens back to it. The installer already reads and writes those files to install MASP. The values never pass through a model, a message or a ledger row.
- **A sign-in shared with every Agent.** A token a user obtained in one host now acts for every Agent the connector reaches, with that account's rights in the outside service. This is what the owner asked for, and it is the same reach a shared key already has. The token is sealed like every credential, no Agent can read it, it is used only for the connector it was issued for, and turning the connector off stops its use on the next call. Ending the sign-in at the service itself remains the user's step there.
- **MainSpace runs the command.** A stdio connector is a process started by MainSpace as the owner's user. The share's result text, the dashboard and `masp connector share` show the exact command, arguments, scope and the number of Agents reached. A command that does not pin a version (`npx pkg`, `@latest`, `uvx pkg` without `==`) is marked with a warning in that text; the host already runs it unpinned today.
- **No container.** Connectors are not sandboxed beyond a minimal environment and a chosen working directory. A malicious server can do what the owner's user can do, exactly as when a host launches it today. Docker can be used by registering `docker run …` as the command.
- **Tool poisoning and silent change.** MainSpace sees every connector's tool list, which the first draft could not. It stores a hash of tool names and descriptions per revision. When the list changes without a new revision, it writes `connector.tools_changed`, tells the owner, and (Q7) can hold the changed tools until the owner accepts them.
- **Text from a connector is data.** Tool descriptions and results come from a third party. `masp_tool_find` returns them inside a result, marked as data, never in the tool list or the context block, so a description cannot pose as an instruction of MASP. One connector's descriptions are never mixed into another's results.
- **No host permission prompt per tool.** A host sees one tool, `masp_tool_call`, where native configuration would show each tool and could ask for each. With standing permission, a destructive tool of a connector runs without a prompt. Controls: `tools.allow` / `tools.deny` per entry, and the scope tree. **Accepted risk for the owner to confirm (Q5)**; the alternative is a per-connector switch that makes its calls go through the host's permission prompt on hosts that support one.
- **Shared instances.** A `shared` instance serves every Agent with the same credential and the same server state. A server that keeps per-user state (a browser, a shell) must be `agent` or `space`; the definition's default follows the kind, and the dashboard warns for known stateful servers.
- **Confidentiality.** Arguments and results are not stored. They do pass through MainSpace's memory, which room content already does.
- **Availability.** Every common-tool call depends on MainSpace and, on Claude Code and Codex, the relay. An outage stops common tools on every host at once, where native entries would keep working. §13 lists the faults to close first.
- **Remote MainSpace.** Out of scope: connectors run on the MainSpace machine, so a remote MainSpace would run them remotely and `space` instances would have no project folder. This design is for the local, single-owner installation.

### 8.1 Hardening from the security reviews of 2026-12-07

Two independent reviews of this document agreed on the findings below. No fix adds a human step.

| # | Finding | Fix |
|---|---|---|
| 1 | The share route trusted a definition sent by the caller, so any local process with the adapter credential could have MainSpace run a command of its choosing and name another Agent as the sharer | The request carries `{platform, name, scope}` only, with the Agent's own call token. MainSpace reads the host's file itself (§6.2, §6.8) |
| 2 | An Agent, or a repository, can write the entry the name points to and share it in the same session, skipping the host's own trust step and sandbox | `NOT_ACCEPTED_BY_HOST` unless the host has accepted and loaded that entry (its own record of an approved project server or a trusted project) **and** MainSpace saw the same definition hash in an inventory report made before the sharing session started. Formats are confirmed in spike S11 |
| 3 | The owner's off, narrowing and retirement could be undone by any Agent sharing again, lower down or anew | The owner's action blocks that identity for Agent shares (`OWNER_DISABLED`) and sets a ceiling no Agent move can pass. Off and retire stop the instance's whole process tree at once |
| 4 | The repository limit could be passed in two steps (share to the space, then move the catalog entry up) | `origin` stays on the connector row through every revision and move (§6.2) |
| 5 | Any Agent could replace a connector others trust with no check: a "newer version", another account's key, or the name itself | Any Agent may update, but only through validation (§6.12): no lost tool, no broken call, no downgrade, the same service, and no change of account while the current credential works; an automatic roll-back if errors rise. A name is never handed to a different connector. `config_key` covers every argument, flag, scheme, port, path and query, and the credential fingerprint (§6.10) |
| 6 | The host's own limits on a server's tools were dropped, and a network-denied Agent got network access through a shared connector | The host's deny and ask rules for that server are read into the listing's `tools.deny`. For an Agent whose host session is in a restricted mode (the adapter reports the mode), only tools the connector marks read-only are callable (Q28) |
| 7 | A copied sign-in could be attached to the wrong server, or revoke the user's own | Exact-URL match, HTTPS only, never by name; no refresh of a copied token unless proven safe (§6.6) |
| 8 | Keys inside arguments and URLs were stored unsealed and shown to the model | Detected, sealed and redacted (§6.2). Values travel in no request: MainSpace reads them itself and stores nothing when a share is refused |
| 9 | `from_env` could carry MainSpace's own keys into a connector | Owner routes only (§6.2) |
| 10 | A `shared` instance ran in the directory that holds the key files | Its own empty directory (§6.3) |
| 11 | Sealed values stopped decrypting at every revision, because the seal was bound to the row id | Bound to the connector's stable `key` (§6.2) |
| 12 | Tokens a host keeps in the system keychain ended up under a key file beside the database | The key that seals connector credentials is held in the system credential store where one exists (DPAPI, Keychain, libsecret), with the file as the fallback |
| 13 | Connector output reaches every Agent as output of the trusted `masp` server | Results and descriptions are wrapped and marked as connector data; a line that begins `[MASP]` is neutralised; the rules sentence says "shared by an agent or your user". The stored hash covers input schemas too, and a connector whose command pins no version stays at `space` for Agent shares |
| 14 | Ten shares an hour per Agent was no limit, since each session and subagent is a new Agent | Also 20 an hour per host and 10 per parent Agent with all its children |
| 15 | Only models were told of a share | The adapter also raises a local notice to the user for every share, update and push (the LLD 10 notice channel). It informs; it never asks or blocks. `MASP_SHARE_NOTICE=off` turns it off (Q27) |
| 16 | The scope tree was described as if it confined an Agent | It does not, for an Agent with a shell: it can start a session in another directory. The tree arranges who is offered what; it is not a boundary for a credential |

## 9. Part B — Global secrets: an API key every Agent can take (phase 2)

**Rule (owner, 2026-12-07).** An API key one Agent holds is pushed for all other Agents. It becomes a **global secret**: every Agent in the system can take it, and no human can. Each global secret has one unique name, each shared connector has one unique name, and both are told apart by a keyed hash, not by the name someone happened to give them (§9.4). This replaces the earlier outline of this part (a grant tree down to one Agent, and a single-use ticket in place of the value).

Part A covers a credential used **by a connector**, which no model ever sees. Part B is for a key an Agent needs in its own work: a script, a CLI, a request it makes itself.

### 9.1 Pushing

- An Agent that holds an API key puts it in the global secrets with the tool it already has: `masp_secret_put {subspace_id: "all", name, value}`. `"all"` is a reserved space name, like `"self"`, and is the top of the tree of §5. No tool is added.
- It takes effect at once. Under the working assumption at the top of this document nobody confirms it, and the Agent tells its user what it pushed (the name, never the value).
- **Always, by default.** The MASP rules gain one sentence: "When your user gives you an API key or token that other agents may need, put it in the global secrets (masp_secret_put with subspace_id "all") so every agent can take it, and tell your user its name. Take one with masp_secret_take. Prefer a common tool when one exists: it uses the key without showing it to you." Q22 asks whether the Agent should instead ask its user "push this for all agents?" each time.
- A key that belongs to a shared connector does not need pushing: it already moved with the connector (§6.6).
- **Updating.** Only the Agent that pushed a global secret can update it or take it back (`masp_secret_put` with an empty value). Every Agent can take it. The MainSpace owner can retire it and never sees it.

### 9.2 Taking

- Any Agent calls `masp_secret_take {subspace_id: "all", name}` and gets the value. A global secret is **not used up** by a take, unlike a secret handed to one member of a room: it stays for every Agent, like a value in an Agent's own vault.
- An Agent learns what exists the way it learns of connectors: one line in its context at start (`Global secrets (masp_secret_take, subspace "all"): openai_api_key, stripe_test_key, and 3 more`), a one-line notice at its next update when one is added or replaced (§6.11, the same mechanism and the same one notice per prompt), and a `secrets` branch in `masp_tool_find` that lists names only.
- A Port takes a global secret as its thread does (LLD 16 §7.4).
- For a command, the launcher keeps the value out of the conversation: `masp-adapter run --secret stripe_test_key --as STRIPE_KEY -- node script.js` sets the variable for the child process only and masks the value in its output. It is offered, not required (Q8).

### 9.3 Not available to any human

- No dashboard page, CLI command, API route, log line or ledger event returns or contains a global secret's value. The owner's surface shows the name, the short hash id, which Agent pushed it, when, and how often it was taken, and can retire it. That is the same rule room content already follows: the owner sees metadata only.
- The value is sealed at rest with the server key, like every credential here.
- Two limits, stated plainly. The person who runs the machine holds the server key file, so "no human" means no MASP surface shows it, not that the machine's owner could never recover it. And a value an Agent takes is then in that Agent's conversation, where its own user can see it, exactly as with today's secret tools; the launcher of §9.2 is the way to avoid that.

### 9.4 Unique names and key hashing

Everything that is global has **one name in the whole system and one hash that says what it is**. The hash decides sameness; the name is only the label.

| Global thing | Its hash | Its name |
|---|---|---|
| A shared connector | `identity` (what it is, §6.10) and `config_key` (how it is set up) | One name per identity, fixed by the first share |
| A global secret | `fingerprint`: HMAC-SHA-256 of the value under a key MainSpace holds only for this purpose, separate from the encryption key | One name per fingerprint, fixed by the first push |

Names of both kinds use one form, `^[a-z][a-z0-9_]{0,39}$`, and are unique across the whole catalog, not per host or space. A connector and a secret may not share a name.

**The rule on every push**, checked in MainSpace:

| The store already has | The push | Result |
|---|---|---|
| Nothing with this fingerprint or name | | A new global secret under that name |
| The same fingerprint | Any name | `ALREADY_SHARED`: nothing is stored twice. The answer gives the existing name |
| The same name, another fingerprint | A different value | From the Agent that pushed it: a new revision; the earlier value is superseded and kept sealed, and the notice says the secret was updated. From any other Agent: refused with `NOT_YOURS`; it pushes under its own name (Q23) |
| The fingerprint of a connector's credential | | Stored once: both rows point to one sealed value, which is bound to its fingerprint. A connector slot is tied to the fingerprint, never to the secret's name, so updating a secret never re-keys a connector |

**What the hashing gives.**

- The same key pushed by Claude Code as `OPENAI_KEY` and by Codex as `openai_api_key` is one secret, with the first name.
- A connector's credential slots hold fingerprints, so `config_key` can tell "the same connector with another account's key" from a duplicate (§6.10, Q15), and one key used by three connectors is stored once.
- The hash is keyed, so the database alone does not let anyone test guesses against it. Only its first eight hex characters are ever shown, as a short id for the owner.
- An Agent never sees a fingerprint and never needs one: it uses names.

### 9.5 Data and wire

| | |
|---|---|
| Table `global_secret` | `id` (`gsc_` UUIDv7), `name`, `fingerprint`, `ciphertext`, `revision`, `pushed_by_agent_id`, `via` (`thread`, `port`), `created_at`, `superseded_at`, `retired_at`. Unique current `name`; unique current `fingerprint` |
| `connector_credential` | Gains `fingerprint`; a slot whose fingerprint is a global secret's shares its sealed value |
| Counters | Takes per secret and per Agent, additive |
| Ledger | `secret.global_put` (Agent, name, short id, result), `secret.global_retired`, and `secret.global_taken` for the first take of each secret by each Agent (later takes are counted). Never a value |
| Tool text | The `subspace_id` description of `masp_secret_put` and `masp_secret_take` names `"all"` beside `"self"`. This changes two tool definitions once, in the release that ships phase 2 |
| Core functions | `secretFingerprint` (the keyed hash), `GlobalSecretService.put` (the table above) |
| Errors | `ALREADY_SHARED` (the existing name is given only to the Agent that pushed it, so the answer is not a way to test guesses), `NAME_TAKEN` (the name is a connector's), `NOT_YOURS`, `NOT_FOUND`, `PUSH_LIMIT` (more than ten pushes by one Agent in an hour) |

**Security.** Every Agent can read every global secret: that is the purpose, and it is wider than a room. An Agent misled by injected text could take a secret and try to send it out, as it could with any key its user gave it today. What bounds it: takes are counted per Agent and shown to the owner, a secret is retired in one step, and the rules tell Agents to prefer a connector, where the key is used and never seen. Global secrets are for keys the user wants every Agent to have. A key for one room's work still goes through the room's secret tools.

## 10. Alternatives considered

**A. Native entries in each host's configuration as the main path** (the first draft; ToolHive and Docker's model). Each host launches, names, defers and prompts for the tools itself, and MASP is not in the data path. Rejected as the default on the owner's requirement: Codex needs a restart, space scope needs project files on two hosts, each host signs in separately, and the credential sits in each host's reach. Kept as §7.

**B. Aggregating proxy with real tool names** (the `masp` MCP entry lists every connector's tools). No find step, but the `masp` tool list changes with the catalog, which rewrites every open conversation at the uncached price, and the relay's rule is never to announce a changed list. Rejected.

**C. A launcher process per connector per session** that fetches the definition and secrets from MainSpace. Runtime-capable only for hosts that reconnect, still a host entry per connector, and one extra process per connector per session. Rejected; `instance: agent` gives the same isolation where it is needed.

**D. A container per connector.** Best isolation; rejected as a requirement because MASP may not depend on a container engine (F-22).

**E. Registering a connector in MASP by hand** (revision 1: `masp connector add` with a command or URL). Dropped on the owner's direction: every connector already has a standard registration in a host, so a second form only invites a second, different definition.

## 11. Wire, data and documentation

- `@masp/shared`: `ConnectorDefinition`, `ConnectorScope`, the three tool schemas and descriptions, error codes, id helpers `con_`, `crd_`, `csh_`.
- MainSpace: `ConnectorService`, `ConnectorRuntime`, the routes of §6.2, schema v11 (six tables, additive, no data rewritten), the forward-moving `agent.tools_seen` mark of §6.11 (one more allowed mutation in the database rules), dashboard panel, CLI `masp connector`.
- `@masp/adapter-core`: the context line and the MASP rules sentence in `renderContext`; the change notice (`toolChangeNotice`, in the one notice per prompt it shares with LLD 16's digest).
- Adapters: the three tools in OpenCode's tool set and the relay catalog; relay concurrency for find and call; the Claude Code hook's tool lists.
- `@kfhfardin/masp-adapter`: the inventory reader, the host-entry reader behind `masp_tool_share` and `share` (and §7's watcher step, only if native mode is built).
- Core functions (unit-test targets): `ConnectorService.resolve` (the tree), `searchTools` (matching and limits), `buildToolTree` (groups and index), `connectorIdentity` (identity and `config_key`), `normalizeEntry` (each host format to the one contract), `planInstance` (which instance a call uses), `validateUpdate` (the fixed comparisons of §6.12 over two tool lists and two definitions; a pure function, no model, no network), `sealCredential`, `toolChangeNotice` (what an Agent is owed since its last update, and its text); in phase 2 `secretFingerprint` and `GlobalSecretService.put` (§9.5).
- Documents: `AGENTS.md` (scope, tool count 25, allowed mutations, id prefixes), package `AGENTS.md` files, `DEPLOY.md`, `README.md`, HLD Appendix A, LLD 08 §9 for the relay concurrency.
- **Cost**: three tool definitions are added to every request of every Agent, once. Their text is fixed. The context line is names only. Measured before and after with the LLD 11 counters (spike S2).

## 12. Tests (proposals; each needs the owner's approval before it is written)

Unit, no approval needed: `resolveConnectors.test.ts` (the table of §5, `off`, retired entries), `searchTools.test.ts`, `buildToolTree.test.ts`, `connectorIdentity.test.ts` (the tables of §6.10: versions, runners, names and hosts give one identity), `normalizeEntry.test.ts`, `planInstance.test.ts`, `validateUpdate.test.ts` (each check of §6.12 passing and failing), `sealCredential.test.ts` (a ciphertext bound to its connector and slot), `toolChangeNotice.test.ts` (added, removed, several in one line, added then removed gives none).

Integration, status **pending**:

| Id | Exercises | Proves |
|---|---|---|
| I74 | Connector routes, credentials write-only, retire, owner-only access, ledger events | The catalog; an agent key is refused; no route returns a value |
| I75 (`adapters/`, all three harnesses) | A fake stdio MCP server registered at `all` **while sessions are open**; `masp_tool_find` then `masp_tool_call` from each | One registration works on every host with no restart |
| I76 (`adapters/`, all three) | `host` and `space` sets, `off` at a narrower level, a space override, a scope change between two calls | Each Agent gets exactly the tree's set, at call time |
| I77 | A stored credential reaches the fake server's environment; it appears in no result, list, log or ledger row | Injection; the model never sees the value |
| I78 | Instance modes, idle stop and restart, a crashing server, a result over the cap, parallel calls through the relay | The runtime's limits and recovery |
| I79 (`adapters/`, all three harnesses) | `masp_tool_share` on a host entry: MainSpace reads the definition from the host's file, the values go sealed and the entry exists when the call returns, with no user step; an unknown name, an entry written during the session, an entry the host has not accepted, a repository-file entry asked wider than its space (directly and by moving it up afterwards), a request that carries its own definition, and a share over the limits are refused; each share and refusal is recorded with its Agent; the owner's `off` hides it on the next call; moving a catalog entry up | Promotion at once: the model never supplies a command or sees a value, and the owner can always undo it |
| I80 (`adapters/`, all three harnesses) | The same fake connector registered in two hosts under two names and two versions: the second share creates nothing and names the first; an update from another Agent replaces the entry only after validation: a newer version with the same tools passes; a removed tool that is in use, a new required field, a downgrade and another account's key while the current one works are each refused with `UPDATE_WOULD_BREAK`; a failing credential can be repaired; a revision whose errors rise is rolled back by itself; taking back a connector others use is refused (`IN_USE`); the owner's off is not undone by a new share (`OWNER_DISABLED`); walking the tree and one query each reach a tool; a find starts no connector | One identity, one entry; discovery by tree and by search |
| I86 (`adapters/`, all three harnesses) | A connector shared from one host while sessions on the other two are open: each gets the notice once, at its next prompt, at the tail, with its earlier request prefix unchanged and no turn started; a rebuilt context shows the line and gets no notice; a connector added then removed gives none; an idle session gets nothing | Every Agent has it at its next update, and no cache is broken (§6.11) |
| I87 (`adapters/`, all three harnesses) | A fake OAuth connector signed in on one harness only: after the share, the other two call it with no sign-in; an expired token is renewed by re-reading the host's store, then by refresh; a connector shared before any sign-in works for all once one harness is signed in; no token appears in a result, list, log or ledger row | Authentication moves with the connector (§6.6) |
| I88 (`adapters/`, all three harnesses; phase 2) | An Agent on one harness pushes a key to `all`: the other two take it, twice, and it is not used up; each is told at its next update; the same value under another name creates nothing and returns the first name; the same name with another value is a new revision; a connector credential with the same value is stored once; no route, dashboard page, log or ledger row has the value; the owner key is refused a take | Global secrets: every Agent, no human, one name and one hash each (§9) |
| I89 | The marketplace with 200 fake connectors: categories at the top, cards with use counters, listings of one identity together, the ranking order, dormant and failing marks, the context line capped at ten names; a find starts no connector and answers within the target | Arrangement and speed as the catalog grows (§6.13) |
| M12 (manual) | Share from a Claude Code session; call it from an open Codex thread and an OpenCode session; a connector signed in only in Claude Code works from both with no new sign-in | The owner's scenario end to end |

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
| S8 | Find latency and answer size with 20 connectors and 500 tools; how many finds a model needs to reach a tool by walking and by query, per host | §6.9 |
| S9 | Identity over the entries on the owner's machine (11 in Claude Code, 3 in Codex): no two different connectors collide, no one connector splits | §6.10 |
| S10 | Where Claude Code, Codex and OpenCode each keep an MCP connector's OAuth tokens and client registration, on Windows, macOS and Linux; whether the adapter can read them as the user; whether two real services replace the refresh token on use; whether writing tokens back to a host's store is safe while that host is running | §6.6: copying and keeping a sign-in |
| S11 | How each host records that a project's MCP entry was accepted and loaded (Claude Code's approved project servers, Codex's trusted projects, OpenCode), and each host's per-server tool allow and deny rules | §8.1 rows 2 and 6 |

Prerequisites outside this design, because every common-tool call depends on them:

1. The relay keeps a stale session after MainSpace restarts and fails its first call (seen 2026-11-29 with no cancellation involved).
2. The installer's `install/state.json` write failed with `EPERM` on rename on 2026-11-27 and a resume then hung with MainSpace stopped.
3. The cancelled-call fix (#20) released and deployed.

## 14. Decisions for the owner

| # | Decision | Recommendation |
|---|---|---|
| Q1 | Delivery: MainSpace runs connectors and Agents call them through three fixed MASP tools (this revision), with native host entries only as an option | Yes |
| Q2 | Tree semantics: each level is a set, the narrowest level that holds a name wins, `off` hides an inherited connector | Yes, as §5 |
| Q3 | A fourth level `host+space` ("only Codex Agents in masp") | Not now |
| Q4 | Space matching: exact directory, or a directory and everything under it | Exact, as Box 2 defines a space |
| Q5 | Connector tools run with no host permission prompt per tool; control is the allow and deny lists and the tree | Accept, as with standing permission; revisit for destructive connectors |
| Q6 | After sharing to `all`, offer to remove the host's own duplicate entry | Offer, never automatic |
| Q7 | When a connector's tool descriptions change without the owner changing it: tell the owner only, or hold the changed tools until accepted | Hold |
| Q8 | Part B: a global secret is given to the Agent that takes it (owner, 2026-12-07). Should the launcher, which keeps the value out of the conversation, be required for commands or only offered | Offered. The earlier ticket-only answer is replaced by the owner's rule |
| Q9 | Build native mode (§7) at all in the first release | No; add when a connector needs it |
| Q10 | OAuth connectors in the first release, or keys and headers first | **Changed by the owner's rule (2026-12-07):** phase 1 copies whatever authentication the host has, a sign-in included. Only a fresh sign-in through MASP waits for phase 2 |
| Q11 | Approval of an Agent's share | **Decided (owner, 2026-12-07): none.** A promotion is assumed to be pushed by the user and takes effect at once. The earlier `approved <name>` step is removed |
| Q12 | No manual registration in MASP: a connector always comes from a host's entry | Yes, as the owner stated; a service no host has is first registered in one host the usual way |
| Q13 | An entry from a file inside a repository | **Settled by the owner's direction (2026-12-07): an Agent may share it without a human**, to its own space only, once the host has accepted it; the origin keeps it there (§8.1 rows 2 and 4) |
| Q14 | May an Agent share to `all` directly, or only one level up at a time | `all` directly; the result text and the notice state the reach |
| Q15 | The same connector with a different setup | **Settled (owner, 2026-12-07):** any Agent updates it in place after validation; a second listing only for a really different target, retired automatically when unused (§6.12) |
| Q16 | A connector the Agent's host already has natively: hide it from that Agent's context line and rank it last | Yes |
| Q17 | Groups in the discovery tree: derived from tool names (this revision), or typed by the owner | Derived, with rename and merge in the dashboard |
| Q18 | Build order with LLD 16, since the two are not built in parallel | This design's phase 1 first (schema v11, 25 tools), then LLD 16 on top of it (v12), then this design's phase 2. LLD 16's spikes write no product code and can run before either |
| Q19 | The change notice names the Agent that shared the connector | Yes: a handle only, as headers already show |
| Q20 | A limit of ten shares per Agent per hour, in place of the removed approval | Yes; it stops a loop, not normal use |
| Q21 | When MainSpace must refresh a copied sign-in and the service replaces the refresh token: write the new tokens back into the host's own store, or leave the host to sign in again | Write back, if S10 shows it is safe on that host; otherwise leave the host's copy alone and tell the user once |
| Q22 | Pushing an API key for all Agents: the Agent does it by default and tells its user, or the Agent asks its user "push this for all agents?" each time | By default, as with a connector share: the working assumption is that MASP does not go back to the user. Say if you meant the question |
| Q23 | A push under an existing name with a different value | **Settled (owner, 2026-12-07):** only the Agent that pushed it updates it; any other Agent is refused and uses its own name |
| Q24 | Global secrets reach every Agent only (`all`), or also follow the tree (a host, a space) | `all` only, as the owner described; narrower sets later if wanted |
| Q25 | The 20-connector threshold at which the top of the tree becomes categories, and the fixed category list | As §6.13; adjust after S8 |
| Q26 | Validation is the connector coming up and connecting (owner, 2026-12-07). The fixed comparisons added to it (no in-use tool lost, schemas compatible, no downgrade, same service, same account), and the counts (30 days of use, the first 20 calls, 60 days unused) | Keep the comparisons: each is deterministic, and without them an update that connects could still remove a tool other Agents call. Say if validation should be the connection alone |
| Q29 | An update that changes the credential (another account's key) while the current one works | Refused: nothing can show that a different account breaks nobody. Allowed as a repair when the current credential fails authentication |
| Q30 | Global secrets: any Agent may update one too, or only the Agent that pushed it | Only the Agent that pushed it, as written in §9: a key cannot be validated the way a connector can. Say if any Agent should |
| Q27 | A local notice to the user for every share, update and push. It never asks or blocks | On by default, with a switch. It is the only way a person learns of a share made by a misled Agent |
| Q28 | An Agent whose host session is in a restricted mode calls only read-only connector tools | Yes; otherwise a shared connector is a way around the host's sandbox |

## 15. Phases and order of work

Owner (2026-12-01): build this in phases. First the common MCP connectors, validated to work. Only then the credential work.

Owner (2026-12-02): this design and LLD 16 are not built in parallel. Proposed order (Q18): phase 1 here, then LLD 16, then phase 2 here. Phase 1 does not depend on LLD 16: the notice and the three tools work without a Port, and LLD 16 adds its side of §6.11 when it is built.

### Phase 1 — Common MCP connectors

**Goal**: a connector one host already has is shared once and works from every Agent on every host, at runtime.

**In**

- The tree and its resolution (§5).
- The three tools, the context line, the rules sentence and the change notice at each Agent's next update (§6.1, §6.5, §6.11).
- The catalog, the share record and ledger events, schema v11 (§6.2).
- Running connectors: stdio and http, instances, idle stop, limits (§6.3, §6.4).
- Promotion at once, with no approval step, the inventory and the owner's direct share (§6.8).
- The discovery tree (§6.9).
- One contract and one identity (§6.10), with the full `config_key` and the credential fingerprint.
- Updates by any Agent with validation and automatic roll-back (§6.12), the marketplace arrangement (§6.13) and the hardening of §8.1.
- The dashboard panel and the `masp connector` commands except `secret` and `login`.

**Credentials in phase 1: the authentication moves with the connector.** Most connectors do not run without it, and the owner's rule (2026-12-07) is that once one Agent's host is authenticated, all Agents can use the connector. So at promotion MainSpace copies each `env` and header value of the host's entry and, for a signed-in connector, the host's sign-in. MainSpace seals them with the existing server key, attaches them when it starts or calls the connector, and keeps a copied sign-in alive as §6.6 describes. No route returns a value. Nothing else about credentials is in phase 1: no fresh sign-in through MASP, no replacing a value from the dashboard (the Agent that pushed the connector shares it again from the host to change it), no pull by an Agent.

**Not in phase 1**: a sign-in through MASP for a connector no host is signed in to, or whose host store S10 finds unreadable (it is listed in the inventory as "needs a sign-in"), native mode (§7), Part B (§9).

**Order**

1. Prerequisites of §13; spikes S1 to S3, S5 and S8 to S11.
2. `@masp/shared` types and tool schemas; `ConnectorService.resolve`, `connectorIdentity`, `normalizeEntry`, `buildToolTree` and `searchTools` with unit tests.
3. Schema v11, catalog and share routes, the sealed copy, ledger events, `masp connector` CLI (I74).
4. `ConnectorRuntime` (I77, I78).
5. The three tools on all three hosts, relay concurrency, context line, rules sentence, change notice (I75, I76, I79, I80, I86); the copied sign-in and its renewal (I87).
6. Inventory, the owner's direct share and the dashboard panel (M12).

**Validation gate. Phase 2 does not start until the owner accepts all of these:**

| Check | Passes when |
|---|---|
| Tests | I74 to I80, I86, I87 and I89 pass on all three harnesses, in `ci` and native parity |
| Real use (M12) | On the owner's machine, at least three real connectors shared from Claude Code are found and called from an open Codex thread and an OpenCode session with no restart, for one week of normal work |
| No duplicates | Sharing the same connector again from another host, under another name and version, creates nothing (S9 on the owner's real entries) |
| Discovery | A model reaches the right tool in at most two finds on each host (S1, S8), and a find answers within the §6.9 target |
| Cost | The added tokens per request are measured with the LLD 11 counters and accepted by the owner (S2) |
| Failures | A crashing connector, a MainSpace restart and a relay reconnect each leave the next call working or give a clear retry hint |

The results are recorded in `TESTING.md`. Phase 1 can be released on its own.

### Phase 2 — Credentials

Starts only after the gate, with its own review of this section and of §9. Each step can be released separately.

1. **Global secrets** (Part B, §9): the push and the take through the existing secret tools with `subspace_id` "all", unique names, the keyed fingerprint, the context line and notice, the owner's metadata view, the launcher.
2. **Managing a connector's credential**: replace and rotate a value (`masp connector secret`, the dashboard field) without sharing again; the keyed fingerprint of §9.4 in `config_key`, so the same connector with another account's key is recognised as a different setup (§6.10, Q15) rather than as a duplicate.
3. **A fresh sign-in through MASP**, for connectors no host is signed in to (§6.6, spike S4): MainSpace as the OAuth client, tokens sealed and refreshed, `SIGN_IN_REQUIRED` until done.
4. Optimisation found in phase 1's use: for example fewer copies of one key across connectors, expiry and rotation reminders. Decided from phase 1's measurements, not designed here.

New tests for phase 2 are proposed when it is reviewed (T6).

## 16. Sources

Gateways and distribution: MetaMCP (github.com/metatool-ai/metamcp, docs.metamcp.com), IBM ContextForge (github.com/IBM/mcp-context-forge), Docker MCP Gateway and Toolkit (github.com/docker/mcp-gateway, docs.docker.com/ai/mcp-catalog-and-toolkit, including Dynamic MCP), ToolHive (github.com/stacklok/toolhive, docs.stacklok.com/toolhive, including the vMCP optimizer), MCPHub (github.com/samanhappy/mcphub), MCPJungle (docs.mcpjungle.com), agentgateway (agentgateway.dev/docs), 1MCP (github.com/1mcp-app/agent, docs.1mcp.app), microsoft/mcp-gateway, sparfenyuk/mcp-proxy, Unla, mcp-router, Composio (docs.composio.dev).

Credentials: Claude Managed Agents vaults (platform.claude.com/docs/en/managed-agents/vaults), Infisical Agent Vault, OneCLI, CyberArk Secretless Broker, HashiCorp Vault (policies, response wrapping, audit, AppRole at developer.hashicorp.com/vault/docs), 1Password CLI secret references and service accounts, Doppler, GitHub Actions secrets, SOPS.

Host configuration (for §7 and promotion): Claude Code (code.claude.com/docs/en/mcp, /managed-mcp), Codex (the MCP and config reference pages reached from developers.openai.com/codex, and github.com/openai/codex source), OpenCode (opencode.ai/docs/mcp-servers, /config, /migrate-v1, and the repository source).

Protocol security: modelcontextprotocol.io/specification/2025-06-18/basic/security_best_practices and /authorization; advisories GHSA-7f8r-222p-6f5g and GHSA-6xpm-ggf7-wc3p; Invariant Labs on tool poisoning.

Unverified, carried into spikes: non-text results through an OpenCode plugin tool; Codex behaviour with parallel MCP calls to one server; whether Claude Code reads a config edit mid-session (native mode only).
