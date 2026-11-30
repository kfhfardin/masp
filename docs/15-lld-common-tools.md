# MASP Low-Level Design — Common Tools: Shared MCP Connectors

**Document 15** · proposed 2026-11-29 · **Proposed, not approved, not built.** Owner (2026-11-29): design a system for common tools so that an MCP connector one Agent has can be used by every Agent, in every space and on every host; connectors are pushed to every Agent that should have access; the design must extend to secrets, where only an authorized Agent can pull an API credential; access follows a tree (all Agents, then the host, then the space). Design only: nothing here is built, and each integration test of §12 needs the owner's approval before it is written (T6).

This document specifies **Part A**, the connector catalog and its delivery to OpenCode, Claude Code and Codex, to build level. **Part B (§9)** outlines the credential extension so Part A's data model and delivery leave room for it; Part B needs its own review before a build. It takes the roadmap item "Common tools for all agents" (HLD §3 and Appendix A) out of the roadmap for the connector part only.

## 1. Problem

An MCP connector (an MCP server: GitHub, a database, a browser, an internal API) is configured per host and per machine user today. Each host has its own file, its own format and its own scope rules. The result on the owner's machine (measured 2026-11-29): Claude Code has 11 connectors at user level and more in 6 projects, Codex has 3. A Codex thread asked to do the same work as a Claude Code session cannot, because the tool is not there.

MASP already knows every Agent on the machine, its host and its space, and already writes each host's configuration through one installer. What is missing:

1. One place where the owner registers a connector once.
2. A rule that says which Agents get it: all of them, the Agents of one host, or the Agents of one space.
3. Delivery of that decision into each host, in that host's own format, without touching anything the user configured by hand.
4. A path for credentials: a connector that needs an API key should get it without the key sitting in three config files, and later only Agents on an allowlist should be able to obtain it.

## 2. What similar systems do

Research of 2026-11-29 (sources in §16; a claim marked unverified was not confirmed in an official page).

| Pattern | Projects | How it works | Cost |
|---|---|---|---|
| Aggregating proxy | MetaMCP, MCPHub, MCPJungle, IBM ContextForge, agentgateway, 1MCP | Clients connect to one gateway endpoint that fans out to the upstream servers; tools are renamed `server__tool` | Single point of failure, one large tool list in every context, awkward upstream OAuth |
| Config distribution with a per-server proxy | ToolHive (`thv client setup`), Docker MCP Toolkit (`docker mcp client connect`) | The tool writes an entry into each client's own config file; each server stays a separate native entry | Must track every client's config format |
| Container runtime | Docker MCP Gateway, ToolHive | Each stdio server runs in its own container; secrets are injected into the container only | Needs a container engine |
| Meta-tools | ToolHive optimizer (`find_tool`, `call_tool`), 1MCP lazy mode, Docker Dynamic MCP, Composio | The model sees two or three fixed tools and searches for the rest | An extra round trip per use; quality depends on search |

Scoping in every project is a named subset (namespace, group, profile, virtual server) or a subset bound to the caller's token. **None documents a tree** such as all, then host, then project; the nearest are ToolHive `--group` and 1MCP's per-project `.1mcprc`.

