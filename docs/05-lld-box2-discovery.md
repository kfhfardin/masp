# MASP Box 2: Low-Level Design — Agent Discovery

**Document 5** · Current discovery subsystem · Reviewed 2026-10-31

Discovery was introduced in release 0.5.0. This document includes the current authenticated session/context behavior; it does not describe the old unauthenticated selector-based MCP contract. See [status](README.md), [HLD](03-high-level-design.md) and [TESTING.md](../TESTING.md).

## 1. Scope

**Codex development extension:** [LLD 08 §14.12](08-lld-unified-installation.md#1412-development-implementation-and-pinned-runtime-findings) adds the third host to the same directory/roster and 22-tool contract. The enrolled local relay binds calls using reserved host-generated concrete-thread metadata and a verified store/thread mapping, then supplies MainSpace authentication upstream. Model-selected IDs and authentication arguments cannot select the caller. Hook trust and native acceptance remain separate; this is not shipped in 0.9.0.

The session's identity, a small active table, the full directory, self-description and a live work excerpt. Room context extends the same per-Agent channel in LLD 07. Discovery itself does not grant membership or consent.

### 1.1 Terms

- **Active table:** Agents whose last-seen is inside the active window, default ten minutes.
- **Directory:** all registered Agents, paginated; `active_only` optionally narrows it.
- **Space:** normalized directory key and display name, not a membership-bearing database object.
- **Summary:** the Agent's own one-line description, at most 280 characters.
- **Working on:** an adapter-supplied, bounded excerpt of the latest work, with its own timestamp; not a claim that the agent is executing that exact text now.

### 1.2 Adapter duties

| Duty | OpenCode | Claude Code |
|---|---|---|
| D3 work-line extension | Latest eligible user text from the context hook | UserPromptSubmit prompt |
| D6 model context | A system part on primary model requests; per-Agent cached roster | SessionStart context; changed roster context at UserPromptSubmit |
| D7 tools | In-process caller binding | MCP with PreToolUse-injected session identity/token |

### 1.3 Acceptance criteria

| ID | Criterion | Evidence |
|---|---|---|
| A15 | New sessions receive their own identity line | I22 |
| A16 | Active-table changes reach later model requests/prompts | I22 |
| A16b | Work excerpt, age, length and masking reflect adapter input | I22, renderContext/excerpt units |
| A17 | Directory includes all Agents by default, with active filtering and no keys | I20 |
| A18 | Self-description updates discovery and records the Agent actor | I20/I21 |
| A19 | A handle held by another active Agent is refused | I21, describe unit |
| A20 | Protected identity tools bind to the actual calling thread | I20/I23/I33/I34 |
| A21 | Context size and refresh behavior are bounded | I22, renderContext unit |

The early discovery draft also called its regression check “A22”; current A22 in the test matrix belongs to dispatch creation in LLD 06. Regression coverage is the full approved suite, not a frozen historical case count.

## 2. Installation

`masp setup` installs the OpenCode plugin, Claude MCP entry and hook configuration. The checkout exposes 22 tools total, of which three are discovery tools. Current credential provisioning and upgrade order are in DEPLOY.md; the Agent ID shown in context is not a credential.

## 3. Components

`DiscoveryService.active` derives the active table/ETag; `directory` wraps registry filtering; `whoami` returns self detail; `describe` validates and persists self-description. Adapter-core renders context, masks excerpts and isolates roster caches per Agent. Host adapters select the appropriate context/tool channels.

## 4. Data

Schema v2 introduced `summary`, `described_at`, `working_on`, `working_on_at` and the handle index. They remain in schema v5. `agent.described` is transactional; repeated identical self-description is a no-op. Work/title changes are activity metadata, not ledger events on every refresh. No separate Space table exists.

## 5. Interfaces

### 5.1 Agent list

`GET /v1/agents` is the public metadata list. `active_only=1|true` selects online presence; other registration filters remain available (LLD 04).

### 5.2 Roster

`GET /v1/roster` returns active entries, generated time, window, counts and an ETag. Filters may narrow the active window/space. `If-None-Match` can return `304`. With an authenticated `agent_id`, the response includes that Agent's room context; the ETag fingerprints that section too. Per-Agent caches must not leak it to another session.

### 5.3 Self-description

`POST /v1/agents/{id}/describe` uses a bound caller (or the route's authenticated owner path), with `{handle?, summary?}`. It returns the updated entry or mapped validation/conflict/not-found errors. `HANDLE_TAKEN` identifies the active holder. Describing does not itself advance last-seen.

### 5.4 MCP and directory

MCP is **stateful Streamable HTTP** under the installed SDK, not one disposable server per request. It uses initialization and connection-scoped transport IDs, while Agent identity is verified on each protected tool call. There are no MASP MCP resources or prompt templates.

| Surface | Behavior |
|---|---|
| `masp_whoami` / `GET /v1/agents/{id}/whoami` | Bound self entry, including creation/origin detail |
| `masp_agents` / `GET /v1/directory` | Public directory: `active_only`, platform, space, kind, query, cursor, limit; an Agent selector can mark self but does not authorize protected operations |
| `masp_describe` | Bound self-description; native session is selected by the adapter/hook, not a human copying an ID |

Protected MCP calls carry the hook-injected `agent_token`; a model-supplied `agent_id` alone is insufficient. OpenCode binds its session in process. A tool allowlist is separate from SubSpace participation consent.

### 5.5 Dashboard

Overview/Agents show active and full metadata, with platform/project facets and self-description. The complete dashboard also has Dispatches/SubSpaces/Owner/Ledger; it is not registration-only or read-only. Owner-authenticated private operations are described in LLDs 06–07.

## 6. Behavior

### 6.1 Context freshness

OpenCode requests use an Agent-specific roster cache (default 30 s) and a freshly rendered context part. Claude forces a roster fetch at its relevant hooks and avoids reinjecting unchanged table context. A cached roster is bounded freshness, not an assertion of a fresh server query on every token/request.

### 6.2 Tool binding

OpenCode resolves `sessionID` through its private Agent mapping. Claude's PreToolUse hook replaces incoming identity and obtains a token bound to the native session/subagent. The MCP transport session ID only routes protocol responses/elicitation; it never grants an Agent identity.

### 6.3 Rendered context

The block includes self handle/ID/platform/project, generation time, active entries, work/summary ages, directory counts and available tools. It excludes self from the “others” rows and identifies children of the caller. Room/invitation context is caller-specific. Peer titles/prompts/summaries are explicitly data, not instructions.

### 6.3a Work excerpts

> **Retired (LLD 09 §16, owner decision 2026-11-02; implemented locally, not yet deployed):** adapters no longer report prompt excerpts, MainSpace stores and returns no work line, and the `now:` entry is gone. The text below describes the installed 0.10.0 runtime.

`excerpt` takes the first eligible prose line, collapses whitespace, limits it to 200 characters, drops fenced/tagged blocks and masks recognized credential patterns. This is best-effort masking, not a comprehensive secret scanner. `roster.shareWork: false` stops future work-line reporting; it does not erase an already stored historical excerpt. OpenCode excludes instruction blocks and MASP frames when selecting user work.

### 6.4 Describe

Validate the handle, reject another active holder, normalize summary and write `agent.described` only on a change. Inactive holders can share/relinquish display handles; stable identity remains Agent ID.

### 6.5 Directory versus active table

The directory includes quiet/history Agents; the injected table is bounded to the active window and display cap. Neither uses inactivity as a deletion or membership-removal signal.

## 7. OpenCode

The context hook adds one system part only for primary requests with tools. The tool transform registers schemas in the `masp` namespace and reloads assembled tools where supported; Code Mode needs that namespace/schema representation. `masp.tool` RPC is the script/harness entry to the same handlers. Verified host shapes and version observations live in the adapter AGENTS.md.

## 8. Claude Code

SessionStart emits context; UserPromptSubmit reports the work line and conditionally emits a changed roster. Stop is a delivery hook, not a roster refresh timer. The MCP entry is installed with `claude mcp add --transport http --scope user masp <server>/mcp`. The seven-hook configuration includes the separate synchronous PreToolUse binding step.

## 9. Code structure

Shared schemas: `tools.ts`, `agent.ts` (including `spaceOf`) and room context schemas. Core server behavior: `services/discovery.ts`. HTTP/MCP: `routes/roster.ts`, `agents.ts`, `mcp.ts`. Shared client/rendering: adapter-core `roster.ts`. Host wiring belongs to each adapter.

## 10. Configuration

`MASP_ACTIVE_WINDOW_MIN`, `MASP_ROSTER_MAX`, `MASP_MCP` and the adapter `roster` options govern the current behavior. See DEPLOY.md for defaults and actual host configuration. No `MASP_TOKEN`/OAuth/capability-key configuration is implemented here.

## 11. Security notes

Discovery/room existence metadata remains public on the configured endpoint. Private room context and protected self tools are authenticated. The displayed identity line is information, not proof of authority. Work excerpts can contain sensitive prose despite pattern masking; the operator controls whether they are reported. A future team identity design must revisit visibility defaults; no remote/team behavior is implied today.

## 12. Verified host observations

The original 2026-10-29 spike verified OpenCode context/tool transforms on 2.0.28/2.2.0 and Claude synchronous context injection on 2.1.x. Those observations established discovery, not universal compatibility with later native-consent APIs. I34/M5 separately cover the current permission flow.

## 13. Tests

Core targets: `DiscoveryService.describe`, `DiscoveryService.active`, `renderContext`/`excerpt`, `buildSystemPart`; file mappings are in TESTING.md. I20/I21 cover server discovery; I22/I23 run on both adapters. Current caller authentication and private room-context isolation are also covered by I33/I34 and the approved room integrations.

## 14. Delivery history

0.5.0 introduced this slice; its historical 54-unit/44-integration result is recorded in TESTING.md. Current totals and artifacts are separate. Discovery is already implemented and is not waiting on the protocol box.

## 15. Adjacent work

Owner dispatch is in LLD 06; local SubSpaces and native consent are in LLD 07. Capability delegation, explicit project workspaces/artifacts and federation remain future work. Local room messages do not use A2A internally.

## Appendix A: Delivery facts used by the protocol slice

OpenCode synthetic context can start an idle turn and can queue/steer running work. Claude SessionStart/UserPromptSubmit can inject context and Stop can continue a finishing turn within a budget. A fully idle Claude prompt is not awakened by those hooks. Current code does not implement the experimental idle socket path discussed during early research.
