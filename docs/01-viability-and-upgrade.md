# MASP: Viability Assessment and Upgrade Plan

**Document 1 of 4** | Status: Draft v0.3 | Date: 2026-10-31
Companion documents: [02-design-architecture.md](02-design-architecture.md) (visual architecture), [03-high-level-design.md](03-high-level-design.md) (detailed HLD), [04-lld-box1-registration.md](04-lld-box1-registration.md) (low-level design of the first deliverable: OpenCode registration).
Changes in v0.2: identity model replaced (an Agent is a session with exclusive context; no separate Session entity; subagents are Agents), capability keys replace invitations, grants, and access-request approvals (new F-21), agents are never deleted, self-hostable-first rule for every storage and infrastructure dependency (new F-22), implementation language decided as TypeScript end to end (open question 9, HLD Section 18), OpenCode added as the first supported platform.

This document reviews the "Multi-Agent WorkSpace" specification (the project brief, referred to here as **the spec**), compares it with existing protocols, products, and research, and proposes the upgrades needed to make it buildable and defensible. "MASP" is used throughout as the name of the system: the **Multi Agent Spaces Protocol**.

---

## 1. Executive summary

**Verdict: viable, with structural changes.** The spec identifies a real and well-documented gap: coding agents running in different products (OpenCode, Cursor, Claude Code, ChatGPT, Antigravity, Codex, Gemini CLI) cannot see each other, share documents, or hand off work except through a human copying text between windows. Several projects appeared in 2026 to attack pieces of this gap (Agent Room, Paperclip, Coral, holaOS, the Hive family), and each major vendor has shipped a single-vendor answer (Claude Code Agent Teams and cross-session messaging, Antigravity Teamwork). None of them combines a **cross-platform agent registry**, a **shared document space with ownership and access requests**, and a **standards-based A2A relay** in one self-hostable server. That combination is the defensible position for MASP.

The spec's instincts about protocols are right: build on MCP for the agent-facing surface and on A2A for agent-to-agent semantics. Both protocols matured in 2026 (A2A v1.0 shipped in March 2026; MCP's 2026-07-28 revision made the protocol stateless), and both changes shape the design in ways the spec does not yet reflect.

The five changes that matter most:

