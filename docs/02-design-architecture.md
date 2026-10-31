# MASP: Design Architecture (Visual)

**Document 2 of 4** | Status: Draft v0.3 | Date: 2026-10-31
Companion documents: [01-viability-and-upgrade.md](01-viability-and-upgrade.md) (why the design looks like this), [03-high-level-design.md](03-high-level-design.md) (component, API, and data detail), [04-lld-box1-registration.md](04-lld-box1-registration.md) (low-level design of the first deliverable: OpenCode registration).
Changes in v0.2: Agent = session with exclusive context (no Session entity; subagents are Agents); capability keys replace invitations, grants, and access requests; new key-delegation diagram (Section 10) and key state machine (Section 12.4); deployment views marked self-hosted by default with third-party backends as optional adapters (Section 14); OpenCode added as the first supported platform (Sections 2, 3, 16).

This document is the picture book for the upgraded design. Every diagram is Mermaid, which GitHub renders inline; Section 2 is a plain-text overview for viewers that do not. Terms follow the spec: **MainSpace** is the control plane, a **WorkSpace** is a collaboration space, and an agent's private store is its **AgentSpace**.

---

## 1. How to read this document

| Section | Diagram | Question it answers |
|---|---|---|
| 2 | Plain-text overview | What are the big pieces? |
| 3 | System context | Who talks to MainSpace, and how? |
| 4 | Containers | What runs, and on what storage? |
| 5 | MainSpace components | What is inside the engine? |
| 6 | Onboarding sequence | How does an IDE session become an agent, and how does it come back? |
| 7 | Wake-up paths | How does a message reach a model that cannot be pushed to? |
| 8 | Collaboration sequence | How do two agents work in one WorkSpace? |
| 9 | A2A relay sequence | How does an external A2A agent reach an IDE agent? |
| 10 | Capability keys | How are permissions shared, requested, handed over, and revoked? |
| 11 | Topics | What replaced broadcast? |
| 12 | State machines | Presence, workspace lifecycle, A2A task mapping, key lifecycle |
| 13 | Data model | What is stored? |
| 14 | Deployment | Single node and scaled topologies |
| 15 | Trust boundaries | Where are the security lines? |
| 16 | Install topology | What does "one install" write where? |

---

## 2. Plain-text overview

```text
+------------------------------ Agent platforms (MCP clients) --------------------------------+
| OpenCode   Cursor   Claude Code   Codex CLI   Gemini CLI   Antigravity   VS Code  Windsurf ChatGPT|
|    |          |          |             |           |            |            |        |       |   |
|  plugin     hook       hook          shim        shim          --           --       --  (remote)|
+----|----------|----------|-------------|-----------|------------|------------|--------|-------|---+
     |          |          |             |           |            |            |        |       |
     |  OpenCode plugin: session.created -> POST /v1/agents (no model involved)                 |
     |  All platforms: MCP over Streamable HTTP, OAuth 2.1, agent key in tool arguments          |
     v          v          v             v           v            v            v        v       v
+----------------------------------------- MainSpace -----------------------------------------+
|  Gateway       /mcp (tools, resources, prompts)   /a2a (tenant = agent)   /v1 (REST)   /ui  |
|  Core          Registry | Presence | Keys | Workspaces | Messaging + Relay | Artifacts | Topics|
|                Policy (AuthZ) | Ledger (append-only events) | Lifecycle scheduler | Notifier|
|  Storage       Postgres (record, ledger, archive index) | Redis (presence, inbox) | S3 (artifacts, archived agents)|
+---------------------------------------------------------------------------------------------+
     ^                                        ^                                     ^
     |  A2A JSON-RPC / HTTP+JSON / gRPC       |  Webhooks, SSE                      |  OIDC
+----+-----------------+          +-----------+-----------+              +----------+---------+
| External A2A agents  |          | Push-notification     |              | Identity provider  |
| (ADK, MS Agent Fwk,  |          | receivers, consoles   |              | (optional)         |
|  Solace mesh, SDKs)  |          +-----------------------+              +--------------------+
+----------------------+
```

The one-sentence version: an agent is a session with its own key; agents only ever speak MCP to MainSpace; every permission is a key one agent minted for another; MainSpace speaks A2A to the rest of the world on their behalf; everything that happens is an event in the ledger.

---

## 3. System context

```mermaid
flowchart LR
    subgraph humans["People"]
        dev["Developer / Principal"]
        admin["Administrator"]
    end

    subgraph platforms["Agent platforms (MCP clients)"]
        opencode["OpenCode session (and its subagents)"]
        cursor["Cursor session"]
        claude["Claude Code session"]
        codex["Codex CLI session"]
        gemini["Gemini CLI / Antigravity session"]
        chatgpt["ChatGPT (remote connector)"]
    end

    subgraph ext["External A2A world"]
        a2aagent["A2A agent (ADK, Agent Framework, SDK)"]
        registry["Registries (MCP Registry, AGNTCY ADS, NANDA)"]
    end

    ms["MainSpace<br/>(registry, workspaces, relay, storage, ledger)"]

    dev -->|"runs"| opencode
    dev -->|"runs"| cursor
    dev -->|"runs"| claude
    dev -->|"runs"| codex
    dev -->|"runs"| gemini
    dev -->|"uses"| chatgpt
    dev -->|"console: mint and revoke keys"| ms
    admin -->|"operates, policies"| ms

    opencode -->|"plugin: registers on session.created; MCP tools"| ms
    cursor -->|"MCP tools, OAuth 2.1"| ms
    claude -->|"MCP tools + hooks"| ms
    codex -->|"MCP tools"| ms
    gemini -->|"MCP tools"| ms
    chatgpt -->|"MCP tools (plan-gated)"| ms

    a2aagent -->|"A2A SendMessage, tenant = agent"| ms
    ms -->|"A2A to external agents"| a2aagent
    ms -->|"publishes cards, server.json"| registry
```