For credentials, two models exist. **Injection**: a broker adds the credential on the way out and the agent never holds it (Claude Managed Agents vaults, Docker and ToolHive into the server's container, agentgateway `backendAuth`). **Pull**: an authorized identity fetches the value, ideally once and short-lived (HashiCorp Vault response wrapping, `op run`, `doppler run`). Precedence rules differ: Vault uses deny by default with the most specific path winning; GitHub Actions uses organization, repository, environment with the lowest level winning.

What this design takes from them:

- **Config distribution, not aggregation** (ToolHive, Docker). §10 gives the reasons for MASP.
- **Lowest level wins** in the scope tree, with **deny by default** (GitHub Actions, Vault).
- **Reference, not value**: a config file and the model carry a name; only a broker resolves it (Managed Agents, 1Password `op://`).
- **A credential is bound to one destination** (Managed Agents binds to one MCP server URL).
- **Write-only values, retained records** (Managed Agents): this fits MASP's no-delete rule.
- **Single-use, short-lived release where a pull cannot be avoided** (Vault response wrapping).

What it avoids, from their documented weaknesses: a proxy token that turns into code execution (MCP Inspector CVE-2025-49596, `mcp-remote` CVE-2025-6514), default-open modes (MCPJungle development mode), a default encryption salt (ContextForge), and a shared token with no identity (mcp-proxy).

## 3. Principles

1. **One catalog, the owner's.** Only the owner creates, changes or scopes a connector. An Agent cannot register one: a stdio connector is a command that runs in every session that receives it.
2. **Native on every host.** A delivered connector is an ordinary entry in that host's own configuration. The host launches it, names its tools, defers them, asks permission for them and signs in to it exactly as if the user had added it. MASP is not in the data path of a tool call.
3. **The tree decides, and MASP resolves it.** MASP computes each Agent's set from the tree and writes the result. It never relies on a host's own precedence between config levels.
4. **Deny by default.** A connector reaches nobody until a set holds it.
5. **MASP touches only what it wrote.** An entry the user made by hand is never changed, replaced or removed.
6. **No secret in the catalog or in a config file.** Part A carries environment variable names only. Part B keeps values in MainSpace's vault and injects them.
7. **Platform uniformity.** The catalog, the tree and the owner's commands are identical on all three hosts. Where a host cannot express something, the limit is listed in §7 and shown to the owner per connector.
8. **The prompt cache is protected.** MASP's own 22 tools and their text do not change. A catalog change must not rewrite open conversations (§6.8).
9. **Domain records are retained.** A connector is retired, never deleted. Every change writes its ledger event in the same transaction.

## 4. The contract

**For the owner**

- Register a connector once: a name, how to start it (a command, or a URL) and which environment variables it needs, by name.
- Put it in a set: `all`, a host, or a space. From then on every Agent covered by that set has it, on whichever host it runs.
- See, per connector and per host, whether it is delivered, waiting for a restart, blocked or in conflict.
- Share a connector that one host already has with the others in one step (§6.9).
- Turn it off for one host or one space without removing it elsewhere.

**For an Agent**

- The connector's tools appear among its tools the way any MCP server's tools do on that host. Nothing in the MASP context block, the MASP rules or the MASP tool list changes in Part A.
- An Agent is never asked to configure, approve or install a connector.

**What does not change**: room confidentiality, native consent rules, the 22 MASP tools, the adapter credential model.

## 5. The scope tree

Three levels. Every Agent sits on exactly one path through them:

```
all                          every Agent in this MainSpace
└── host/<platform>          every Agent on one host: opencode, claude-code, codex
    └── space/<key>          every Agent whose space is this project (Box 2 space key)
```

Each level holds a **set**: a map from a connector name to either a definition or `off`.

**Resolution** for an Agent on host `H` in space `S`: for each name, look in `space/S`, then `host/H`, then `all`. The first level that holds the name decides. A definition means the Agent gets that connector; `off` means it does not; a name held by no level is not delivered.

| Name | `all` | `host/codex` | `space/masp` | Codex Agent in masp | Claude Code Agent in masp | Codex Agent elsewhere |
|---|---|---|---|---|---|---|
| `github` | definition A | — | — | A | A | A |
| `postgres` | — | — | definition B | B | B | none |
| `browser` | definition C | `off` | — | none | C | none |
| `linear` | definition D | — | definition E | E | E | D |
| `sentry` | — | definition F | `off` | none | none | F |

Rules:

- **Lowest level wins, whole entry.** A narrower definition replaces the broader one entirely; fields are never merged.
- **`off` is an entry**, so it overrides a broader definition and can itself be overridden by a narrower one.
- **Names** match `^[a-z][a-z0-9_]{0,31}$` and `masp` is reserved. One charset is used because hosts turn a server name into tool names differently (`mcp__name__tool` on Claude Code and Codex, `name_tool` on OpenCode).
- **Space matching** is the exact Box 2 space key (the Agent's directory, normalized). A subdirectory is a different space (Q5).
- The order is fixed: a space is narrower than a host. "Only Codex Agents in masp" is not expressible in three levels; §14 Q4 asks whether a fourth level `host+space` is wanted.
- Part B adds one more level below the space for credential grants only: a single Agent (§9.1).

## 6. Design

### 6.1 MainSpace

New service `ConnectorService` (core functions `resolve`, `put`, `retire`), owner-only routes, schema v11 (additive).

**Tables**

| Table | Columns | Notes |
|---|---|---|
| `connector` | `id` (`con_` UUIDv7), `scope_kind` (`all`, `host`, `space`), `scope_value` (empty, a platform, a space key), `name`, `revision` (integer), `state` (`on`, `off`), `definition` (JSON, null when `off`), `definition_hash`, `created_at`, `superseded_at`, `retired_at` | One row per revision. A change inserts a new revision and stamps `superseded_at` on the previous one. At most one current row per (`scope_kind`, `scope_value`, `name`). |
| `connector_delivery` | `platform`, `level`, `name`, `revision`, `status`, `detail`, `reported_at` | What the installer last reported for each host. Upserted. |

**Definition** (Zod schema `ConnectorDefinition` in `@masp/shared`):

```json
{ "kind": "stdio", "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github@2025.4.8"],
  "env": { "GITHUB_PERSONAL_ACCESS_TOKEN": { "from_env": "GITHUB_TOKEN" } },
  "tools": { "allow": ["create_issue", "list_issues"] } }
```

```json
{ "kind": "http", "url": "https://mcp.linear.app/mcp",
  "headers": { "Authorization": { "from_env": "LINEAR_API_KEY", "prefix": "Bearer " } } }
```

- A value is a literal string or `{ "from_env": "NAME" }`. A literal that looks like a credential is refused at the API (the same patterns the ledger redaction uses), with a message that names `from_env`.
- `tools.allow` is optional and limits which tools the host loads, where the host supports it (§6.6).
- Part B adds `{ "from_vault": "name" }` as a third value form. Nothing else in the definition changes.

**Routes** (owner session or owner key; never an agent key)

| Route | Purpose |
|---|---|
| `GET /v1/connectors` | Every current entry of every set, with delivery status. No values, only names. |
| `PUT /v1/connectors/{scope}/{name}` | Create or revise an entry (a definition, or `off`). Idempotent on an equal definition. |
| `POST /v1/connectors/{scope}/{name}/retire` | One-time retirement of an entry. |
| `GET /v1/connectors/effective?platform=` | For the installer (adapter credential): the resolved entries for that host at `all` and `host` level, plus every `space` set, with a catalog revision number for cheap polling. |
| `POST /v1/connectors/deliveries` | For the installer (adapter credential): report per-entry status. |

**Ledger events**, each in the transaction of its change: `connector.put` (scope, name, revision, definition hash, kind; never argument values), `connector.retired`, `connector.delivered` (platform, status). The definition itself is not sealed: it holds no secret by rule, and the owner must be able to read it.

**Allowed mutations** added to the database rules: the one-time `superseded_at` and `retired_at` stamps, and the `connector_delivery` upsert.

### 6.2 Delivery: the reconcile worker

The installer's watcher (`masp-adapter watch`, already running every five seconds for notices) gains one step:

1. Ask `GET /v1/connectors/effective` with the last seen catalog revision. Unchanged: stop.
2. For each managed host, compute the entries that host should have at user level (resolution of `all` and `host/<platform>`) and per space.
3. Translate each entry to the host's format (§6.6) and write it through the existing `patchHostConfig` path, with the same parse-before-write and atomic-write rules.
4. Record what was written in `install/connectors.json`: host, level, name, revision and the hash of the written entry.
5. Report status with `POST /v1/connectors/deliveries`.

A host that is not installed, is disabled (`masp-adapter disable`) or is incompatible is skipped and reported as such. `masp-adapter disable <platform>` and uninstall remove the entries MASP wrote on that host.

Delivery needs a **local** MainSpace (`state.local`). A remote MainSpace pushing a command to a machine is remote code execution; that case stays off until the multi-user roadmap work defines who may do it.

### 6.3 Claude Code

- **`all` and `host/claude-code`**: user scope, the top-level `mcpServers` of `~/.claude.json` (the file the installer already edits for the `masp` entry).
- **`space/<key>`**: local scope, `projects["<directory>"].mcpServers` in the same file. No file is written into the repository and, as documented, the per-server approval prompt applies to a project's `.mcp.json`, not to local scope (spike S1 confirms).
- Claude Code's own precedence (local over user, whole entry) agrees with the tree, so a space override needs no extra handling.
- A machine policy can drop an entry: `managed-mcp.json` takes exclusive control, and `allowedMcpServers` / `deniedMcpServers` match by name, command or URL. The installer reads those files where present and reports `blocked_by_policy` instead of writing an entry that would silently not load.
- Connectors that are claude.ai account connectors (for example the Slack or Gmail connectors of a claude.ai account) live in that account, not in a local file. They cannot be exported to other hosts. This is a host limit, shown in the import view (§6.9).

### 6.4 Codex

- **`all` and `host/codex`**: `~/.codex/config.toml`, inside a second managed block, `# BEGIN MASP CONNECTORS` … `# END MASP CONNECTORS`, built the same way as the existing `# BEGIN MASP MANAGED MCP` block.
- **`space/<key>`**: Codex reads a project's `.codex/config.toml` only when the project is trusted, and merges it with the user file key by key. Two consequences:
  - The file is inside the project folder. The installer writes the managed block there and adds `.codex/config.toml` to `.git/info/exclude` when the folder is a git repository, so the repository is not dirtied. Q3 asks whether writing into project folders is acceptable.
  - Because Codex merges tables, a space entry that overrides a broader one is written complete (every key of the definition, plus `enabled`), and a space `off` is written as `enabled = false`. Spike S2 confirms the merge result.
- Codex applies a config change after a restart of the app (the desktop app and the IDE extension say so; the CLI is unverified). Status is `pending_restart` until a new Codex session is seen after the write.
- `requirements.toml` can hold an allowlist that matches name and identity (command or URL). The installer reports `blocked_by_policy` when it finds one that excludes the entry.

### 6.5 OpenCode

- **`all` and `host/opencode`**: `~/.config/opencode/opencode.jsonc`.
- **`space/<key>`**: `.opencode/opencode.jsonc` in the project folder, with the same `.git/info/exclude` handling as Codex (Q3). Spike S3 tests whether the MASP plugin's config hook can add the entries per directory at startup instead, which would avoid the file.
- **Two schemas.** OpenCode 2 (installed here: 2.3.0) uses `mcp.servers.<name>` with `disabled`; version 1 uses `mcp.<name>` with `enabled`. The installer detects the installed version and writes the matching shape. It never rewrites a V1 file into V2.
- OpenCode merges config levels deeply, so the complete-entry rule of §6.4 applies here too.
- OpenCode 1 puts every MCP tool definition into each request. On that version each delivered connector adds its tool schemas to every OpenCode request. `tools.allow` and the per-connector cost line in the dashboard (§6.10) exist for this.

### 6.6 Entry translation

| Definition | Claude Code | Codex | OpenCode 2 | OpenCode 1 |
|---|---|---|---|---|
| stdio command | `"type":"stdio","command":c,"args":[…]` | `command = c`, `args = […]` | `"type":"local","command":[c,…]` | same as 2 |
| stdio env literal | `"env":{K:v}` | `env = {K = v}` | `"environment":{K:v}` | same |
| stdio env `from_env` | `"env":{K:"${NAME}"}` | `env_vars = ["NAME"]` when `K` equals `NAME`, otherwise unsupported (see below) | `"environment":{K:"{env:NAME}"}` | same |
| http url | `"type":"http","url":u` | `url = u` | `"type":"remote","url":u` | same |
| http header `from_env` with `Bearer ` prefix on `Authorization` | `"headers":{"Authorization":"Bearer ${NAME}"}` | `bearer_token_env_var = "NAME"` | `"headers":{"Authorization":"Bearer {env:NAME}"}` | same |
| http header `from_env`, other | `"headers":{H:"${NAME}"}` | `env_http_headers = {H = "NAME"}` | `"headers":{H:"{env:NAME}"}` | same |
| `tools.allow` | permission rules are the user's; not written (reported `partial`) | `enabled_tools = […]` | policy rules are the user's; not written (reported `partial`) | same |
| off at a narrower level than a definition | no safe per-space disable; delivered by rewriting scopes (see the note below) | `enabled = false` in the project block | `"disabled": true` | `"enabled": false` |

Notes:

- **Codex cannot rename an environment variable** for a stdio server: `env_vars` forwards a variable under its own name. A definition that maps `K` from a differently named variable is reported `unsupported` on Codex with the reason, and the owner is told to name the variable `K`. Part B removes this limit (the launcher sets any name).
- **Claude Code has no per-space disable for a user-level entry** that MASP could write safely (`disabledMcpServers` is the user's own list). When a space is `off` for a connector that `all` or the host level defines, the installer stops writing the user-level entry and writes the connector at local scope for every other known space that should have it. This is the one place where the host shapes the delivery; the Agent-visible result equals the tree. Spike S1 checks the cost when many spaces exist; if it is poor, Claude Code reports `off` at space level as `unsupported` and the dashboard says so.
- **Unset variables** behave differently: Claude Code leaves the literal `${NAME}` text and warns, OpenCode substitutes an empty string, Codex forwards nothing. `masp-adapter doctor` checks that each referenced variable is set in the user's environment and warns that an app started from the desktop sees user-level variables, not shell-profile ones (spike S4).
- **OAuth connectors** (a remote server with no header): each host signs in for itself and stores its own token. MASP cannot provision that. Status shows `needs_sign_in` as a reminder on first delivery; MASP cannot observe whether the sign-in happened.

### 6.7 Ownership, conflicts and removal

- An entry is **MASP's** only if `install/connectors.json` lists it and the entry's current hash equals the recorded one.
- **Conflict**: the host already has an entry of that name that MASP did not write. MASP does not write, reports `conflict`, and the dashboard offers two actions for the owner: adopt the existing entry into the catalog (§6.9) or rename the catalog entry.
- **Modified**: an entry MASP wrote was edited by hand afterwards. MASP leaves it, reports `modified`, and stops managing it until the owner chooses "restore" or "keep mine".
- **Removal**: when resolution no longer yields an entry (it was retired, turned `off`, or its scope changed), the installer removes it only if it is still exactly what MASP wrote.
- Hosts sometimes add keys under a server entry (Codex writes `[mcp_servers.x.tools.*]` approval tables). The hash covers only the keys MASP writes, and removal leaves host-written sub-tables that the host owns, as the existing `masp` entry logic does.

### 6.8 When a change takes effect, and the prompt cache

| Host | New sessions | Open sessions |
|---|---|---|
| Claude Code | Have the connector | Keep their tool set; `/mcp` reconnect picks it up (whether a file edit is read mid-session is unverified, spike S1) |
| Codex | Have it after an app restart | Unchanged until restart |
| OpenCode | Have it | Documented to reload watched config; whether that re-sends tool definitions to open sessions is spike S3 |

The cost to guard against: a host that reloads its config in an open session and re-sends a changed tool list rewrites that whole conversation at the uncached price (the finding of LLD 14 §14). Claude Code and Codex defer MCP tools behind tool search, so a new connector does not change the head of the request. OpenCode is the risk. Rule: **if spike S3 shows that a config write changes the prefix of open OpenCode sessions, the installer holds OpenCode writes while any OpenCode session is inside its warm window (LLD 13) and applies them when none is, or at once when the owner chooses "apply now"**. The dashboard shows the held state.

Catalog edits are also coalesced: the watcher applies the catalog revision it sees, so ten quick edits produce one write per host.

### 6.9 Sharing a connector one host already has

This is the owner's starting point: Claude Code has it, the others do not.

- `masp-adapter doctor` and the dashboard gain a read-only **inventory**: for each host, the names and kinds of the MCP entries found at user level (never values, never `env` contents, never headers).
- "Share with all Agents" on an inventory row creates a catalog entry from that host's entry: command, arguments and URL are copied; every `env` value and header value is replaced by `{ "from_env": "<KEY>" }` and the owner is told which variables to set. No value is read into MainSpace in Part A.
- The original entry becomes MASP-managed on that host only if the owner confirms; otherwise it stays the user's and the same-named catalog entry reports `conflict` there, which is harmless: that host already has the tool.

### 6.10 Owner surface

**CLI** (`masp`, server package):

```
masp connector add <name> --scope all|host/<platform>|space/<path> (--command <cmd> [--arg …] | --url <url>) [--env KEY=from:NAME] [--header H=from:NAME]
masp connector off <name> --scope …
masp connector list [--effective --platform codex --space <path>]
masp connector retire <name> --scope …
masp connector import --from claude-code|codex|opencode <name> [--scope all]
```

**Dashboard**: a Connectors panel with the tree on the left (all, each host, each space that has a set), the entries of the selected set, and a matrix of connector by host with the status values `delivered`, `pending_restart`, `needs_sign_in`, `conflict`, `modified`, `partial`, `unsupported`, `blocked_by_policy`, `held`. Each connector row shows the number of Agents it reaches now. No value is ever shown, because none is stored.

## 7. Same contract, three deliveries

| | Claude Code | Codex | OpenCode |
|---|---|---|---|
| `all`, `host` level | `~/.claude.json` user scope | `~/.codex/config.toml`, managed block | `~/.config/opencode/opencode.jsonc` |
| `space` level | `~/.claude.json` local scope, no project file | `.codex/config.toml` in the project, trusted projects only | `.opencode/opencode.jsonc` in the project (or plugin hook, S3) |
| Takes effect | New session, or `/mcp` | App restart | New session; live reload under test |
| Variable reference | `${NAME}` | by name only (`env_vars`, `bearer_token_env_var`, `env_http_headers`) | `{env:NAME}` |
| Tool allow list | Not written | `enabled_tools` | Not written |
| Space `off` over a broader definition | By rewriting scopes (§6.6) | `enabled = false` | `disabled` / `enabled:false` |
| Machine policy | Allow and deny lists, managed file | Allowlist by name and identity | Policies by name |
| Tool name the model sees | `mcp__name__tool` | `mcp__` namespace | `name_tool` |

**Host limits recorded here**: Codex cannot rename a forwarded environment variable; Claude Code and OpenCode get no MASP-written tool allow list; Codex needs a restart; account connectors of claude.ai cannot be shared; OAuth sign-in happens once per host.

## 8. Security

- **Who can add a connector.** Only the owner, through the owner key or a dashboard session. No agent key reaches the connector routes. An Agent that could register a connector could run a command in every other session.
- **Command review.** `masp connector add` and the dashboard show the exact command, arguments and scope, and the number of Agents and hosts it will reach, before the write. A stdio command that does not pin a version (`npx pkg`, `@latest`, `uvx pkg` without `==`) gets a warning and needs `--allow-unpinned` (the rug-pull case: the package changes after approval).
- **Definition hash.** Each revision stores a hash; the delivery record names the revision. The ledger shows who changed what and when.
- **Tool poisoning.** In Part A the hosts connect directly, so MASP does not see tool descriptions and cannot pin them. This is stated, not solved. Part B's launcher sees `tools/list` and can pin a hash of the descriptions and alert on a change (§9.2).
- **No secret at rest in Part A.** The catalog, the ledger, the delivery records and the host files hold variable names. The API refuses literals that look like credentials.
- **Blast radius of `all`.** A connector at `all` reaches every session, including subagents, on every host. The confirmation text says so in numbers.
- **Config integrity.** Every write parses the file first, refuses on a parse error, writes atomically and records the hash, as the installer does today. A failed write leaves the file as it was and reports the error. (The `state.json` rename failure seen on 2026-11-27 must be fixed before this ships; see §13.)
- **Project files.** A managed block written into a project folder (§6.4, §6.5) is excluded from git through `.git/info/exclude`, never through the repository's `.gitignore`.
- **Remote MainSpace.** Delivery is disabled unless the installation is local (§6.2).

## 9. Part B — Credentials (outline, not approved)

The owner's direction: the design extends to secrets, and for an API credential **only an authorized Agent can pull it**; MainSpace knows each Agent by the SHA-256 hash of its key.

### 9.1 Grant tree

Credentials use the same tree, with deny by default and one more level:

```
all → host/<platform> → space/<key> → agent/<agent_id>
```

A credential is a named entry in a set, like a connector: a value (stored encrypted) or `off`. Lookup is narrowest first. A credential also carries its **destination**: the one connector it belongs to, or `any` for an API key an Agent uses in its own commands. A connector-bound credential is never released for another purpose.

### 9.2 Injection for connectors (the model never sees the value)

A definition value may be `{ "from_vault": "name" }`. A connector with such a value is delivered in **brokered** form: the host entry's command is MASP's own launcher,

```
node <data>/runtime/adapter-launcher.cjs connector <name>
```

and the launcher, at start: authenticates to MainSpace with the host's adapter credential, states its platform and working directory, receives the definition and the credential values it is entitled to under the tree, starts the real server with the environment set (stdio) or bridges stdio to the remote URL with the header added (http), and relays the protocol unchanged. The value lives in the launcher's memory and the server's environment only. The host config holds no secret and no variable name. This is the per-server proxy of ToolHive and Docker, without containers.

- Grants are checked **on every launch**, so a revoked grant takes effect at the next session.
- The launcher can identify its host and its space (working directory). Whether it can identify its exact Agent on each host is spike S6; until then, connector injection is granted at `all`, `host` and `space` level only.
- The launcher sees `tools/list`: it stores a hash of the tool names and descriptions per connector revision and reports a change (description pinning).
- Cost: one extra Node process per brokered connector per session. Connectors with no vault value stay in direct form (§6) for that reason. Spike S7 measures the memory.
- Brokered form also lifts two Part A limits: Codex variable renaming, and OpenCode's lack of a header command.

### 9.3 Pull for an Agent's own API use (single use, value out of the conversation)

For a credential with destination `any`, an Agent with a grant uses two steps:

1. `masp_secret_take {subspace_id: "common", name}` (the existing tool, a new reserved space name, so the tool list does not change). MainSpace checks the caller's bound identity against the grant tree and returns a **ticket**: opaque, single use, valid 60 seconds, bound to that Agent and name. Not the value.
2. The Agent runs its command through the launcher: `masp-adapter run --ticket <t> --as STRIPE_KEY -- node script.js`. The launcher redeems the ticket once, sets the variable for the child process only, and masks the value in the child's output.

The value never enters the model's context or the transcript. A ticket used twice fails and is reported, which exposes interception (Vault's response-wrapping property). Q8 asks whether a plain reveal into the conversation should exist at all for common credentials.

### 9.4 Storage and audit

- Values are encrypted with the existing server key (AES-256-GCM, the credential id and name as additional authenticated data), write-only through the owner API, never returned, never in a list, the dashboard or the ledger.
- Retiring a credential destroys the ciphertext and keeps the record (the one-time vault retirement mutation of LLD 09 already exists).
- Every release writes `credential.released` in the same transaction: Agent or launcher identity, platform, space, credential name, destination, decision, time. A release that cannot be logged does not happen.

## 10. Alternatives considered

**A. MASP as an aggregating proxy** (the relay exposes every connector's tools through the `masp` MCP entry). Rejected for Part A:
- The `masp` tool list would change whenever the catalog changes. Tools lead every request; the relay's rule is never to announce a changed list, because that voids the cache of every open conversation.
- The relay carries one call at a time and MainSpace would sit in the path of every tool call; an outage or a relay fault (two were found this week) would take every connector down.
- OpenCode has no relay; it would need a second implementation in process.
- Hosts' native handling is lost: per-tool permission prompts, tool search, output limits, OAuth sign-in.
- It is the stronger model for secrets and per-Agent control, which is why Part B uses a proxy per connector instead of one for all.

**B. Meta-tools** (`masp_tool_find`, `masp_tool_call`, fixed forever). Cache-safe, uniform, per-Agent identity already bound. Rejected as the main path because every call looks the same to the host's permission layer, the model must discover schemas by an extra call, and MainSpace is again in the data path. Kept as a possible later addition for one case: a connector the owner wants available on demand but not loaded anywhere.

**C. Always the brokered launcher, from the first release.** One stable host entry per connector and uniform secrets, but an extra process per connector per session on a machine that already runs short of memory, and MainSpace must be up for every session start. Kept for Part B, only where a vault value requires it.

**D. A container per connector** (Docker, ToolHive). The best isolation for third-party servers; rejected because MASP is self-hosted first and may not require a container engine (F-22). Noted as an option the owner can add by registering `docker run …` as the command.

## 11. Wire, data and documentation

- `@masp/shared`: `ConnectorDefinition`, `ConnectorEntry`, `ConnectorScope`, `DeliveryStatus`; id helper `con_`.
- MainSpace: `ConnectorService`, the routes of §6.1, schema v11 (two tables, additive, no data rewritten), dashboard panel, CLI `masp connector`.
- `@kfhfardin/masp-adapter`: watcher step, `install/connectors.json`, per-host translators next to `hosts/claude.ts`, `hosts/codex.ts`, `hosts/opencode.ts`, the inventory reader, `doctor` lines.
- Host adapters: no change in Part A (delivery is the installer's work; the hosts load the entries themselves).
- No change to the 22 tools, their descriptions, the context block or the MASP rules in Part A.
- Core functions (unit-test targets): `ConnectorService.resolve` (the tree), `translateConnector` (one definition to each host's entry), `planConnectorWrites` (ownership, conflict, modified, removal).
- Documents: `AGENTS.md` (scope, allowed mutations, id prefix), `packages/*/AGENTS.md`, `DEPLOY.md` (a Connectors section), `README.md` (roadmap row becomes a feature), HLD Appendix A.

## 12. Tests (proposals; each needs the owner's approval before it is written)

Unit, no approval needed: `resolveConnectors.test.ts` (the table of §5, tombstones, retired entries), `translateConnector.test.ts` (every row of §6.6 for each host and both OpenCode schemas, credential-looking literals refused), `planConnectorWrites.test.ts` (conflict, modified, removal only of unchanged entries).

Integration, status **pending**:

| Id | Exercises | Proves |
|---|---|---|
| I74 | `PUT`/`GET /v1/connectors`, retire, owner-only access, ledger events | The catalog and tree in MainSpace; an agent key is refused |
| I75 (`adapters/`, all three harnesses) | A fake stdio MCP server registered at `all`; watcher delivery; a new session lists and calls its tool | The same connector works on every host from one registration |
| I76 (`adapters/`, all three) | `host` and `space` sets, `off` at a narrower level, a space override | Each Agent gets exactly the set the tree gives |
| I77 | A hand-made entry of the same name; a hand edit of a delivered entry; retire | Conflict and modified are reported; MASP removes only what it wrote |
| M12 (manual) | Share an existing Claude Code connector with all hosts on the owner's machine | Import, restart notice on Codex, sign-in reminder |

## 13. Spikes before the build

| # | Question | Decides |
|---|---|---|
| S1 | Claude Code: does a local-scope entry in `~/.claude.json` load with no approval prompt; does an open session react to the file changing; cost of the scope rewrite for a space `off` | §6.3, §6.6 |
| S2 | Codex: project `.codex/config.toml` on the Windows desktop app (trust, merge with the user file, `enabled = false`), restart need, the working directory of a spawned stdio server | §6.4, Part B identity |
| S3 | OpenCode 2.3: does a config write reload open sessions and re-send tool definitions (measure with LLD 11 counters); can the plugin add MCP entries per directory at startup | §6.5, §6.8 |
| S4 | Which environment each host passes to a stdio server on Windows when started from the desktop | §6.6 |
| S5 | Context cost of one delivered connector with about 30 tools on each host (deferred or loaded) | Dashboard cost line, `tools.allow` |
| S6 | What a host-launched stdio process can learn about its session on each host | §9.2 grant level |
| S7 | Memory of one brokered launcher process | §9.2 |

Prerequisite outside this design: the installer's `install/state.json` write failed with `EPERM` on rename on 2026-11-27 and a resume then hung. The watcher step of §6.2 adds more writes through the same path, so that fault must be found and fixed first.

## 14. Decisions for the owner

| # | Decision | Recommendation |
|---|---|---|
| Q1 | Delivery model: native entries in each host's config (this design), or a MASP proxy | Native entries; reasons in §10 |
| Q2 | Tree semantics: each level is a set, the narrowest level that holds a name wins, `off` hides an inherited connector | Yes, as §5 |
| Q3 | May the installer write a managed block into a project folder (`.codex/config.toml`, `.opencode/opencode.jsonc`) for space scope on Codex and OpenCode, excluded from git | Yes; the alternative is no space scope on those two hosts until Part B |
| Q4 | A fourth level `host+space` ("only Codex Agents in masp") | Not now; add if a real case appears |
| Q5 | Space matching: exact directory, or a directory and everything under it | Exact, as Box 2 defines a space today |
| Q6 | Part A carries variable names only, so the owner sets each variable once in the user environment | Yes; values wait for Part B |
| Q7 | Unpinned commands: warn and require a flag, or refuse | Warn and require `--allow-unpinned` |
| Q8 | Part B: may a common credential ever be revealed into an Agent's conversation, or only through a ticket and the launcher | Ticket only |
| Q9 | Should Agents see a line naming the common tools they have, or a tool to list them | No in Part A: the tools are already in their tool list, and new text costs every request |
| Q10 | Order: build Part A alone first, or Part A and B together | Part A first, after the spikes |

## 15. Order of work (Part A)

1. Spikes S1 to S5; fix the installer state-write fault.
2. `@masp/shared` types; `ConnectorService.resolve` with its unit test.
3. Schema v11, routes, ledger events, `masp connector` CLI (I74).
4. Translators and `planConnectorWrites` with unit tests.
5. Watcher step, `install/connectors.json`, delivery reports, `doctor` (I75, I76, I77 on all three harnesses).
6. Inventory and import; dashboard panel (M12).
7. Documents, TESTING.md, release.

## 16. Sources

Gateways and distribution: MetaMCP (github.com/metatool-ai/metamcp, docs.metamcp.com), IBM ContextForge (github.com/IBM/mcp-context-forge, ibm.github.io/mcp-context-forge), Docker MCP Gateway and Toolkit (github.com/docker/mcp-gateway, docs.docker.com/ai/mcp-catalog-and-toolkit), ToolHive (github.com/stacklok/toolhive, docs.stacklok.com/toolhive), MCPHub (github.com/samanhappy/mcphub), MCPJungle (docs.mcpjungle.com), agentgateway (agentgateway.dev/docs), 1MCP (github.com/1mcp-app/agent, docs.1mcp.app), microsoft/mcp-gateway, sparfenyuk/mcp-proxy, Unla, mcp-router, Composio (docs.composio.dev).

Credentials: Claude Managed Agents vaults (platform.claude.com/docs/en/managed-agents/vaults), Infisical Agent Vault, OneCLI, CyberArk Secretless Broker, HashiCorp Vault (policies, response wrapping, audit, AppRole at developer.hashicorp.com/vault/docs), 1Password CLI secret references and service accounts, Doppler service tokens and config inheritance, GitHub Actions secrets, SOPS.

Host configuration: Claude Code (code.claude.com/docs/en/mcp, /managed-mcp, /permissions, /sub-agents), Codex (the MCP, config reference and managed configuration pages reached from developers.openai.com/codex, and github.com/openai/codex source), OpenCode (opencode.ai/docs/mcp-servers, /config, /migrate-v1, /policies, and the repository source).

Protocol security: modelcontextprotocol.io/specification/2025-06-18/basic/security_best_practices and /authorization; advisories GHSA-7f8r-222p-6f5g and GHSA-6xpm-ggf7-wc3p; Invariant Labs on tool poisoning.

Unverified items carried into spikes: whether Claude Code reads a config edit mid-session; Codex CLI hot reload and subagent inheritance; where OpenCode 2 stores OAuth tokens and whether its config reload covers MCP entries; Docker's secret storage location.