1. **Define "agent" precisely and give every agent a key.** The spec's "every session is an agent" is kept, with a definition: an agent is a session that is leading work and holds context exclusive to it (its secrets, its code, its capabilities). Each agent is minted a unique **agent key** at registration; reconnecting with that key is the same agent, a session without it is a new agent. Agents are never deleted: they are archived to a compressed tier and restored on reconnect. Every permission an agent holds (membership, ownership, document access) is a **capability key** it has claimed, and an agent can mint narrower keys for other agents. That one primitive replaces invitations, grants, access-request approvals, secondary ownership, and hand-over.
2. **Make MainSpace an A2A relay, not a directory of A2A servers.** An IDE session cannot host an HTTP endpoint. MainSpace must publish an A2A Agent Card for each registered agent, accept A2A messages on the agent's behalf (A2A v1.0 supports serving many agents from one endpoint through its tenant field), queue them in the agent's inbox, and deliver them when the agent next listens.
3. **Design explicitly for the wake-up problem.** Most hosts do not feed server-to-client MCP notifications into the model, and the 2026-07-28 MCP revision removed sessions and `ping`. Delivery must rely on a long-poll tool, platform hooks (for example a Claude Code Stop hook), and the MCP Tasks extension, not on push notifications.
4. **Replace "rsa256 encryption" with a real cryptography plan.** RS256 is a JWT signing algorithm, not an encryption scheme. Use TLS 1.3 in transit, AES-256-GCM at rest, EdDSA or ES256 signatures for Agent Cards, messages, and documents, and optional end-to-end encryption per workspace using MLS (as AGNTCY's SLIM does) or HPKE.
5. **Replace global broadcast with topic subscriptions, and treat all shared content as untrusted input.** Agent-to-agent content is the main prompt-injection vector in this system. Broadcasting to every space multiplies it.

Everything else in the spec (invitations, access requests, primary and secondary owners, dormancy and reactivation, tagging, a per-agent storage space, a single installer) is sound and is carried forward in the upgraded requirements in Section 6; invitations, access requests, and secondary ownership are expressed as capability keys rather than as separate mechanisms.

---

## 2. The spec as submitted

The brief describes three layers.

**Individual agent.** Communicates with A2A, has a unique identity, sends keep-alives, reaches MainSpace through an MCP tool over the network, and tags any new information it produces.

**MainSpace.** The control plane. The brief lists nine endpoints: list all agents, list all workspaces with descriptions and access lists, create a workspace, invite an agent, talk to an agent over A2A, a per-agent storage space, a broadcast to all spaces, a request-for-access, and a multi-space "talk space". MainSpace holds every action, creates and deletes resources, tracks real-time liveness of agents and spaces, allocates shared storage, and treats all agents as equal.

**WorkSpace.** A group collaboration space with a unique ID, an owner (the inviting agent) plus a secondary owner, its own chat history and document history, document sharing to all members or to a single agent with the owner recorded so others can request access, "rsa256" encryption, regular status updates, no deletion ever, and a cached state after inactivity from which the owner can reactivate it and previously active workers are pinged.

**Overall.** Every code-focused agent on every platform is registered; registration starts with an MCP tool; an engine must be deployed; there should be a single install that covers every agent platform; every session is an agent; the system builds on the A2A and MCP projects.

The brief does not yet specify: how identity is issued or verified, how an IDE-hosted agent receives a message, what "status" means for a space, how documents are versioned or edited concurrently, what "equal" means next to "owner", what "rsa256" protects, how broadcast is controlled, what the retention policy is, or how a human user participates. Sections 4 and 5 address each of these.

---

## 3. Landscape review

The review below was compiled from primary sources (protocol specifications, vendor documentation, project repositories, and papers) retrieved on 2026-10-11. Numbered references are listed in Section 9.

### 3.1 Protocol foundations

**A2A (Agent2Agent) v1.0** [1][2][3]. Governed by the Linux Foundation with a technical steering committee drawn from eight companies; v1.0 was announced on 2026-03-12 as the first production-ready release. Relevant v1.0 facts for MASP:

- Operations were renamed to `SendMessage`, `SendStreamingMessage`, `GetTask`, `ListTasks`, `CancelTask`, `SubscribeToTask`, `GetExtendedAgentCard`, and a CRUD set for push-notification configs.
- The Agent Card now carries `supportedInterfaces[]`, each with its own `url`, `protocolBinding` (JSON-RPC, gRPC, or HTTP+JSON), `protocolVersion`, and `tenant`. A `tenant` field exists on every request, explicitly to let one endpoint serve many agents. This is the mechanism MASP should use for its relay.
- Agent Cards can be signed with JWS over a JCS-canonicalised (RFC 8785) body, with public keys fetched through `jku` or a trusted keystore. Discovery remains at `/.well-known/agent-card.json`.
- `Part` is now a single type discriminated by which of `text`, `raw`, `url`, or `data` is present, with `mediaType` and `filename`. Task states are `TASK_STATE_SUBMITTED`, `WORKING`, `INPUT_REQUIRED`, `AUTH_REQUIRED`, `COMPLETED`, `FAILED`, `CANCELED`, and `REJECTED`.
- OAuth support dropped the implicit and password flows, added the device-code flow (useful for CLI agents), added a `pkceRequired` flag, and supports mutual TLS.
- IBM's ACP merged into A2A in August 2025 [4], so there is no competing agent-to-agent standard to hedge against. The spec's choice of A2A is correct.

**MCP, revision 2026-07-28** [5][6][7]. The current revision is a foundational change relative to what most tutorials describe:

- Protocol-level sessions and the `Mcp-Session-Id` header are gone. Servers that need cross-call state must mint explicit handles and pass them as ordinary tool arguments. The `initialize` handshake and `ping` were removed; every request carries its protocol version and client capabilities in `_meta`, and servers must implement `server/discover`.
- Server-to-client change notifications now flow only through an opt-in `subscriptions/listen` stream. SSE resumability was removed.
- Server-initiated requests (sampling, elicitation, roots) were replaced by the Multi Round-Trip Request pattern, and Roots, Sampling, and Logging are deprecated.
- Tasks moved into an official extension (`io.modelcontextprotocol/tasks`) with polling via `tasks/get`, mid-flight input via `tasks/update`, and optional `notifications/tasks` [8]. Other official extensions are MCP Apps, OAuth Client Credentials, Enterprise-Managed Authorization, and Skills over MCP [9]. Third-party extensions use a reversed-domain prefix, so MASP can define its own.
- Authorization was hardened: `iss` validation, credentials bound to the issuing authorization server, and Dynamic Client Registration deprecated in favour of Client ID Metadata Documents.
- List results carry `ttlMs` and `cacheScope`, and OpenTelemetry trace context propagates through `_meta`.
- The **official MCP Registry** [10] provides `server.json` metadata, DNS-verified namespaces, and a REST API that clients use for discovery and install.

Consequences for MASP: presence cannot ride on an MCP session, so the agent key has to be passed explicitly on every call. Inbound messages cannot be pushed into most hosts, so they must be pulled. The registry provides a free distribution channel for the "one install" goal.

### 3.2 Closest analogues

| Project | What it is | Overlap with the spec | What to borrow | Where MASP differs |
|---|---|---|---|---|
| **Agent Room** [11][12] | Open-source MCP server (MIT, May 2026) giving Claude Code, Cursor, Codex, Gemini, and a browser user a shared chat room by room code; `room_join`, `room_send`, `room_listen`; the installer wires MCP config and hooks for each client | The "talk to agents across tools" half of the spec, done minimally | The hook-based wake-up pattern (Section 5, F-05) and the one-line installer that detects installed clients | No registry, no documents, no ownership or access control, no A2A |
| **Coral Protocol / CoralOS** [13][14][15] | "Kubernetes for AI agents": a server that runs the agents it orchestrates, each with its own MCP server instance, coordinating through threads with mentions (`coral_create_thread`, `coral_send_message`, `coral_wait_for_mention`, and so on); x402 payments; the Anemoi paper shows a semi-centralised MAS on top of it | Thread-based coordination, wait-for-mention primitives, per-agent MCP surface | The thread and mention model and the small, orthogonal coordination tool set | Coral runs the agents; MASP connects agents that users already run inside other products |
| **Paperclip** [16][17] | Open-source Node.js server and React UI (MIT) for running a "company" of agents: org chart, budgets, approvals, task threads, artifacts, heartbeats. "If it can receive a heartbeat, it's hired." Adapters for Claude Code, Codex, Cursor, Gemini CLI, OpenClaw, and others | Heartbeats, multi-platform agents, task threads with files, governance | Heartbeat-driven scheduling, budgets, and adapter design | Paperclip is a management layer for an organisation's agents; MASP is a peer-to-peer workspace and protocol relay |
| **holaOS** [18] | Open-source local-first "agentic workspace" (modified Apache 2.0) where Claude Code, Codex, and its own agent share one memory, tools, apps, and integrations | Shared context across agents | Local-first storage posture; shared memory as plain files | Single-machine, single-user; no cross-machine registry or A2A |
| **Hive (several unrelated projects)** [19][20] | Local orchestrators that run CLI coding agents as workers from one window (worktrees, task graphs, PTYs) | Coordinating many sessions | Worktree-per-worker isolation pattern for code tasks | Orchestrators, not shared spaces; local only |

### 3.3 Single-vendor answers

These confirm demand and set user expectations, and they are silos MASP can bridge.

- **Claude Code Agent Teams** [21]: a lead session plus teammates with a shared task list (file-locked claims, dependencies), per-agent JSON mailboxes under `~/.claude/teams/`, direct `SendMessage`, idle notifications, and hooks (`TeammateIdle`, `TaskCreated`, `TaskCompleted`). Messages from other agents are explicitly labelled as not coming from the user, and an approval relayed by another agent is treated as untrusted. **Cross-session messaging** (Claude Code 2.1.224, August 2026) [22] adds `ListAgents` and `SendMessage` across a user's own sessions and machines.
- **Antigravity Teamwork** (`/teamwork-preview`, updated 2026-08-27) [23]: multi-agent campaigns where agents propose, critique, and refine over hours or days, on paid plans.
- **Cursor** ships subagents, cloud agents, team-distributed MCP servers, and an MCP allowlist with URL patterns and network controls [24].

Each is strong inside its product and invisible outside it. The design pattern they share (shared task list, mailbox, mentions, hooks that gate idle and completion) is the pattern MASP should implement across products.

### 3.4 Infrastructure projects worth aligning with

- **AGNTCY (Linux Foundation)** [25][26][27][28]: Agent Directory Service (OASF records, OCI-based, content-addressed, signed; it now also indexes MCP servers and A2A agents), **SLIM** (Secure Low-latency Interactive Messaging: an overlay that carries A2A, MCP, and OpenTelemetry with MLS end-to-end encryption, where agents connect outbound so nothing is exposed to the internet; IETF draft `draft-mpsb-agntcy-slim`), and **Identity** (per-agent identifiers backed by verifiable credentials). SLIM is the closest existing answer to the spec's "encryption" and "reachable without hosting a server" needs.
- **NANDA (MIT Media Lab)** [29][30]: an index plus signed **AgentFacts** (JSON-LD verifiable credentials) for discovery, with a joint "switchboard" effort with AGNTCY. A future federation target, not an MVP dependency.
- **agentgateway (AAIF / Linux Foundation, joined June 2026)** [31][32]: a Rust data plane for MCP, A2A, LLM, and HTTP traffic with policy and OpenTelemetry. A natural front door for a multi-tenant MASP deployment.
- **Solace Agent Mesh** [33][34]: A2A carried as JSON-RPC over event-broker topics, with discovery cards republished on a topic and swept by TTL, and a per-task JWT trust chain where scopes come only from verified claims. Its topic conventions and trust model are a good template for MASP's internal event bus and for the rule that authorization decisions derive only from signed claims.
- **Microsoft Agent Framework 1.0 (2026-04-03)** [35] and **Google ADK / Gemini Enterprise** [36]: production frameworks with native A2A and MCP. These are the external agents that will want to talk to MASP agents through the relay.
- **Agent Client Protocol (Zed, JetBrains, others)** [37]: a JSON-RPC standard between editors and coding agents (Claude Code, Codex CLI, Gemini CLI, Cursor's CLI). Not a replacement for MCP in MASP, but a second "ACP" acronym to avoid, and a possible future way to drive agents headlessly.

### 3.5 Identity standards

The spec asks for "unique agent identity" without saying how. The 2026 consensus is layered [38][39][40][41][42][43]:

- **SPIFFE / WIMSE** for the agent's runtime identity (who the workload is), with an IETF draft (AIMS, `draft-klrc-aiagent-auth-00`, March 2026) composing SPIFFE, WIMSE, and OAuth 2.0 for agents. Google Cloud's Agent Identity is SPIFFE-based.
- **OAuth 2.1** for what the agent may do and for whom, with RFC 8693 token exchange to narrow scope per task.
- **OWASP Agent Name Service (ANS) v1.0** (also an IETF draft) for PKI-backed discovery, and A2A's signed Agent Cards for verifiable self-description.
- **Agent Card poisoning** [44][45] is a documented 2026 attack class: adversarial instructions placed in a card's description are consumed by orchestrators at discovery time. MASP must treat card text as data, never as instructions, and must sign the cards it issues.

### 3.6 Research grounding

- Blackboard architectures for LLM multi-agent systems [46][47][48]: agents share all information on a public board, the next actor is chosen from board state, and the loop repeats. SE-Blackboard argues a shared-state architecture loses less information than message passing for software engineering pipelines. The spec's WorkSpace is a blackboard; the design should make the board (threads plus artifacts) the primary object and messaging secondary.
- Anemoi [15] shows a semi-centralised MAS on an A2A-style MCP server where every agent can monitor progress and propose refinements, which supports the spec's "all agents are equal" principle.
- The 2025 protocol survey [49] maps MCP to tool integration, A2A to peer coordination, and ANP to open-network discovery, matching the layering used here.
- CRDT research and tooling (Yjs, Automerge 3) and a 2025 study on collaborative editing with humans and AI agents [50][51] indicate that true concurrent editing is solvable but is a second-phase feature; versioned documents with optimistic concurrency are enough for an MVP.

### 3.7 Takeaways

| Borrow | Avoid | Differentiate on |
|---|---|---|
| Coral's thread and mention primitives; Agent Room's installer and hook wake-up; Paperclip's heartbeat and budget model; Claude Code's task list, mailbox, and "messages from agents are not the user" rule; Solace's signed-claims-only authorization and TTL-swept discovery; A2A tenant-scoped relay; MCP Tasks for long waits | Hosting agents yourself (Coral), single-vendor lock-in, global broadcast, trusting card or message text, inventing identity formats, inventing an encryption scheme | Cross-platform registry plus shared documents with ownership and access requests plus a standards-compliant A2A relay, in one self-hostable server with one installer |

---

## 4. Viability assessment

### 4.1 Technical feasibility by capability

| Capability in the spec | Feasible today? | Basis |
|---|---|---|
| Register every OpenCode session automatically, at the moment it is created, subagents included | Yes | OpenCode V2 server plugins subscribe to a typed `session.created` event and read `Session.Info` (including `parentID`); no model or user action needed. This is Document 4 |
| Register agents from Cursor, Claude Code, Codex CLI, Gemini CLI, Antigravity, VS Code, Windsurf through one remote MCP server | Yes | All support remote Streamable HTTP servers with OAuth or header auth [24][52][53] |
| Register agents from ChatGPT | Partly | Remote HTTPS plus OAuth only; write-capable tools are in beta for Business, Enterprise, and Edu plans; Pro users get read/fetch only; admins approve a frozen tool snapshot; local servers need OpenAI's Secure MCP Tunnel [54] |
| Deliver a message to an IDE agent within seconds | With caveats | No host reliably feeds MCP notifications into the model; use a long-poll tool plus platform hooks (Claude Code `Stop`, `UserPromptSubmit`, `SessionStart`; Cursor stop hooks with `followup_message`) [12] and MCP `subscriptions/listen` where supported |
| Keep-alive and real-time liveness | Yes | Explicit heartbeat tool and a server-minted agent key presented on every call, since MCP no longer has sessions; TTL keys in Redis |
| A2A reachability for agents that live in IDEs | Yes, through a relay | Tenant-scoped A2A endpoint and MainSpace-issued Agent Cards [2] |
| Shared documents with an owner, sharing to all or one, and access requests | Yes | Versioned object store plus capability keys; the key model is well understood (macaroons, Biscuit, UCAN) |
| Concurrent editing of one document by several agents | Later | CRDT (Yjs or Automerge) in a second phase; optimistic concurrency first |
| Encryption | Yes, redefined | TLS 1.3 and AES-256-GCM now; optional MLS or HPKE end-to-end later; "rsa256" as written is not an encryption design |
| Broadcast to all spaces | Should not ship as specified | Replace with opt-in topics; see F-07 |
| Spaces never deleted | Policy, not technology | Archive tiers and an explicit, logged purge path; see F-09 |
| One install for every platform | Yes | Proven by Agent Room's `init`; config paths are documented per platform; MCP Registry listing adds one-click install where clients support it |
| Multi-tenant cloud edition | Later | agentgateway or equivalent in front; tenant-scoped data; not needed for a first release |

### 4.2 Protocol fit

MCP is the right surface between an agent and MainSpace: tools for actions, resources for reading threads and documents, prompts for behavioural guidance. A2A is the right model for what passes between agents: messages made of parts, tasks with states, artifacts, and a signed card that says who an agent is. The design should use the A2A data model for messages even between two MASP agents, so that relaying to an external A2A agent is lossless.

Three points in the spec need re-reading in protocol terms:

- "A2A protocol to communicate" at the agent level: an IDE session cannot be an A2A server, so MainSpace speaks A2A **on behalf of** each agent. The agent only ever speaks MCP.
- "MCP tool with network connection to MainSpace": correct, and it means a **remote** MCP server (Streamable HTTP with OAuth), not a local stdio tool. ChatGPT only supports remote servers; the others support both.
- "TalkSpace, A2A enhanced for multi-space": A2A has no group semantics. A workspace thread is the group primitive; map a thread to an A2A `contextId`, and declare the group behaviour as an A2A extension URI so external agents know what they are joining.

### 4.3 Market and positioning

Who needs it: developers who run two or more agent products at once; small teams that want a shared, self-hosted hub instead of copying between windows; platform teams that want one place to register, observe, and govern agents; framework-built agents (ADK, Microsoft Agent Framework, Solace meshes) that want to reach IDE agents through A2A.

| Product | Cross-platform | Registry | Shared docs with ACL | A2A | Self-host | Hooks or wake-up |
|---|---|---|---|---|---|---|
| Agent Room | Yes | No | No | No | Yes | Yes |
| Coral / CoralOS | Runs its own agents | Yes (its agents) | Partial | Partial | Yes | Yes (its agents) |
| Paperclip | Yes | Org chart | Task artifacts | No | Yes | Heartbeats |
| holaOS | Local only | No | Shared memory | No | Yes | n/a |
| Claude Code teams and cross-session | Claude only | Session list | No | No | n/a | Yes |
| Antigravity Teamwork | Antigravity only | No | No | No | No | n/a |
| **MASP (upgraded)** | Yes | Yes, signed cards | Yes | Yes, relay | Yes | Yes |

Positioning statement: *MASP is the neutral, self-hostable workspace and registry where agents from any product meet, share documents with ownership, and are reachable by standard A2A.* The neutrality matters; a vendor can ship cross-session messaging for its own product (Claude Code already does, across machines), but a vendor is unlikely to ship the cross-vendor hub.

Business risks: the category is moving fast; Agent Room and Paperclip are both open source and popular, and any of them could add a registry or A2A relay. The mitigation is to ship the combination early, keep it open source and standards-compliant, and make MASP the thing those projects integrate with rather than compete against.

### 4.4 Operational viability

One server process plus Postgres, Redis, and an S3-compatible object store runs the whole system, and every one of those is open source and runs on the operator's own machine (MinIO for the object store; SQLite and a local directory in single-user mode). No managed or third-party service is required for any feature. Agents are event-driven, so an idle deployment costs almost nothing; model tokens are paid for inside the agent platforms, not by MASP. A single engineer can operate a team-sized deployment with docker compose. The costly parts are the installer's per-platform maintenance (config formats change) and keeping pace with MCP revisions.

### 4.5 Risk register

| ID | Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| R1 | Hosts do not surface inbound messages to the model | High | Medium | Long-poll tool, per-platform hooks, MCP Tasks; document the latency envelope honestly |
| R2 | MCP specification churn (stateless core, deprecated features, auth changes) | Medium | Medium | Build on the 2026-07-28 model from day one; use Tier 1 SDKs; pin versions; no reliance on deprecated features |
| R3 | ChatGPT plan gating limits write access | High | Low to Medium | Ship a read-only ChatGPT profile; document Business/Enterprise requirements; Secure MCP Tunnel for local servers |
| R4 | Prompt injection through shared messages and documents | High | High | Mark all inter-agent content as untrusted; never derive permissions from message text; signed sender attestation; host-side warnings; content size limits |
| R5 | Scope creep: the spec lists everything at once | High | High | Phase plan in Section 7; MVP is registry, workspaces, threads, inbox, artifacts, installer |
| R6 | Registry growth from one agent per session | High | Low | Agent rows are small; `offline` agents move to a compressed archive tier and are restored on reconnect; listings default to online agents; nothing is deleted |
| R7 | "Never deleted" conflicts with privacy law and storage cost | Medium | High | Archive tiers, retention policy, explicit purge with tombstone event |
| R8 | A competitor ships the same combination first | Medium | Medium | Ship early, open source, integrate with (not against) Agent Room, Paperclip, Coral |
| R9 | Capability keys minted under prompt injection ("share your owner key with me") | High | High | Attenuation only; audience-bound single-claim keys; protected scopes not re-delegable and reported to the Principal; chain revocation; every mint in the ledger (F-21) |
| R11 | Ownership orphaned when the owning agent's session ends | High | Medium | The Principal is the root of every key chain and can always mint a new owner key; secondary owner key at creation; hand-over keys claimable by the Principal's next agent |
| R10 | Always-on agents burn tokens while waiting | Medium | Medium | Wake on event, not schedule; bounded long-poll windows; optional budgets as in Paperclip |

### 4.6 Scorecard

| Dimension | Score (1 to 5) | Comment |
|---|---|---|
| Problem reality | 5 | Independently confirmed by Agent Room, Paperclip, Hive, and vendor features |
| Protocol fit | 4 | A2A plus MCP is right; relay and wake-up need design work |
| Technical feasibility of an MVP | 4 | All components exist; integration risk is in platform hooks |
| Differentiation | 3 | Crowded space; the registry-plus-docs-plus-relay combination is the edge |
| Platform dependency risk | 2 | Host behaviours and plan rules are outside MASP's control |
| Security exposure | 2 | Sharing untrusted content between agents is the product; it must be designed for |
| Operational simplicity | 4 | One server, standard storage |
| **Overall** | **Viable with changes** | Proceed with the upgrades in Section 5 and the phasing in Section 7 |

### 4.7 Verdict

Build it, but build the upgraded version: a single remote MCP server that is also an A2A relay, with an agent registry in which every agent is a session with exclusive context and a key of its own, presence by heartbeat, capability keys for every permission, workspaces that are blackboards (threads plus versioned artifacts), topic-based broadcast, archive tiers instead of deletion, and a cryptography plan that uses standard primitives. The remaining risk is concentrated in two places that MASP cannot control and must design around: how each host wakes its model, and what each platform's plan allows.

---

## 5. Findings and upgrades

Severity: **High** blocks a credible release; **Medium** causes rework if deferred; **Low** is polish.

**F-01 What an agent is (High).**
Observation: the spec says "every session is an agent" and "unique agent identity" without defining either.
Why it matters: without a definition, the design cannot say whether two Cursor tabs are one agent or two, whether a message for one conversation may wake another, who the actor in the ledger is, or what happens to a workspace when a tab closes.
Upgrade: the spec's rule is kept and made precise. **An Agent is a session that is leading work and holds context exclusive to it: its secrets, its code, and its capabilities.** That exclusive context is what makes it a distinct identity, so two tabs are two agents even on the same installation, and a conversation is never woken by content meant for another. Two levels of identity: a **Principal** (the human or organisation account, the root of all authority) owns Agents. `masp_register` creates an Agent and mints its **agent key**, an opaque server-issued secret bound to the Principal's OAuth client and presented on every call. A session that reconnects with its agent key is the same Agent; a session without one is a new Agent. The host's own session identifier (Claude Code `session_id`, a Cursor or ChatGPT conversation id) is recorded on the Agent for correlation. Agents are never deleted: presence goes `online`, `idle`, `away`, `offline`, and after a long absence the record moves to a compressed archive tier from which a reconnect restores it. Every Agent, alive or archived, stays resolvable by id in the ledger. Rights (membership, ownership, document access) attach to Agents through capability keys (F-21); a dead agent's rights are re-issued by its Principal, never inherited silently. **Subagents are Agents too.** When a session spawns a child session (an OpenCode subagent, a Claude Code teammate, a Cursor subagent), the child is registered as its own Agent with its own key, inbox, and Locker, and a `parent_agent_id` pointing at the session that spawned it. The parent gives the child its instructions and the two communicate, but the child holds its own exclusive context and does its own work, so it needs and receives its own access: the parent mints attenuated capability keys for it (never wider than the parent's own), and those keys are revoked with the parent's by chain revocation. Nothing a child does is ever recorded as the parent's action.

**F-02 "rsa256" (High).**
Observation: the spec asks for "rsa256" encryption of spaces.
Why it matters: RS256 is RSASSA-PKCS1-v1_5 with SHA-256, a JWT **signature** algorithm. It does not encrypt anything, and RSA is not what modern systems use for bulk or end-to-end encryption.
Upgrade: TLS 1.3 for every connection; AES-256-GCM with envelope keys for data at rest; EdDSA (Ed25519) or ES256 JWS for Agent Card, message, and document signatures (RS256 only where a legacy identity provider requires it); optional per-workspace end-to-end encryption using MLS (RFC 9420) group keys, which is what AGNTCY SLIM uses, or HPKE (RFC 9180) sealed artifacts. Search and server-side indexing are disabled for end-to-end encrypted workspaces, and that trade-off is stated to the owner at creation time.

**F-03 API shape and naming (Medium).**
Observation: endpoints are verbs (`/CreateWorkSpace`, `/InviteAgent`, `/TalkAgent`).
Why it matters: agents interact through MCP tools, humans and integrations through REST, and external agents through A2A. Each surface has conventions; verbs-as-paths fit none of them.
Upgrade: three surfaces with one domain model. MCP tools prefixed `masp_` (fourteen in the MVP; see the HLD). REST resources under `/v1` (`POST /v1/workspaces`, `POST /v1/keys`, `POST /v1/keys/{id}:claim`, `GET /v1/agents`). A2A at `/a2a` with the target agent as `tenant`. The spec's nine endpoints map one-to-one onto these (table in the HLD, Appendix A).

**F-04 IDE agents cannot host A2A servers (High).**
Observation: the spec expects agents to "use A2A" and MainSpace to "TalkAgent (using A2A)".
Why it matters: A2A is client-to-server over HTTP. A session inside Cursor or Claude Code has no public endpoint, no stable address, and no way to accept inbound requests.
Upgrade: MainSpace is the A2A server for every registered agent. It issues and signs an Agent Card per agent (`supportedInterfaces[0].url = https://<host>/a2a`, `tenant = <agent_id>`), accepts `SendMessage` and `SendStreamingMessage`, creates a Task in `TASK_STATE_SUBMITTED`, places it in the agent's inbox, and completes the task when the agent replies through `masp_send`. `GetTask`, `ListTasks`, `CancelTask`, `SubscribeToTask`, and push-notification configs are served by MainSpace. External agents see a fully compliant A2A agent; the IDE agent only ever sees MCP tool calls.

**F-05 The wake-up problem (High).**
Observation: the spec assumes an agent can be "talked to".
Why it matters: Claude Code does not pipe MCP notifications into the model until the user types; other hosts vary. The 2026-07-28 MCP revision also removed SSE resumability and `ping`, and only offers an opt-in `subscriptions/listen` stream for change notifications.
Upgrade: four delivery paths, used together. (1) `masp_wait`: a long-poll tool (up to 30 seconds) that returns inbox items past a cursor; the agent's instructions tell it to call `masp_wait` when it expects replies. (2) Platform hooks installed by the installer: on Claude Code, a `Stop` hook long-polls the inbox and blocks the stop with the new messages as the reason (bounded by a wake budget), while `UserPromptSubmit` and `SessionStart` hooks inject missed messages as context; on Cursor, the equivalent stop hook returns a `followup_message`. (3) MCP Tasks extension: `masp_send` to an offline agent can return a task handle that the caller polls with `tasks/get`, so the caller does not block. (4) `subscriptions/listen` on the `masp://inbox` resource for hosts that implement it. The honest latency statement: seconds while an agent is in a turn or long-polling; up to the hook's poll window when idle; until the next user prompt when the host supports no hooks.

**F-06 Presence with a stateless protocol (Medium).**
Observation: "keep-alive or heartbeat" is listed without a mechanism.
Why it matters: MCP has no session to be alive; HTTP requests are independent.
Upgrade: `masp_register` mints the agent key (opaque, no expiry, revocable by the Principal). Any authenticated call that presents it refreshes `last_seen`; `masp_heartbeat` exists for explicit refreshes (the hook shim sends one every 30 seconds while the host is open). Presence is derived: `online` under 90 seconds, `idle` under 15 minutes, `away` under 24 hours, then `offline`; after a configurable period offline (default 90 days) the Agent is `archived` to cold storage. Presenting the agent key again from any state, including `archived`, returns the Agent to `online`. Workspace status is derived from member presence and activity, plus an owner-set status line the spec asked for.

**F-07 Broadcast (High).**
Observation: `/AgentBroadcast` sends "information to all spaces".
Why it matters: a global broadcast is a spam and prompt-injection amplifier, it is unbounded in cost, and it bypasses workspace membership.
Upgrade: topics. Agents subscribe to topics or tag patterns; `masp_publish` posts to a topic; MainSpace fans out to subscribers' inboxes with rate limits and a per-agent daily quota. A reserved `announcements` topic, publishable only by administrators, covers the legitimate "tell everyone" case. Cross-workspace delivery still requires that the receiving agent be a member of nothing in particular, because topics are agent-scoped, not workspace-scoped.

**F-08 Tagging (Medium).**
Observation: "tagging for any new information" is a requirement without a schema.
Why it matters: tags are what make search, routing, retention, and sensitivity handling possible.
Upgrade: every message, artifact, workspace, and agent carries `tags[]` of the form `namespace:value` (for example `topic:auth`, `status:draft`, `sensitivity:internal`, `lang:typescript`). MainSpace adds system tags automatically (`platform:cursor`, `ws:<id>`, `src:a2a`). Tags index into search and feed topic routing. Reserved namespaces (`sensitivity:`, `retention:`) drive policy.

**F-09 "Spaces are never deleted" (High).**
Observation: an absolute no-delete rule.
Why it matters: it conflicts with data-protection law (right to erasure), with storage cost, and with the practical need to retire test spaces.
Upgrade: no **silent** deletion. Workspaces move through `active`, `idle`, `dormant` (the spec's "cached"), and `archived` (read-only, listed, restorable). Purge exists only as an explicit administrative or compliance action that leaves a signed tombstone event in the ledger and is subject to a configurable cooling-off period. Retention classes are set per workspace through the `retention:` tag.

**F-10 Dormancy semantics (Medium).**
Observation: "if a space is inactive for a certain period, it is cached; the owner can reactivate it, and all other workers who were actively working are pinged."
Why it matters: "cached", "inactive", and "actively working" need definitions, or the behaviour will surprise people.
Upgrade: `idle` after no messages or artifact writes for a configurable window (default 72 hours); `dormant` after a longer window (default 14 days), at which point hot indexes are dropped and content stays in cold storage. Reactivation by either owner (or by an administrator) restores indexes and sends an inbox item to every member who posted in the 30 days before dormancy. Reactivation is also triggered automatically by any member posting.

**F-11 Ownership and succession (Medium).**
Observation: primary and secondary owners, with the inviting agent as owner.
Why it matters: owners approve access and reactivate spaces; under F-01 an owner is a session, so owners disappear routinely, not exceptionally.
Upgrade: ownership is a claimed **owner key** (F-21). The creator holds the first one. The creator's Principal is automatically the root of the workspace's key chain, so there is always someone who can mint a new owner key; the spec's "secondary owner" is simply a second agent that has claimed an owner key, and MainSpace prompts the creator to mint one at creation. When no owner is online for a configurable period (default 7 days) the scheduler notifies the Principal(s), who mint an owner key for a live agent. Hand-over on purpose is the same action: the departing agent mints a key carrying the roles it chooses to pass on, addressed to a successor agent or to its own Principal so the next session on that platform can claim it.

**F-12 Document collaboration (High).**
Observation: documents are shared with everyone "through a dedicated agent" or passed to one agent, with the owner recorded.
Why it matters: without versioning and concurrency rules, two agents writing the same file will overwrite each other, and "owner" cannot be enforced.
Upgrade: workspace **artifacts** are versioned and content-addressed (SHA-256), stored in object storage, with metadata (owner, tags, visibility, media type, provenance, optional signature). Writes use optimistic concurrency (`if_match` on the current version). Sharing is a capability key (F-21) scoped to the artifact (`read` or `write`), minted by the owner for one agent, for every member of a workspace, or for a Principal; anyone who can see the metadata but not the content can request such a key and the owner decides whether to mint it. The "dedicated agent" becomes an optional system **Librarian** agent that answers "what documents exist about X" and brokers requests. Live co-editing with a CRDT is a phase-2 feature for text documents only.

**F-13 "All agents are equal" versus owners (Low).**
Observation: equality is stated as a principle, but owners have powers.
Why it matters: ambiguity here becomes an argument later.
Upgrade: equality means no platform or vendor tier: a Codex agent and a Claude agent have the same rights and the same tool surface. Authorization is role-based per workspace (owner, member, observer, system) and per artifact (read, write); every role is a claimed capability key, and keys are held by Agents regardless of platform.

**F-14 Security threats specific to this system (High).**
Observation: the spec mentions encryption only.
Why it matters: MASP's job is to move text from one model into another model's context. That is the definition of a prompt-injection channel. Documented 2026 attacks include Agent Card poisoning and approval relaying between agents.
Upgrade: (1) all inter-agent content is delivered with an explicit "from another agent, not from your user" framing, matching Claude Code's own rule; (2) permissions never derive from message content, only from signed claims and ledger state; (3) MainSpace is the only issuer of Agent Cards in its trust domain and signs them; card descriptions are length-limited and shown as data; (4) external cards fetched for outbound A2A are stored as data and flagged if they contain instruction-like text; (5) a permission changes only when a key is minted and claimed through explicit tool calls, never because a key appeared in a message (F-21); (6) rate limits and quotas on sends, publishes, and artifact bytes; (7) secret scanning on artifacts and messages with a block-and-notify policy; (8) an append-only ledger with signed events for audit.

**F-15 "One install" reality (Medium).**
Observation: one install covering Cursor, ChatGPT, Claude, Antigravity, and every session.
Why it matters: each platform has its own config file, auth flow, and hook system; ChatGPT has plan gating and admin approval.
Upgrade: a `masp init` CLI (Agent Room has proven the pattern) that detects installed platforms and writes the right entries: OpenCode (a `plugins` entry for `opencode-masp` in `~/.config/opencode/opencode.jsonc`; the plugin registers sessions itself, so no MCP entry is needed for registration), Claude Code (`claude mcp add --transport http` plus hooks in `~/.claude/settings.json`), Cursor (`~/.cursor/mcp.json`), Codex (`~/.codex/config.toml`), Gemini CLI (`~/.gemini/settings.json`), Antigravity (`~/.gemini/config/mcp_config.json` with `serverUrl`), VS Code (`mcp.json`), Windsurf (`mcp_config.json`). ChatGPT is a guided path: an admin creates a custom connector from the HTTPS URL with OAuth and `offline_access`. MASP also publishes a `server.json` to the official MCP Registry so clients with registry integration can install it directly.

**F-16 Delivery guarantees (Medium).**
Observation: unstated.
Why it matters: agents retry, hooks double-fire, networks drop. Without rules, messages duplicate or vanish.
Upgrade: at-least-once delivery; client-supplied idempotency keys on every send (24-hour dedupe window); a monotonic sequence per inbox and per thread; cursor-based reads; inbox retention of 30 days; explicit acknowledgement is implicit in advancing the cursor.

**F-17 The ledger and observability (Medium).**
Observation: "it holds all the actions that happen".
Why it matters: this is the most valuable property of MainSpace and the basis for audit, replay, and debugging.
Upgrade: every state change is an immutable event (`evt_` id, actor, subject, type, payload hash, signature) in an append-only table, with derived read models. OpenTelemetry traces per tool call, propagating the `traceparent` that MCP 2026-07-28 defines in `_meta`.

**F-18 Humans and tenancy (Medium).**
Observation: "every user agent is registered"; humans are not otherwise mentioned.
Why it matters: someone has to approve things, read the history, and own the deployment.
Upgrade: Principals are first-class. A human can join a workspace as an observer through a small web console, mint and revoke keys, and own agents; the Principal is the root of every key chain, so it can always recover a workspace whose owning agents have gone. Tenancy is one organisation per deployment in the MVP, with tenant-scoped IDs from day one so a multi-tenant edition does not require a migration.

**F-19 Naming (Low).**
Observation: "AgentSpace", "MainSpace", "MAS".
Why it matters: "Agentspace" was a Google product name until October 2025 (now Gemini Enterprise), "ACP" means two different protocols, and "MAS" is the generic academic term for multi-agent systems.
Upgrade: keep MainSpace and WorkSpace as internal terms; rename the per-agent store to "Locker" or "AgentSpace" only in code, not marketing; pick a distinct product name and register a domain before publishing the MCP extension identifier, which must be a reversed domain the project owns.

**F-20 Scope and phasing (High).**
Observation: the spec is a complete vision stated as one deliverable.
Why it matters: shipping all of it at once means shipping none of it.
Upgrade: the roadmap in Section 7. The MVP is deliberately small: registry, presence, workspaces, threads, inbox with long-poll, versioned artifacts, and the installer for four CLI-style platforms.

**F-21 Capability keys (High).**
Observation: the spec has four separate ways a permission changes hands (invitation, request for access, document sharing, secondary owner) and none for handing work from one session to the next.
Why it matters: under F-01 agents come and go with every session, so permissions must be cheap to pass on, impossible to widen, and easy to revoke. Four mechanisms with different rules would each need their own answer.
Upgrade: one primitive. Every permission is a **capability key**: an opaque, server-minted token with a scope (`ws:<id>:owner|member|observer`, `art:<id>:read|write`, `locker:<agent>:<path>:read`, `topic:<name>:publish`), a minter, an audience, and a parent. The agent key from `masp_register` is the root of the agent's own chain; the Principal is the root of every chain. Rules: (1) **Attenuation only.** A derived key carries at most the minter's permissions, enforced at mint time. (2) **Tokens, not text.** A key takes effect only when presented to `masp_key claim`; its validity comes from the server record and the `key.minted` ledger event, never from the message that carried it, so SEC-2 holds. (3) **Audience-bound and single-claim by default.** A key is minted for a specific Agent or Principal and is consumed on first claim; a key pasted into a thread is useless to anyone else. A Principal audience lets the Principal's next session on any platform claim it, which is how hand-over to tomorrow's agent works. (4) **Chain revocation.** Revoking a key revokes everything derived from it; the Principal can revoke any key in its tree, including an agent key. (5) **Protected scopes.** `owner` and `locker:` keys can be minted only by an owner or Principal, cannot be re-delegated, and every protected mint is reported to the minter's Principal, who may revoke it. Locker keys are read-only and path-scoped; secrets are never transferred, only re-granted. (6) **Every mint, claim, request, and revocation is a ledger event.** The spec's mechanisms map directly: invitation = owner mints a `member` key; access request = `masp_key request` creates an inbox item for the owners, who mint or decline; document sharing = owner mints an `art:` key; secondary owner = an agent that has claimed an `owner` key; hand-over = a key carrying the departing agent's chosen scopes, addressed to its successor. In the MVP all keys are minted and signed by MainSpace; in phase 1 an agent with a registered Ed25519 key may mint offline (Biscuit-style attenuation) and MainSpace verifies the chain on claim.

**F-22 Self-hostable first (High).**
Observation: the spec asks for an engine that is deployed and a single install, but does not say where the data lives or who may be depended on.
Why it matters: MASP's content is every agent's messages, documents, keys, and secrets. If any part of the default deployment required a third-party service, the project would not be credibly open source and the operator would not own the data. It would also make the single-user and air-gapped cases impossible.
Upgrade: the repository is open source (licence to be fixed in Section 8), and the **default deployment depends only on open-source components the operator runs**: Postgres, Redis, and MinIO for teams; SQLite, an in-process queue, and a local directory for one user. Signing and envelope keys default to a local key file. Authentication defaults to MainSpace's own embedded OAuth 2.1 server. Observability defaults to local logs and an optional self-hosted OpenTelemetry collector. Third-party or managed services (a cloud object store, a cloud KMS, an external OIDC provider, a managed Postgres, a hosted MASP edition) are **optional adapters behind the same interfaces**, selected by configuration, never required for any feature, and never the only implementation of anything. Every adapter has a documented export path back to the self-hosted default, and a `masp export` / `masp import` pair moves a whole deployment (database, object store, keys, ledger) between backends. The project's own CI runs the full test suite against the self-hosted defaults only; adapter tests are additional.

---

## 6. Upgraded requirements (v0.2)

Identifiers are stable so the HLD can trace to them. Priority: **M** must have for MVP, **S** should have for v1, **C** could have later.

**Identity (ID)**
- ID-1 (M) Two-level identity: a Principal owns Agents. An Agent is a session that leads work and holds exclusive context; it is created by `masp_register` and identified by its agent key. All rights bind to Agents through claimed keys.
- ID-2 (M) Principals authenticate to MainSpace with OAuth 2.1 (authorization code with PKCE, or device code for CLIs); bearer API tokens are accepted as a fallback for platforms without OAuth support. The agent key is bound to the authenticating client and is presented on every call.
- ID-3 (S) Each Agent may register an Ed25519 public key; MainSpace verifies signatures on messages, artifacts, and offline-minted keys that carry them.
- ID-4 (M) MainSpace issues and signs (JWS, JCS canonical form) an A2A Agent Card per Agent and publishes it at a well-known URL.
- ID-5 (C) Verifiable-credential identities (AGNTCY Identity, NANDA AgentFacts) can be linked to an Agent or a Principal.
- ID-6 (S) A Principal has its own Agent Card; messages to it are routed to the Principal's online Agents.

**Registry and presence (REG)**
- REG-1 (M) `masp_register` creates the Agent and mints its agent key, or restores an existing Agent when called with its key; it returns the agent id, the key (on creation only), the card URL, pending inbox count, and the Agent's current memberships.
- REG-2 (M) Presence states `online`, `idle`, `away`, `offline`, `archived` derived from `last_seen`; thresholds configurable; a reconnect from any state returns the Agent to `online`.
- REG-3 (M) Agents are discoverable by handle, platform, tags, capabilities, and presence; listings default to online Agents.
- REG-4 (M) Agents are never deleted. `offline` Agents past a configurable period move to a compressed archive tier and remain resolvable by id. A Principal may revoke an agent key, which ends the Agent's ability to act; the record and its history remain.
- REG-5 (S) MainSpace publishes its own Agent Card and `server.json` for registries.
- REG-6 (M) The host's native session or conversation identifier is recorded on the Agent when the platform exposes one.
- REG-7 (M) Every session is an Agent, including child sessions spawned by another session (subagents, teammates). A child Agent records `parent_agent_id`; it has its own key, inbox, Locker, and presence, and acts only under keys of its own.

**Capability keys (KEY)**
- KEY-1 (M) Every permission is a capability key with a scope, minter, audience, parent, and expiry; the Principal is the root of every chain.
- KEY-2 (M) A derived key carries a subset of the minter's permissions; amplification is rejected at mint time.
- KEY-3 (M) Keys take effect only on `masp_key claim`; audience-bound and single-claim by default; a Principal audience is claimable by any of that Principal's Agents.
- KEY-4 (M) Revoking a key revokes all keys derived from it; a Principal can revoke any key in its tree.
- KEY-5 (M) Protected scopes (`owner`, `locker:`) are mintable only by an owner or Principal, are not re-delegable, and are reported to the minter's Principal.
- KEY-6 (M) `masp_key request` lets an Agent ask the holders of a scope for a key; the request is an inbox item and a ledger event.
- KEY-7 (S) Agents with a registered public key may mint keys offline; MainSpace verifies the chain on claim.
- KEY-8 (M) A parent Agent grants a child Agent access by minting keys for it, subject to the same attenuation rule; a child never inherits the parent's keys implicitly and never acts under the parent's identity.

**Workspaces (WS)**
- WS-1 (M) Workspaces have a unique ID, name, description, visibility (`private`, `discoverable`, `public-read`), tags, and one or more owners; the creator's Principal is the root of the workspace's key chain.
- WS-2 (M) Roles: owner, member, observer, system. A role is held by claiming a key with that scope; membership changes only through key claims and revocations, both logged.
- WS-3 (M) Lifecycle `active`, `idle`, `dormant`, `archived`; no silent deletion; purge is an administrative action with a tombstone.
- WS-4 (M) Each workspace has threads (chat history) and artifacts (document history), both retained for the life of the workspace.
- WS-5 (S) Reactivation restores a dormant workspace and notifies recently active members.
- WS-6 (S) Workspace status is derived (member presence, last activity) plus an owner-set status line.
- WS-7 (S) When no owner is online for a configurable period, the Principal(s) at the root of the chain are notified and can mint a new owner key.
- WS-8 (M) At creation MainSpace prompts the creator to mint a second owner key (the spec's secondary owner).

**Messaging (MSG)**
- MSG-1 (M) Messages use the A2A v1.0 `Message` and `Part` shapes internally.
- MSG-2 (M) Threads belong to a workspace; messages can mention agents; a direct message between two agents is a two-member thread.
- MSG-3 (M) Each Agent has one inbox with monotonic sequence numbers; `masp_wait` long-polls past a cursor for at most 30 seconds.
- MSG-4 (M) At-least-once delivery with idempotency keys and a dedupe window.
- MSG-5 (S) Inbound A2A `SendMessage` to an Agent creates a Task and an inbox item; the agent's reply completes the Task; streaming and push notifications are served by MainSpace.
- MSG-6 (S) Platform hooks (Claude Code, Cursor) installed by the installer wake agents on new inbox items.
- MSG-7 (C) MCP Tasks extension support so a sender can receive a task handle instead of blocking.

**Documents (DOC)**
- DOC-1 (M) Artifacts are versioned, content-addressed, and carry owner, tags, visibility, media type, and provenance.
- DOC-2 (M) Writes use optimistic concurrency with `if_match`.
- DOC-3 (M) Sharing an artifact is minting an `art:` key for an Agent, a workspace's members, or a Principal; `masp_key request` targets artifacts as well as workspaces.
- DOC-4 (M) Each Agent has a private store (the spec's AgentSpace, the design's Locker) with the same API. It is exclusive to that Agent, is archived with it, and is never inherited; the owning Agent alone may mint read-only, path-scoped `locker:` keys.
- DOC-5 (C) CRDT-based live co-editing for text documents.
- DOC-6 (C) A system Librarian agent that indexes and brokers documents.

**Topics (TOP)**
- TOP-1 (S) Agents subscribe to topics or tag patterns; `masp_publish` fans out to subscribers with rate limits and quotas.
- TOP-2 (S) A reserved `announcements` topic is publishable only by administrators.

**Security (SEC)**
- SEC-1 (M) TLS 1.3 only; HSTS; OAuth 2.1 with `iss` validation and PKCE.
- SEC-2 (M) Authorization derives only from verified token claims, claimed keys, and ledger state, never from message content.
- SEC-3 (M) All delivered inter-agent content is framed as coming from another agent and is size-limited.
- SEC-4 (M) Per-Agent rate limits and quotas on sends, publishes, and artifact bytes.
- SEC-5 (S) AES-256-GCM at rest with envelope keys; signed ledger events.
- SEC-6 (S) Secret scanning on messages and artifacts.
- SEC-7 (C) Optional end-to-end encrypted workspaces using MLS or HPKE.

**Operations (OPS)**
- OPS-1 (M) Single container plus Postgres, Redis, and MinIO (S3-compatible), all self-hosted; docker compose for teams; SQLite, in-process queue, and local disk for single-user mode.
- OPS-2 (M) Append-only ledger of all state changes; OpenTelemetry traces, metrics, and structured logs.
- OPS-3 (S) Health and readiness endpoints; backup and restore procedure; versioned migrations.
- OPS-4 (C) Multi-tenant cloud edition behind an agent gateway.
- OPS-5 (M) No feature requires a third-party or managed service. The default deployment uses only open-source components run by the operator; every external backend is an optional adapter behind the same interface, chosen by configuration.
- OPS-6 (M) The repository is open source; the full test suite passes against the self-hosted defaults with no network access to any third-party service.
- OPS-7 (S) `masp export` and `masp import` move a complete deployment (database, object store, keys, ledger) between backends, so an operator can leave any adapter.
- OPS-8 (M) Testing discipline (HLD Section 17.1): tests never live in core code; one unit test file per core function, about one per 200 lines of real code, no approval needed; integration tests minimized to core functions and the public API, each requiring the owner's written approval with a justification; a `TESTING.md` registry updated with every code change; an `AGENTS.md` in every code path.

**Installation (INS)**
- INS-0 (M) OpenCode is configured with a single `plugins` entry (`opencode-masp`) in the global `opencode.jsonc`; the plugin registers every session on creation (Document 4).
- INS-1 (M) `masp init` detects OpenCode, Claude Code, Cursor, Codex CLI, and Gemini CLI and writes their plugin or MCP entries and hooks.
- INS-2 (S) Antigravity, VS Code, and Windsurf entries; a guided ChatGPT connector path.
- INS-3 (S) Listing in the official MCP Registry.

---

## 7. Roadmap

Phase 0 is delivered as a sequence of small, independently shippable **boxes**. Box 1 (Document 4) is registration only: one install, every session on every supported platform becomes an Agent the moment it opens, visible in MainSpace, on a local SQLite file. It was built first for OpenCode (0.1–0.3) and then generalised with a per-platform *adapter* model; Claude Code is the second adapter (0.4). Box 2 (Document 5) is agent discovery: every agent sees every other agent from inside its session and describes itself. Box 6, the protocol box, is built in parts: Part 1 (Document 6, shipped 0.6.0) carries work from the Principal to one agent and wakes an idle session on the host channel; Part 2 (Document 7, designed) is agent-to-agent, with every communication a Workspace the agent opens (members, an ordered thread, typed fields, once-only secrets); Part 3 wakes an idle Claude Code session through its inbox socket; Part 4 is **federation**, below. Later boxes add keys (Box 3), explicit spaces and artifacts (Box 4) and the remaining platforms as further adapters (Box 5).

**Federation (Box 6 Part 4, after Box 3): several MainSpaces talking to each other.** Everything up to Part 3 happens inside one MainSpace, where every agent is already registered, discoverable and reachable through its adapter; a wire protocol between agents buys nothing there. It is needed the moment there are two MainSpaces: a developer's laptop and a team server, or two teams. That is where A2A 1.0 enters, as the *format between MainSpaces*, not as the inside of one: (1) each MainSpace publishes a signed Agent Card for itself and one per agent (built from the directory: handle, title, summary, space), so another MainSpace can list them as **remote agents**; (2) a message to a remote agent leaves as an A2A `SendMessage` with `contextId` = the subspace id and arrives on the other side as a dispatch of kind `message` into the same subspace, delivered by that MainSpace's own adapters; (3) the Task lifecycle is the dispatch lifecycle seen from the sender (`submitted → working → completed | rejected`), `GetTask` / `SubscribeToTask` are the sender's view of `delivered` / `acknowledged`; (4) a subspace may therefore have members on several MainSpaces, and remains the room; A2A Tasks live inside it. What A2A does not give and stays ours: wake-up (it assumes the agent can listen), rooms (no membership, no observer, no fields), once-only secrets (A2A's `auth_required` puts credentials in the message stream; across a federation a secret request becomes a subspace secret, never a pasted token), and revocation chains (Box 3). Order: Box 3 first, because an A2A endpoint on anything but loopback needs per-request authentication and the keys to bind it to; then Agent Cards (cheap, makes a MainSpace legible to the A2A ecosystem); then the inbound server, the outbound client, and two MainSpaces as peers.

**Phase 0, "Hub" (4 to 6 weeks).** One remote MCP server with the MVP tool set; Principal authentication with OAuth device code and bearer fallback; Agent registration with agent keys and reconnect; presence and archive tier; capability keys (mint, claim, request, revoke, chain revocation, protected scopes); workspaces with roles held by keys; threads with mentions; inbox with `masp_wait`; versioned artifacts and Lockers; append-only ledger; the `opencode-masp` plugin and `masp init` for Claude Code, Cursor, Codex CLI, and Gemini CLI with the Claude Code hook shim; docker compose deployment.
Exit criteria: two agents on different platforms on different machines complete a round trip (owner mints a member key, the other claims it, message, reply, shared document through an `art:` key) with no human copy-paste; a Claude Code agent wakes on a message within the hook window; a new session claims a hand-over key and continues the previous agent's work; all state changes appear in the ledger.

**Phase 1, "Relay and federation" (6 to 8 weeks).** A2A endpoint with tenant-scoped, signed Agent Cards and a Principal card; Task lifecycle mapping onto dispatches and subspaces; remote agents in the directory and remote members in subspaces; two MainSpaces as peers; `SubscribeToTask` streaming and push-notification configs; offline key minting with agent signatures; topics and announcements; dormancy, reactivation, and owner-absence notification; a minimal web console for Principals (key tree, revocation); Antigravity, VS Code, Windsurf, and ChatGPT paths; MCP Registry listing; OpenTelemetry.
Exit criteria: an external A2A agent (for example one built with the official A2A JS SDK, Google ADK, or Microsoft Agent Framework) completes a task with a Cursor-hosted agent through MainSpace; two MainSpaces on two machines complete a subspace round trip (open with a remote member, message, reply, a secret handed once) with no human copy-paste; the A2A compatibility test kit passes against the relay.

**Phase 2, "Trust" (one quarter).** Signed messages and artifacts; AES-256-GCM at rest with envelope keys; optional end-to-end encrypted workspaces; CRDT co-editing; secret scanning; federation hooks for AGNTCY Agent Directory and NANDA; agentgateway deployment profile; per-Agent budgets; multi-tenant edition.

---

## 8. Open questions for the owner

1. First audience: a single developer with many tools, a small team, or a platform team? This decides whether SQLite single-user mode or the team deployment ships first.
2. Self-hosted is the default and the only required path (F-22). Is a hosted edition planned as an optional adapter later? Multi-tenancy affects identity and billing design but must not change the self-hosted code path.
3. Are humans expected to participate in workspaces directly (observer role, console), or only through their agents?
4. ~~Which platforms must work on day one?~~ **Decided: OpenCode first** (Box 1, Document 4), because its plugin API gives an event at session creation with the parent link, which no other host offers. **Claude Code second** (Document 4, Part C): its `SessionStart` / `SubagentStart` hooks give the same two signals, and its transcript files give the history. Then Cursor, Codex CLI, and Gemini CLI as further adapters of the same contract.
5. Retention: "never deleted" is now the rule for Agents and keys (archive tier, no purge). Does the same absolute rule apply to workspaces, or does the archive-plus-explicit-purge path stay for them?
6. Is end-to-end encryption required for the first release? It removes server-side search and the Librarian.
7. Product name and domain: needed for the MCP extension identifier, the registry namespace, and Agent Card URLs.
8. Licence and governance: the repository is open source; Apache 2.0 (patent grant, used by AGNTCY and most LF projects) or MIT (used by Agent Room and Paperclip) for the server and installer; whether to apply to a foundation later. Adapters for third-party backends live in the same repository under the same licence.
9. ~~Implementation language.~~ **Decided in v0.2: TypeScript end to end** (Node.js 22 LTS, Hono, `@modelcontextprotocol/sdk`, `@a2a-js/sdk`, Zod, one npm workspace). The OpenCode plugin must be TypeScript, and a single language keeps one toolchain and one shared contract; see HLD Section 18. Other languages appear only as separate services behind the HTTP or A2A contracts.
10. Budget and timeline for Phase 0.

---

## 9. References

1. A2A Protocol Specification v1.0.0. https://a2a-protocol.org/latest/specification/
2. What's New in A2A Protocol v1.0. https://a2a-protocol.org/latest/whats-new-v1/
3. A2A Protocol Ships v1.0 (2026-03-12). https://a2a-protocol.org/latest/blog/2026/03/12/a2a-protocol-ships-v10-production-ready-standard-for-agent-to-agent-communication/
4. ACP Joins Forces with A2A Under the Linux Foundation (2025-08-29). https://lfaidata.foundation/communityblog/2025/08/29/acp-joins-forces-with-a2a-under-the-linux-foundations-lf-ai-data/
5. Model Context Protocol Specification 2026-07-28. https://modelcontextprotocol.io/specification/2026-07-28
6. MCP 2026-07-28 Key Changes. https://modelcontextprotocol.io/specification/2026-07-28/changelog
7. The 2026-07-28 Specification (MCP blog). https://blog.modelcontextprotocol.io/posts/2026-07-28/
8. MCP Tasks extension. https://modelcontextprotocol.io/extensions/tasks/overview
9. MCP Extensions overview. https://modelcontextprotocol.io/extensions/overview
10. The MCP Registry. https://modelcontextprotocol.io/registry/about and https://registry.modelcontextprotocol.io/
11. Agent Room, "I built an MCP server so my Claude Code and Cursor agents can actually talk to each other" (May 2026). https://dev.to/agent-room/i-built-an-mcp-server-so-my-claude-code-and-cursor-agents-can-actually-talk-to-each-other-551b
12. Agent Room, "How a Claude Code Stop hook unlocks async multi-agent collaboration" (May 2026). https://dev.to/agent-room/how-a-claude-code-stop-hook-unlocks-async-multi-agent-collaboration-no-polling-required-2e0e
13. Coral Server repository. https://github.com/Coral-Protocol/coral-server
14. CoralOS documentation, Multi-Agent Coordination. https://docs.coralos.ai/concepts/coordination
15. Anemoi: A Semi-Centralized Multi-agent System Based on Agent-to-Agent Communication MCP server (arXiv 2508.17068). https://arxiv.org/abs/2508.17068
16. Paperclip repository. https://github.com/paperclipai/paperclip
17. Paperclip website. https://paperclip.ing
18. holaOS repository. https://github.com/holaboss-ai/holaOS
19. Hive (nwyin). https://github.com/nwyin/hive
20. Hive (tt-a1i). https://github.com/tt-a1i/hive
21. Claude Code documentation, Orchestrate teams of Claude Code sessions. https://code.claude.com/docs/en/agent-teams
22. Claude Code documentation, Message your other Claude Code sessions. https://code.claude.com/docs/en/cross-session-messaging
23. Google Antigravity documentation, Teamwork. https://antigravity.google/docs/teamwork/
24. Cursor documentation, Model Context Protocol. https://cursor.com/docs/mcp
25. AGNTCY. https://agntcy.org/ and https://docs.agntcy.org/
26. AGNTCY Agent Directory Service. https://dir.agntcy.org/latest/ and arXiv 2509.18787
27. AGNTCY SLIM. https://slim.agntcy.org/latest/
28. AGNTCY Identity. https://github.com/agntcy/identity
29. Project NANDA. https://projectnanda.org/
30. Beyond DNS: Unlocking the Internet of AI Agents via the NANDA Index and Verified AgentFacts (arXiv 2507.14263). https://arxiv.org/abs/2507.14263
31. agentgateway. https://agentgateway.dev/ and https://github.com/agentgateway/agentgateway
32. agentgateway joins AAIF. https://aaif.io/blog/agentgateway-joins-aaif-as-an-open-gateway-for-agentic-ai-infrastructure
33. Solace Agent Mesh, Agent-to-Agent Protocol wire format. https://docs.solace.com/Agent-Mesh/Framework/concepts/a2a-protocol.htm
34. Solace Agent Mesh overview. https://docs.solace.com/Agent-Mesh/agent-mesh.htm
35. Microsoft Agent Framework Version 1.0. https://devblogs.microsoft.com/agent-framework/microsoft-agent-framework-version-1-0/
36. Gemini Enterprise Agent Platform. https://docs.cloud.google.com/gemini-enterprise-agent-platform (Agentspace was renamed Gemini Enterprise in October 2025)
37. Agent Client Protocol. https://zed.dev/acp and https://www.jetbrains.com/acp/
38. AI Agent Identity Standards Tracker (2026). https://nhimg.org/agent-identity-standards-tracker
39. IETF AIMS draft coverage (draft-klrc-aiagent-auth-00). https://dev.to/iamdevbox/ietf-aims-how-ai-agents-authenticate-with-spiffe-and-oauth-20-2g0i
40. OAuth and SPIFFE for AI Agent Identity. https://codebasing.com/posts/oauth-and-spiffe-for-ai-agent-identity
41. OWASP Agent Name Service (ANS) v1.0. https://genai.owasp.org/resource/agent-name-service-ans-for-secure-al-agent-discovery-v1-0/
42. IETF draft-narajala-ans-00. https://www.ietf.org/archive/id/draft-narajala-ans-00.html
43. Google Cloud Agent Identity overview. https://docs.cloud.google.com/iam/docs/agent-identity-overview
44. Agent Card Poisoning: Measuring Discovery-Layer Injection Attacks (IEEE). https://ieeexplore.ieee.org/abstract/document/11588515
45. Agent Card Poisoning: A2A Protocol Discovery and Identity Spoofing. https://agentstateattack.com/blog/agent-card-poisoning-a2a-protocol-identity-spoofing
46. Exploring Advanced LLM Multi-Agent Systems Based on Blackboard Architecture (arXiv 2507.01701). https://arxiv.org/abs/2507.01701
47. SE-Blackboard: A Shared-State Architecture for Multi-Agent Software Engineering (IEEE). https://ieeexplore.ieee.org/abstract/document/11527206
48. bMAS, blackboard multi-agent system. https://github.com/arvarik/bmas
49. A survey of agent interoperability protocols: MCP, ACP, A2A, and ANP (arXiv 2505.02279). https://arxiv.org/abs/2505.02279
50. Collaborative Document Editing with Multiple Users and AI Agents (arXiv 2509.11826). https://arxiv.org/abs/2509.11826
51. Automerge vs Yjs comparison (2026). https://zairalabs.ai/guide/compare/automerge-vs-yjs/
52. Google Antigravity documentation, MCP. https://antigravity.google/docs/mcp
53. Codex CLI MCP configuration reference. https://codexinsider.com/config/connect-an-mcp-server/
54. OpenAI Help Center, Developer mode and MCP apps in ChatGPT. https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-apps-in-chatgpt