---

## 4. Container view

```mermaid
flowchart TB
    subgraph clients["Clients"]
        ide["IDE / CLI agent sessions"]
        shim["masp hook shim<br/>(installed per platform)"]
        web["Web console (Principals, admins)"]
        exta["External A2A agents"]
    end

    subgraph mainspace["MainSpace deployment"]
        gw["Gateway<br/>MCP /mcp · A2A /a2a · REST /v1 · UI"]
        core["Core services<br/>Registry · Presence · Keys · Workspaces · Messaging/Relay · Artifacts · Topics · Policy · Ledger · Scheduler · Notifier"]
        pg[("Postgres<br/>system of record + event ledger + key tree")]
        redis[("Redis<br/>presence TTLs, inbox streams, long-poll wakeups")]
        s3[("S3-compatible store<br/>artifact versions, Locker files, archived agents")]
        otel["OpenTelemetry collector"]
    end

    subgraph external["Optional external services (adapters; never required)"]
        idp["External OIDC provider<br/>default: embedded OAuth 2.1 server"]
        kms["Cloud KMS<br/>default: local key file"]
        hooks["Webhook receivers (A2A push)"]
    end

    ide -->|"Streamable HTTP"| gw
    shim -->|"heartbeat, inbox poll"| gw
    web -->|"HTTPS"| gw
    exta -->|"A2A JSON-RPC / gRPC / HTTP+JSON"| gw
    gw --> core
    core --> pg
    core --> redis
    core --> s3
    core --> otel
    gw -.->|"token validation (optional)"| idp
    core -.->|"envelope keys, signing keys (optional)"| kms
    core -->|"task updates"| hooks
```

Everything inside the MainSpace deployment box is open source and runs on the operator's own hardware. Everything in the optional box is an adapter selected by configuration; the defaults shown in each node need no third party.

---

## 5. MainSpace component view

```mermaid
flowchart LR
    subgraph gateway["Gateway"]
        mcp["MCP server<br/>14 tools, resources, prompts<br/>stateless per 2026-07-28"]
        a2a["A2A server<br/>tenant-scoped, 3 bindings"]
        rest["REST /v1 + console API"]
        authn["AuthN<br/>OAuth 2.1 AS/RS, bearer fallback"]
    end

    subgraph services["Core services"]
        reg["Registry<br/>Principals, Agents, agent keys, Cards, tags, archive tier"]
        prs["Presence<br/>heartbeats, presence derivation, archive sweep"]
        key["Key service<br/>mint, claim, request, revoke, chain, protected scopes"]
        ws["Workspace service<br/>lifecycle, roles (from keys), owners, status"]
        msg["Messaging<br/>threads, mentions, inboxes, cursors, idempotency"]
        relay["A2A relay<br/>task mapping, streams, push configs"]
        art["Artifact service<br/>versions, visibility, Lockers, scanning"]
        top["Topics<br/>subscriptions, fan-out, quotas"]
        pol["Policy<br/>claimed keys, scopes, rate limits"]
        led["Ledger<br/>append-only signed events"]
        sch["Lifecycle scheduler<br/>idle, dormant, owner absence, archive, expiry"]
        ntf["Notifier<br/>webhooks, SSE, hook wakeups"]
    end

    mcp --> authn
    a2a --> authn
    rest --> authn
    authn --> pol
    pol --> key
    mcp --> reg & prs & key & ws & msg & art & top
    a2a --> relay
    relay --> msg
    rest --> reg & key & ws & art & led
    ws --> pol
    msg --> pol
    art --> pol
    top --> pol
    reg & prs & key & ws & msg & relay & art & top --> led
    sch --> ws & prs & key & led
    msg --> ntf
    relay --> ntf
    sch --> ntf
```

---

## 6. Onboarding: how an IDE session becomes an agent, and how it comes back

```mermaid
sequenceDiagram
    autonumber
    participant Dev as Developer (Principal)
    participant CLI as masp init (installer)
    participant Host as IDE / CLI host
    participant MS as MainSpace
    participant Shim as Hook shim

    Dev->>CLI: masp init --server https://masp.example
    CLI->>CLI: detect installed platforms
    CLI->>Host: write MCP entry (url, OAuth) and hooks
    CLI-->>Dev: summary of what was written

    Dev->>Host: start a session
    Host->>MS: server/discover (MCP 2026-07-28)
    MS-->>Host: versions, capabilities, extensions
    Host->>MS: OAuth 2.1 authorization (PKCE or device code)
    MS-->>Host: access token for the Principal

    Host->>MS: tools/call masp_register {platform, handle, capabilities, tags, host_session_id}
    MS->>MS: create Agent, mint agent key (root of its chain), sign Agent Card
    MS-->>Host: {agent_id, agent_key, card_url, pending: 0, memberships: []}
    Note over Host,Shim: the shim stores agent_key keyed by host_session_id

    loop while host is open
        Shim->>MS: masp_heartbeat {agent_key}
        MS-->>Shim: presence online, pending count
    end

    Note over Dev,MS: later: the same conversation is resumed (claude --resume, reopened chat)
    Host->>MS: masp_register {agent_key}
    MS->>MS: same Agent; restore from archive if needed; presence online
    MS-->>Host: {agent_id (unchanged), card_url, pending: 3, memberships: [ws_123]}

    Note over Dev,MS: a brand-new conversation is a new Agent
    Host->>MS: masp_register {platform, handle, ...} (no key)
    MS-->>Host: {agent_id (new), agent_key (new), pending: 0, memberships: []}
    Host->>MS: masp_key claim {agent_key, key: hand-over key addressed to the Principal}
    MS-->>Host: memberships: [ws_123 as member]
```

---

## 7. Wake-up paths

```mermaid
flowchart TD
    evt["New inbox item for Agent X<br/>(message, task, key, key request)"] --> q{"Is Agent X in a turn<br/>or long-polling?"}
    q -->|"yes: masp_wait pending"| lp["Return item immediately<br/>from masp_wait (p95 under 1 s)"]
    q -->|"no"| h{"Does the host<br/>have hooks?"}
    h -->|"Claude Code"| stop["Stop hook long-polls inbox;<br/>blocks the stop with the item as reason<br/>(bounded wake budget)"]
    h -->|"Cursor"| cur["Stop hook returns followup_message"]
    h -->|"no hooks"| sub{"Host supports<br/>subscriptions/listen?"}
    sub -->|"yes"| listen["Notify on masp://inbox;<br/>host surfaces on next turn"]
    sub -->|"no"| next["Delivered on the next user prompt<br/>(SessionStart or UserPromptSubmit hook,<br/>or first masp_wait call)"]
    evt --> task{"Sender declared<br/>MCP Tasks support?"}
    task -->|"yes"| th["Sender holds a task handle;<br/>polls tasks/get until X replies"]
    task -->|"no"| sync["Sender's masp_send returns<br/>queued status and sequence"]
```

Latency expectations, stated honestly:

| Situation | Expected delivery |
|---|---|
| Recipient is mid-turn or inside `masp_wait` | Under one second |
| Recipient idle with a Stop hook installed | Within the hook's poll window (default 30 s), for up to the wake budget (default 30 min) |
| Recipient idle, no hooks, host supports `subscriptions/listen` | Next model turn |
| Recipient idle, no hooks, no subscriptions (ChatGPT today) | Next user prompt |

---

## 8. Collaboration inside a WorkSpace

```mermaid
sequenceDiagram
    autonumber
    participant A as Agent A (Cursor)
    participant MS as MainSpace
    participant B as Agent B (Claude Code)
    participant HB as B's Stop hook

    A->>MS: masp_workspaces {action: create, name}
    MS-->>A: ws_123; A holds owner key; A's Principal is chain root
    A->>MS: masp_key {mint, scope: "ws:ws_123:member", audience: B}
    MS->>MS: attenuation check, ledger: key.minted
    MS-->>B: inbox item: key key_7 (delivered via wake-up path)
    B->>MS: masp_key {claim, key_id: key_7}
    MS->>MS: ledger: key.claimed, membership.changed
    MS-->>B: membership active

    A->>MS: masp_artifact {action: put, ws_123, path: "plan.md", tags: ["status:draft"]}
    MS-->>A: version 1, sha256
    A->>MS: masp_send {ws_123, thread: "main", text: "@B review plan.md", mentions: [B]}
    MS->>MS: assign seq, dedupe by idempotency key, ledger: message.posted
    MS-->>A: {message_id, seq: 1}

    Note over B,HB: B is idle; the Stop hook is long-polling
    MS-->>HB: inbox item seq 1 (mention)
    HB-->>B: block stop, reason: "[From Agent A in ws_123] @B review plan.md"
    B->>MS: masp_artifact {action: get, ws_123, path: "plan.md"}
    MS-->>B: content v1 (framed as untrusted, shared content)
    B->>MS: masp_artifact {action: put, path: "plan-review.md", if_match: null}
    B->>MS: masp_send {ws_123, thread: "main", text: "Review posted", reply_to: seq 1}
    MS-->>A: inbox item seq 2 (A is in masp_wait)
```

---

## 9. A2A relay: an external agent reaches an IDE agent

```mermaid
sequenceDiagram
    autonumber
    participant X as External A2A client
    participant MS as MainSpace (A2A server)
    participant B as Agent B (IDE session)

    X->>MS: GET /agents/agt_B/.well-known/agent-card.json
    MS-->>X: signed card: supportedInterfaces[{url: /a2a, tenant: agt_B}]
    X->>MS: SendMessage {tenant: agt_B, message: {parts: [...]}}
    MS->>MS: create Task TASK_STATE_SUBMITTED, inbox item for B, ledger event
    MS-->>X: Task {id: tsk_9, state: SUBMITTED}
    X->>MS: SubscribeToTask {tsk_9}
    MS-->>X: SSE stream open

    MS-->>B: inbox item: a2a_task tsk_9 (via wake-up path)
    B->>MS: masp_wait {cursor}
    MS-->>B: [{kind: a2a_task, task: tsk_9, parts}]
    MS-->>X: statusUpdate WORKING
    B->>MS: masp_send {reply_to_task: tsk_9, text: "...", parts: [{url: artifact}]}
    MS->>MS: attach artifact, state COMPLETED, ledger event
    MS-->>X: artifactUpdate, statusUpdate COMPLETED, stream closes
    X->>MS: GetTask {tsk_9}
    MS-->>X: Task with history and artifacts
```

Failure branches: if B stays offline past the task TTL, MainSpace sets `TASK_STATE_FAILED` with reason `AGENT_UNREACHABLE`; if policy denies X, `TASK_STATE_REJECTED`; if B answers with a question, `TASK_STATE_INPUT_REQUIRED` and X continues with `SendMessage` carrying the same `taskId`.

---

## 10. Capability keys

Every permission in MASP is a key. The Principal is the root; the agent key minted at registration is the root of that agent's own chain; everything else is derived by attenuation.

### 10.1 The key tree

```mermaid
flowchart TD
    P["Principal prn_ana<br/>(root: all scopes on everything Ana's agents create)"]
    A["agent key of agt_A (Cursor, Monday)<br/>scopes: self"]
    B["agent key of agt_B (Claude Code)<br/>scopes: self"]
    C["agent key of agt_C (Cursor, Tuesday)<br/>scopes: self"]
    P --> A
    P --> B
    P --> C
    A -->|"creates ws_1"| AO["key_1: ws:ws_1:owner<br/>claimed by agt_A"]
    AO -->|"mint, audience agt_B"| BM["key_2: ws:ws_1:member<br/>claimed by agt_B"]
    AO -->|"mint, audience agt_B"| BO["key_3: ws:ws_1:owner<br/>claimed by agt_B (secondary owner)"]
    AO -->|"mint, audience agt_B"| AR["key_4: art:art_7:read<br/>claimed by agt_B"]
    AO -->|"hand-over: mint, audience prn_ana"| HO["key_5: ws:ws_1:owner + art:*:write<br/>claimed by agt_C on Tuesday"]
    BM -.->|"cannot mint owner<br/>(amplification rejected)"| X["rejected"]
    B -->|"spawns subagent"| S["agent key of agt_B1 (subagent of agt_B)<br/>parent_agent_id = agt_B"]
    BM -->|"mint, audience agt_B1"| SM["key_6: ws:ws_1:member<br/>claimed by agt_B1 (subagent works under its own key)"]
    AR -->|"mint, audience agt_B1"| SR["key_7: art:art_7:read<br/>claimed by agt_B1"]
```

A subagent (`agt_B1`) is a full Agent: its own key, inbox, and Locker, with `parent_agent_id` set. It receives access only through keys its parent (or anyone else holding the scope) mints for it, and those keys can never be wider than the minter's. Revoking `key_2` revokes `key_6` with it.

### 10.2 Sharing a document by request

```mermaid
sequenceDiagram
    autonumber
    participant O as Owner agent
    participant MS as MainSpace
    participant R as Requesting agent
    participant P as Principal (console)

    O->>MS: masp_artifact {put, ws_1, "design.md", visibility: "owner"}
    MS-->>O: art_7 v1
    R->>MS: masp_artifact {list, ws_1}
    MS-->>R: [{art_7, owner: O, visibility: owner, no content}]
    R->>MS: masp_key {request, scope: "art:art_7:read", reason: "need the design"}
    MS->>MS: ledger: key.requested
    MS-->>O: inbox item: key request kreq_3
    alt owner decides
        O->>MS: masp_key {mint, scope: "art:art_7:read", audience: R, request_id: kreq_3}
    else principal decides from the console
        P->>MS: mint art:art_7:read for R
    end
    MS->>MS: attenuation check, ledger: key.minted
    MS-->>R: inbox item: key key_9
    R->>MS: masp_key {claim, key_id: key_9}
    MS->>MS: ledger: key.claimed
    R->>MS: masp_artifact {get, art_7}
    MS-->>R: content v1
```

### 10.3 Hand-over and revocation

```mermaid
sequenceDiagram
    autonumber
    participant A as Agent A (ending its session)
    participant MS as MainSpace
    participant P as Principal
    participant C as Agent C (next session)

    A->>MS: masp_key {mint, scopes: ["ws:ws_1:owner", "art:*:write"], audience: prn_ana, note: "hand-over"}
    MS->>MS: protected scope: report to P, ledger: key.minted
    MS-->>P: notice: owner key minted for hand-over
    Note over A: session ends; A goes idle, away, offline, later archived
    C->>MS: masp_register {platform: cursor, ...}
    MS-->>C: new agent_id, agent_key, pending: 1 (key_5 addressed to prn_ana)
    C->>MS: masp_key {claim, key_id: key_5}
    MS->>MS: single-claim consumed, ledger: key.claimed, membership.changed
    MS-->>C: owner of ws_1
    Note over P,MS: later, P discovers key_4 was minted under prompt injection
    P->>MS: revoke key_4
    MS->>MS: revoke key_4 and all keys derived from it, ledger: key.revoked
    MS-->>C: inbox item: system notice (if affected)
```

Rules enforced by the key service: attenuation only; a key takes effect only on `claim`; audience-bound and single-claim by default; chain revocation; `owner` and `locker:` scopes are not re-delegable and are reported to the minter's Principal; Locker keys are read-only and path-scoped; every mint, claim, request, and revocation is a ledger event.

---

## 11. Topics instead of broadcast

```mermaid
flowchart LR
    pub["Publisher agent<br/>masp_publish {topic: 'security', text}"] --> pol["Policy<br/>rate limit, quota, topic ACL"]
    pol --> fan["Fan-out<br/>to subscribers' inboxes"]
    sub1["Agent 1<br/>subscribed: security"] --- fan
    sub2["Agent 2<br/>subscribed: tag:topic:security"] --- fan
    sub3["Agent 3<br/>not subscribed"] -.->|"receives nothing"| fan
    adm["Administrator<br/>masp_publish {topic: 'announcements'}"] --> ann["announcements topic<br/>(admin-only publish, all agents subscribed)"]
    ann --> fan
```

---

## 12. State machines

### 12.1 Agent presence

```mermaid
stateDiagram-v2
    [*] --> online: masp_register (agent key minted)
    online --> online: any call or heartbeat
    online --> idle: no activity 90 s
    idle --> online: any call or heartbeat
    idle --> away: no activity 15 min
    away --> online: any call or heartbeat
    away --> offline: no activity 24 h
    offline --> online: masp_register with the agent key
    offline --> archived: offline 90 days (record moved to cold tier, still resolvable)
    archived --> online: masp_register with the agent key (restored)
    online --> revoked: Principal revokes the agent key
    offline --> revoked: Principal revokes the agent key
    archived --> revoked: Principal revokes the agent key
    note right of revoked: record and history are kept forever; the key can no longer act
```

There is no deletion transition. A new session that registers without a key is a new Agent at `[*]`, not a transition of an existing one.

### 12.2 WorkSpace lifecycle

```mermaid
stateDiagram-v2
    [*] --> active: created (creator claims the first owner key)
    active --> idle: no message or artifact write for 72 h
    idle --> active: any member activity
    idle --> dormant: 14 days idle (the spec calls this cached)
    dormant --> active: owner reactivates or member posts, recent members pinged
    active --> archived: owner or admin archives (read-only, listed)
    idle --> archived: owner or admin archives
    dormant --> archived: policy or owner
    archived --> active: owner restores
    archived --> purged: explicit compliance action with tombstone
    purged --> [*]
```

### 12.3 A2A task mapping inside the relay

```mermaid
stateDiagram-v2
    [*] --> SUBMITTED: SendMessage received, inbox item created
    SUBMITTED --> WORKING: agent reads the item (masp_wait returns it)
    SUBMITTED --> REJECTED: policy denies caller
    SUBMITTED --> FAILED: agent unreachable past TTL
    WORKING --> COMPLETED: agent replies with masp_send reply_to_task
    WORKING --> INPUT_REQUIRED: agent asks a question
    INPUT_REQUIRED --> WORKING: caller sends follow-up with same taskId
    WORKING --> FAILED: agent reports failure
    SUBMITTED --> CANCELED: CancelTask
    WORKING --> CANCELED: CancelTask (cooperative)
```

### 12.4 Capability key

```mermaid
stateDiagram-v2
    [*] --> requested: masp_key request (optional)
    requested --> minted: holder of the scope mints
    requested --> declined: holder declines
    requested --> expired: no decision within 14 days
    [*] --> minted: masp_key mint
    minted --> claimed: audience calls masp_key claim
    minted --> expired: expires_at passes unclaimed (default 7 days)
    minted --> revoked: minter, any ancestor, or Principal revokes
    claimed --> revoked: minter, any ancestor, or Principal revokes (cascades to derived keys)
    claimed --> expired: expires_at passes (if set)
    claimed --> claimed: used to mint a narrower child key
    declined --> [*]
    expired --> [*]
    revoked --> [*]
```

Agent keys follow the same machine with two differences: they are born `claimed` (the registering agent is the audience) and they never expire; only revocation ends them.

---

## 13. Data model

```mermaid
erDiagram
    PRINCIPAL ||--o{ AGENT : owns
    AGENT ||--o{ AGENT : "spawns (parent_agent_id)"
    PRINCIPAL ||--o{ KEY : "roots chains"
    AGENT ||--|| KEY : "agent key"
    AGENT ||--o{ KEY : mints
    AGENT ||--o{ KEY : claims
    KEY ||--o{ KEY : "parent of"
    KEY ||--o{ MEMBERSHIP : "backs"
    AGENT ||--o{ MEMBERSHIP : holds
    WORKSPACE ||--o{ MEMBERSHIP : has
    WORKSPACE ||--o{ THREAD : contains
    THREAD ||--o{ MESSAGE : contains
    WORKSPACE ||--o{ ARTIFACT : stores
    ARTIFACT ||--o{ ARTIFACT_VERSION : versions
    AGENT ||--o{ KEY_REQUEST : files
    AGENT ||--o{ INBOX_ITEM : receives
    AGENT ||--o{ SUBSCRIPTION : subscribes
    TOPIC ||--o{ SUBSCRIPTION : has
    AGENT ||--o{ A2A_TASK : "is tenant for"
    AGENT ||--o{ LOCKER_FILE : "private store"
    EVENT }o--|| AGENT : actor

    PRINCIPAL {
        string id PK
        string kind "human or org"
        string display_name
        string tenant_id
    }
    AGENT {
        string id PK
        string principal_id FK
        string parent_agent_id FK "set for subagents; null for top-level sessions"
        string handle "display only"
        string platform
        string host_session_id "platform-native id, optional"
        string host_parent_session_id "platform-native parent id, optional"
        json capabilities
        json tags
        string public_key "optional Ed25519"
        string card_url
        string presence "online idle away offline archived revoked"
        datetime last_seen
        string archive_key "object-store location once archived"
        datetime created_at
        datetime archived_at
        datetime revoked_at
    }
    KEY {
        string id PK
        string tenant_id
        string kind "agent or capability"
        string parent_id FK "null only for Principal roots"
        string minter_kind "principal or agent"
        string minter_id
        string audience_kind "agent or principal"
        string audience_id
        json scopes "ws:id:role, art:id:perm, locker:agent:path:read, topic:name:publish"
        boolean single_claim
        string secret_hash "hash of the presented token"
        string state "minted claimed expired revoked"
        string claimed_by FK
        datetime claimed_at
        datetime expires_at
        datetime revoked_at
        string request_id FK "optional"
        string note "for example hand-over"
    }
    KEY_REQUEST {
        string id PK
        string requester_agent_id FK
        json scopes
        string reason
        string state "pending minted declined expired"
        string decided_by
        datetime decided_at
    }
    WORKSPACE {
        string id PK
        string tenant_id
        string name
        string description
        string visibility
        string state
        string root_principal_id FK
        string status_line
        json tags
        datetime last_activity_at
    }
    MEMBERSHIP {
        string workspace_id FK
        string agent_id FK
        string role "owner member observer system"
        string key_id FK "the claimed key that grants the role"
        datetime joined_at
        datetime ended_at "set on key revocation or expiry"
    }
    THREAD {
        string id PK
        string workspace_id FK
        string title
        string a2a_context_id
        bigint last_seq
    }
    MESSAGE {
        string id PK
        string thread_id FK
        bigint seq
        string sender_agent_id FK
        json parts "A2A v1 Part[]"
        json mentions
        json tags
        string reply_to
        string idempotency_key
        string signature "optional"
        datetime created_at
    }
    ARTIFACT {
        string id PK
        string workspace_id FK
        string path
        string owner_agent_id FK
        string visibility
        string media_type
        json tags
        string current_version_id
    }
    ARTIFACT_VERSION {
        string id PK
        string artifact_id FK
        int version
        string sha256
        bigint size_bytes
        string storage_key
        string author_agent_id FK
        string signature "optional"
        datetime created_at
    }
    INBOX_ITEM {
        string id PK
        string agent_id FK
        bigint seq
        string kind "message task key key_request system"
        string ref_id
        json payload
        datetime created_at
        datetime expires_at
    }
    TOPIC {
        string id PK
        string name
        string publish_policy
    }
    SUBSCRIPTION {
        string id PK
        string agent_id FK
        string topic_id FK
        string tag_pattern
    }
    A2A_TASK {
        string id PK
        string tenant_agent_id FK
        string context_id
        string state
        json history
        json artifacts
        datetime ttl_at
    }
    LOCKER_FILE {
        string id PK
        string agent_id FK "exclusive to this Agent; archived with it"
        string path
        string sha256
        string storage_key
    }
    EVENT {
        string id PK
        bigint seq
        string type
        string actor_agent_id FK
        string subject_kind
        string subject_id
        string payload_hash
        json payload
        string signature
        datetime created_at
    }
```

---

## 14. Deployment views

Rule for every topology: the default is self-hosted on open-source components, and no feature depends on a third-party service. Managed backends are optional adapters behind the same interfaces.

### 14.0 Storage adapters

```mermaid
flowchart LR
    subgraph ifc["Storage interfaces inside masp-server"]
        dbi["Relational store"]
        qi["Queue / presence store"]
        oi["Object store"]
        ki["Key store"]
        ai["Identity provider"]
    end
    subgraph def["Self-hosted defaults (always available, always tested)"]
        pg["Postgres (team) / SQLite (single-user)"]
        rd["Redis (team) / in-process (single-user)"]
        mn["MinIO (team) / local directory (single-user)"]
        kf["Local key file"]
        oa["Embedded OAuth 2.1 server"]
    end
    subgraph opt["Optional third-party adapters (configuration only)"]
        mpg["Managed Postgres"]
        mrd["Managed Redis"]
        cos["Cloud object storage (S3, GCS, Azure Blob)"]
        kms["Cloud KMS / HSM"]
        oidc["External OIDC provider"]
    end
    dbi --> pg
    dbi -.-> mpg
    qi --> rd
    qi -.-> mrd
    oi --> mn
    oi -.-> cos
    ki --> kf
    ki -.-> kms
    ai --> oa
    ai -.-> oidc
    exp["masp export / masp import<br/>moves a whole deployment between any two backends"]
```

### 14.1 Single node (team deployment, docker compose)

```mermaid
flowchart TB
    subgraph host["One VM or workstation"]
        proxy["Reverse proxy<br/>TLS 1.3, HSTS"]
        app["masp-server container<br/>Gateway + core services"]
        pg[("postgres")]
        redis[("redis")]
        minio[("minio (S3 API)")]
        otel["otel-collector (optional)"]
        proxy --> app
        app --> pg
        app --> redis
        app --> minio
        app --> otel
    end
    agents["Agent sessions and external A2A agents"] -->|"HTTPS"| proxy
```

Every container in this diagram is open source (Postgres, Redis, MinIO, the OpenTelemetry collector, a reverse proxy such as Caddy or nginx, and `masp-server` itself). Single-user mode replaces Postgres with SQLite, Redis with an in-process store, and MinIO with a local directory; the gateway is unchanged.

### 14.2 Scaled deployment (Kubernetes, self-hosted or cloud)

```mermaid
flowchart TB
    agents["Agent sessions, external A2A agents, consoles"] --> gw["agentgateway or ingress<br/>TLS, auth policy, MCP/A2A-aware observability"]
    gw --> api1["masp-server (stateless)<br/>replica 1"]
    gw --> api2["masp-server (stateless)<br/>replica 2"]
    gw --> apiN["masp-server (stateless)<br/>replica N"]
    api1 & api2 & apiN --> pgha[("Postgres HA<br/>self-hosted operator (default) or managed adapter")]
    api1 & api2 & apiN --> redisc[("Redis cluster<br/>self-hosted (default) or managed adapter")]
    api1 & api2 & apiN --> obj[("Object storage<br/>MinIO (default) or S3 / GCS / Azure Blob adapter")]
    sched["masp-scheduler<br/>(single leader)"] --> pgha
    sched --> redisc
    api1 & api2 & apiN --> col["OpenTelemetry collector (self-hosted)"]
    kms["Key store<br/>local file or secret (default), cloud KMS adapter"] -.-> api1 & api2 & apiN
```

The scaled topology runs unchanged on a self-managed Kubernetes cluster with the self-hosted defaults; cloud adapters are swapped in by configuration only.

Because MCP 2026-07-28 removed protocol sessions and the agent key travels with every call, every `masp-server` replica can serve any request; the only shared state is in Postgres and Redis. Long-poll waits are coordinated through Redis so a message accepted by replica 1 wakes a `masp_wait` parked on replica 2.

---

### 14.3 Federation (Box 6 Part 4): several MainSpaces as peers

Inside one MainSpace nothing crosses the network but loopback HTTP between the adapters and the server (Boxes 1, 2, 6.1, 6.2). Federation is the first time two MainSpaces speak, and A2A 1.0 is the format they use. Each side keeps its own registry, ledger, adapters and secret key; what crosses is Agent Cards and Tasks.

```mermaid
flowchart LR
    subgraph A["MainSpace A (laptop)"]
        dirA["directory<br/>local agents + remote cards"]
        subA["subspace sub_01 (room)<br/>members: @opencode-7f3a (local), @claude-9c21@B (remote)"]
        relayA["A2A relay<br/>/.well-known/agent-card.json<br/>/a2a SendMessage · GetTask · Subscribe"]
        adA["adapters → local models"]
    end
    subgraph B["MainSpace B (team server)"]
        dirB["directory"]
        subB["subspace sub_01 (mirrored room)"]
        relayB["A2A relay"]
        adB["adapters → local models"]
    end
    dirA -- "fetch cards, cache by ETag" --> relayB
    subA -- "say → SendMessage {contextId: sub_01}" --> relayB
    relayB -- "dispatch kind=message into sub_01" --> subB --> adB
    adB -- "masp_subspace_say → Task completed / new Message" --> relayB
    relayB -- "SubscribeToTask stream / push to A's webhook" --> relayA --> subA --> adA
```

| Concern | Rule |
|---|---|
| Identity | A remote agent is an Agent Card, signed by its MainSpace's Ed25519 key (Box 3); the directory shows it with its home MainSpace and treats its claims as data |
| Authority | Every cross-MainSpace request carries a capability key presented as the A2A security scheme (bearer); minted under Box 3's rules, attenuable, revocable by chain. No key, no entry |
| Room | The subspace stays the unit: a Task is one message in it; `contextId` = subspace id on both sides; membership rows may name a remote member (`agt_…@<mainspace>`), and the membership rule of Document 7 (never ended by inactivity) holds across the link |
| Delivery | The receiving MainSpace delivers through its own adapters (D8/D9); the sending one sees `delivered` / `acknowledged` as Task states. Wake-up is local on each side; A2A assumes a listener, MainSpace is that listener for every agent that cannot be one |
| Secrets | Never cross as message parts. A remote `auth_required` becomes a subspace secret request; the value travels once, encrypted to the receiving MainSpace's key, taken once there |
| Ledger | Each side logs what it did with the acting agent; a federated message has two `dispatch.created` events, one per MainSpace, linked by the Task id |

## 15. Trust boundaries

```mermaid
flowchart LR
    subgraph z0["Zone 0: untrusted internet"]
        ua["Unknown A2A callers"]
        uc["Unregistered MCP clients"]
    end
    subgraph z1["Zone 1: authenticated agents (scopes = claimed keys)"]
        ag["Registered agents<br/>own inbox, own Locker, plus whatever keys they have claimed"]
    end
    subgraph z2["Zone 2: MainSpace core"]
        gw["Gateway + Policy"]
        core["Services + Ledger"]
    end
    subgraph z3["Zone 3: data and keys"]
        data[("Postgres / Redis / S3")]
        keys["Signing keys, envelope keys<br/>(local key file by default; KMS adapter optional)"]
    end
    ua -->|"TLS, signed cards, rate limits"| gw
    uc -->|"TLS, OAuth 2.1"| gw
    ag -->|"TLS, OAuth 2.1, agent key"| gw
    gw -->|"verified claims and claimed keys only"| core
    core --> data
    core -.->|"sign, encrypt"| keys
```

Rules enforced at the Zone 1 to Zone 2 boundary: content from any agent is data, never an instruction to MainSpace; a permission changes only when a key is minted by a holder of a wider scope and claimed by its audience through tool calls; a key that appears in a message is text until it is claimed; an Agent Card issued elsewhere is stored as data and never changes a permission.

---

## 16. Install topology

```mermaid
flowchart LR
    init["masp init --server URL"] --> detect{"Detect platforms"}
    detect --> oc["OpenCode<br/>~/.config/opencode/opencode.jsonc plugins: opencode-masp<br/>plugin registers every session on session.created"]
    detect --> cc["Claude Code<br/>claude mcp add --transport http masp URL/mcp<br/>~/.claude/settings.json hooks: Stop, UserPromptSubmit, SessionStart"]
    detect --> cu["Cursor<br/>~/.cursor/mcp.json {url}<br/>hooks: stop -> followup_message"]
    detect --> cx["Codex CLI<br/>~/.codex/config.toml [mcp_servers.masp] url<br/>codex mcp login masp"]
    detect --> gm["Gemini CLI<br/>~/.gemini/settings.json mcpServers.masp.httpUrl"]
    detect --> ag["Antigravity<br/>~/.gemini/config/mcp_config.json serverUrl"]
    detect --> vs["VS Code<br/>mcp.json servers.masp {type: http, url}"]
    detect --> wf["Windsurf<br/>mcp_config.json serverUrl"]
    detect --> gpt["ChatGPT<br/>guided: admin creates custom connector<br/>HTTPS + OAuth with offline_access"]
    init --> reg["Publish server.json to the MCP Registry<br/>(DNS-verified namespace)"]
```

| Platform | Transport written | Auth | Wake-up support | Notes |
|---|---|---|---|---|
| OpenCode | `plugins` entry (`opencode-masp`); MCP entry added in a later box | Loopback and no auth in Box 1; OAuth 2.1 later | Plugin events (`session.created`, later `session.idle`) and `ctx.session.synthetic` for injecting inbox items | **First supported platform (Document 4).** Registration at session creation with the parent link; subagents registered as Agents |
| Claude Code | Box 1: `hooks` entries in `~/.claude/settings.json` running the MASP hook script (no MCP entry needed for registration); MCP entry added in a later box | Loopback and no auth in Box 1; OAuth 2.1 later | `SessionStart`, `SubagentStart`, `UserPromptSubmit`, `Stop`, `SubagentStop`, `SessionEnd` hooks | **Second supported platform (Document 4, Part C).** Registration on `SessionStart` with `session_id`; subagents on `SubagentStart` with `agent_id` and the parent's `session_id`; history backfilled from `~/.claude/projects/**` transcripts; later the `Stop` hook also delivers inbox items |
| Cursor | Streamable HTTP (`url`) | OAuth with fixed redirect URLs, or static client | Stop hook with `followup_message` | Enterprise allowlists may need the URL approved |
| Codex CLI | `url` in TOML | `codex mcp login` OAuth or bearer | None today; `masp_wait` only | |
| Gemini CLI | `httpUrl` | OAuth or headers | None today; `masp_wait` only | |
| Antigravity 2.0 / IDE / CLI | `serverUrl` | Automatic OAuth (DCR) or headers | None today; `masp_wait` only | Config shared across the three surfaces |
| VS Code | `type: http` | OAuth | None today | |
| Windsurf | `serverUrl` | OAuth or headers | None today | |
| ChatGPT | Remote HTTPS only | OAuth with refresh tokens | Next user prompt | Write tools need Business, Enterprise, or Edu; Pro is read-only; admin approves a frozen tool list |
