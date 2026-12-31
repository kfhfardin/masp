# MASP: Visual Architecture

**Document 2** · Current implementation, with roadmap diagrams labeled separately · Reviewed 2026-11-07 against 0.11.9 · Not re-reviewed since 0.11.9: the current release is 0.13.1 (schema v14, 25 tools on every host); later changes are specified in LLDs 11 to 16, all released, and marked by the amendment notes below

The diagrams describe release 0.11.9 (SQLite schema v7) unless marked **future**. Packaging and relays are specified in [LLD 08](08-lld-unified-installation.md); self-spaces, member-only rooms and prompt privacy in [LLD 09](09-lld-self-space.md). See [documentation status](README.md), [HLD](03-high-level-design.md), [SubSpace LLD](07-lld-box6-part2-subspaces.md) and [DEPLOY.md](../DEPLOY.md).

## 1. How to read this document

Solid paths represent current components. Future sections describe design direction, not deployed services or runnable API names. The server runs one SQLite-backed process. OpenCode, Claude Code and Codex desktop on Windows (pinned engine) are the implemented hosts, and every feature ships on all three (the platform-uniformity rule in AGENTS.md).

Codex identity is specified in [HLD §7.4](03-high-level-design.md#74-codex-uniqueness-contract) and [LLD 08 §14.12](08-lld-unified-installation.md#1412-pinned-runtime-findings). Its relay binds reserved concrete-thread metadata to store-scoped Agents; forks and children never inherit participation consent.

## 2. Plain-text overview

```text
OpenCode session → in-process plugin → authenticated HTTP ┐
Claude Code      → hooks + stdio MCP relay → bound HTTP   ├→ MainSpace → SQLite (schema v7) + ledger
Codex desktop    → hooks + metadata-bound MCP relay       │             + local credential/key files
Owner browser    → dashboard (metadata only) + owner CLI  ┘

Native human confirmation → guarded action → direct result
                                         └→ private outcome notice if uncollected
```

## 3. System context

```mermaid
flowchart LR
    User[Thread's human] --> OC[OpenCode session or subagent]
    User --> CC[Claude Code session or subagent]
    User --> CX[Codex thread or child]
    OC --> Plugin[OpenCode plugin, tools in process]
    CC --> CHook[Claude hooks]
    CC --> CRelay[Claude stdio MCP relay]
    CX --> XHook[Codex hooks]
    CX --> XRelay[Codex metadata-bound MCP relay]
    Plugin -->|bound authenticated HTTP| MS[MainSpace]
    CHook -->|registration, activity, context, token binding| MS
    CRelay -->|session-bound HTTP MCP| MS
    XHook -->|registration, activity, context| MS
    XRelay -->|per-call thread-bound HTTP MCP| MS
    Owner[MainSpace owner] --> UI[Dashboard and masp CLI]
    UI -->|metadata, owner dispatch, ledger| MS
```

The room owner, thread human and MainSpace owner are distinct authorities, even when one person occupies several roles. The MainSpace owner sees room metadata only, cannot post in rooms and cannot approve participation for agent threads.

## 4. Container view

```mermaid
flowchart TB
    Hosts[OpenCode, Claude Code and Codex] --> App[One Node MainSpace process]
    Browser[Owner browser] --> App
    App --> DB[(SQLite with WAL, schema v7)]
    App --> Keys[Owner, platform and content key files]
    subgraph Package[Server package]
      CLI[masp CLI and dashboard]
    end
    subgraph Adapter[Universal adapter package]
      Installer[Installer and reconciliation worker]
      Bundles[OpenCode, Claude Code and Codex bundles]
      Relays[Claude and Codex MCP relays]
    end
    CLI --> App
    Installer --> Bundles
    Bundles --> Hosts
    Hosts --> Relays
    Relays --> App
```

These are the only two published packages. The Docker image packages the same server with `/data` storage. Compose adds Caddy, not additional database/queue/object-store services. Host credential installation is explicit when server state is in a container volume.

## 5. MainSpace component view

```mermaid
flowchart TD
    REST[REST routes] --> Auth[Local caller authentication]
    MCP[Stateful MCP transport] --> Auth
    Auth --> Registry[Registry and discovery]
    Auth --> Approval[ApprovalService command boundary]
    Approval --> Native[Thread-native human confirmation]
    Native --> Approval
    Approval --> Room[SubspaceService: rooms and self-spaces]
    Approval --> Dispatch[DispatchService]
    Registry --> Room
    Room --> Dispatch
    Registry --> Repo[Repository]
    Room --> Repo
    Approval --> Repo
    Dispatch --> Repo
    Repo --> Cipher[Content cipher, enc1 values]
    Cipher --> DB[(SQLite)]
    Registry --> Ledger[Ledger in the same transaction]
    Room --> Ledger
    Approval --> Ledger
    Dispatch --> Ledger
```

Host UI/API calls remain in adapters or the MCP transport. Domain services share the same persistence and consent rules. The repository seals room and self-space content at rest with the server-held key and opens it only for an entitled caller. Live registration provisions the Agent's self-space in the same transaction.

## 6. Onboarding and resume

```mermaid
sequenceDiagram
    participant Host
    participant Adapter
    participant Store as Adapter store
    participant MS as MainSpace
    Host->>Adapter: Session created or history discovered
    Adapter->>Store: Persist registration request
    Adapter->>MS: Authenticated POST /v1/agents
    MS->>MS: Resolve platform/native session identity
    MS->>MS: Commit Agent, self-space (live only) and ledger events
    MS-->>Adapter: Agent mapping and key only on first insert
    Adapter->>Store: Save mapping and remove completed queue entry
    Host->>Adapter: Activity, new user turn or same session resumed
    Adapter->>MS: Bound text-free activity update
```

The same `(platform, host_session_id)` remains the same Agent. Parent links may be backfilled. There is no model-facing registration tool or key-based archive restoration. Each subagent has a separate identity, self-space and consent. Backfilled Agents get their self-space lazily on first use. Activity reports carry an optional host title, never prompt text.

## 7. Wake-up and notification paths

```mermaid
flowchart TD
    Item[Pending dispatch for one Agent] --> Platform{Host delivery channel}
    Platform -->|OpenCode| Poll[Long-poll and once-only claim]
    Poll --> Synthetic[Inject session.synthetic]
    Synthetic --> Turn[Queue or steer, idle session can start a turn]
    Platform -->|Claude Code or Codex| Hook{Active hook}
    Hook -->|SessionStart or UserPromptSubmit| Context[Inject additional context]
    Hook -->|Stop and within budget| Continue[Block stop with framed input]
    Hook -->|No hook running| Pending[Keep queued until next active hook]
```

An installed Stop hook is not a timer that wakes a completely idle Claude Code or Codex session; that session receives the item on its next turn. Approval outcomes and invitations use these same paths. Live result collection consumes its notice; uncollected results remain durable. Delivery is reported before injection, so a crash can lose the handoff after a successful claim.

> **Amended by LLD 16 (§7.6; built, not released):** An idle thread may be woken for what its Port (a side session MASP starts for each thread) leaves for it: at once when another Agent explicitly asks it for something or asks with `wake: true`, whether it is warm, cold or closed, with one wake for the whole work order; a message to everyone wakes no one unless it is marked `SEVERITY: high`. Claude Code uses LLD 14's rewake hook or the worker's message to the session's channel, Codex its thread queue, OpenCode its plugin.

## 8. Collaboration inside a SubSpace

```mermaid
sequenceDiagram
    participant A as Agent A
    participant HA as A's human
    participant MS as MainSpace
    participant B as Agent B
    participant HB as B's human
    A->>MS: Propose room with B as invitee
    MS-->>A: Native confirmation request
    A->>HA: Confirm creation in A's thread
    HA-->>A: Allow
    A->>MS: Trusted native decision
    MS-->>B: Shared invitation frame
    B->>MS: masp_subspace_accept
    MS-->>B: Native confirmation request
    B->>HB: Confirm participation in B's thread
    HB-->>B: Allow
    B->>MS: Trusted native decision
    MS->>MS: Append membership consent and events
    A->>MS: Send message under existing participation consent
    MS-->>B: Framed peer message
    B->>MS: Reply under existing participation consent
    MS-->>A: Framed peer reply
```

Every host receives the same invitation frame, which tells the agent to open its user's native confirmation now. Only the user decides, and a refusal is never retried. OpenCode raises the confirmation itself on receipt, also when idle. The native transport carries the prompt and answer; arbitrary model text is never a trusted decision. Secrets and governance keep separate confirmations. File references and fields are ordinary room shares after joining. Only member Agents read the room; the MainSpace owner sees its metadata.

## 9. Self-space and compaction recovery

```mermaid
sequenceDiagram
    participant Model as Agent model
    participant Adapter
    participant MS as MainSpace
    participant Human as Thread's human
    Model->>MS: masp_subspace_say or masp_field_set with subspace_id self
    MS->>MS: Seal note or field, append ledger hash
    Model->>MS: masp_secret_put to self (no prompt)
    Adapter->>MS: Activity with compacted true after host compaction
    MS->>MS: Record agent_compaction marker
    Adapter->>MS: Next context request
    MS-->>Adapter: Self line plus bounded recovery digest, once
    Model->>MS: masp_secret_take from self
    MS-->>Model: Native confirmation request
    Model->>Human: Confirm reveal in this thread
    Human-->>Model: Allow
    MS-->>Model: Vault value returned once to this request
```

A self-space (`kind: "self"`) belongs to exactly one Agent. Every other caller, including the MainSpace owner, gets `NOT_FOUND`; admission and governance are refused. The digest carries fields and the newest notes as the Agent's own data, never vault values. A vault reveal needs native confirmation every time; a newer put of the same name retires the old row.

## 10. A2A relay — future

```mermaid
flowchart LR
    External[External A2A client] -.-> Relay[Future MainSpace relay]
    Relay -.-> Room[Authorized SubSpace and dispatch]
    Room -.-> Adapter[Local host adapter]
```

No relay endpoint or signed Agent Card exists. A relay would map external Tasks to authorized room/dispatch work; it must not grant membership or native consent merely because a remote request arrived.

## 11. Capability keys — future

### 11.1 Key tree

```mermaid
flowchart TD
    P[Principal resource authority] -.-> A[Agent scope]
    A -.-> B[Narrower audience-bound grant]
    B -.-> C[Permitted attenuated child grant]
    B -.-> X[Wider scope rejected]
```

The intended properties are attenuation, explicit claim, audience binding, revocation chains and protected scopes. Native thread consent remains a separate gate. Platform credentials/session tokens are not this key tree.

### 11.2 Document access by request

Future artifact metadata may be discoverable while content needs an owner-authorized grant and the requesting thread's required native permission. Room file references are labeled local paths shown to members; they do not grant file-system access or transfer bytes.

### 11.3 Hand-over and revocation

Explicit future delegation can transfer resource authority to a successor; it must never silently copy a parent's or predecessor's participation consent. No hand-over or capability-revocation API exists.

## 12. Topics — future

Opt-in subscriptions and bounded fan-out are the proposed alternative to global broadcast. No topic service exists. Agent-to-agent communication stays inside SubSpaces.

## 13. State machines

### 13.1 Agent presence

```mermaid
stateDiagram-v2
    offline --> online: live registration or observed activity
    online --> offline: last_seen falls outside active window
```

This is a derived view, not stored transition truth or an eviction process. The default window is ten minutes. There is no idle/away/archive state.

### 13.2 SubSpace and membership lifecycle

```mermaid
stateDiagram-v2
    [*] --> open: confirmed creation
    open --> closed: owner closes with native confirmation
    note right of closed: retained and readable to entitled members
```

Membership generations end only through leave/removal. Rejoining appends a new generation and consent. Inactivity causes neither membership end nor room closure. No deletion/purge transition is authorized. A self-space is opened on provisioning and never closed.

### 13.3 Approval outcomes

```mermaid
stateDiagram-v2
    [*] --> pending: encrypted proposal
    pending --> executed: native allow plus valid context
    pending --> denied: native refusal
    pending --> stale: context changed
    pending --> expired: deadline passed
    pending --> pending: no native UI or cancelled confirmation
```

Terminal decisions and one private outcome notice commit together. A live result read marks that notice delivered; otherwise it uses §7. No secret value travels in the notice.

### 13.4 Future key and A2A state machines

Capability claim/revocation and A2A Task state machines require separately approved designs. They do not replace the approval/dispatch timestamp transitions.

## 14. Data model (schema v7 as of 0.11.9; v13 in 0.13.0; v14 in 0.13.1)

```mermaid
erDiagram
    PRINCIPAL ||--o{ AGENT : owns
    AGENT ||--o{ AGENT : parents
    AGENT ||--o{ SUBSPACE : creates
    AGENT |o--o| SUBSPACE : "self-space"
    AGENT ||--o{ AGENT_COMPACTION : marks
    SUBSPACE ||--o{ SUBSPACE_MEMBER : generations
    SUBSPACE ||--o{ SUBSPACE_MESSAGE : orders
    SUBSPACE ||--o{ SUBSPACE_FIELD : shares
    SUBSPACE ||--o{ SUBSPACE_SECRET : "encrypts or vaults"
    SUBSPACE ||--o{ SUBSPACE_INVITATION : offers
    SUBSPACE ||--o{ SUBSPACE_REQUEST : receives
    SUBSPACE ||--o{ SUBSPACE_RECEIPT : "deduplicates"
    AGENT ||--o{ ACTION_APPROVAL : proposes
    ACTION_APPROVAL |o--o{ MEMBERSHIP_CONSENT : authorizes
    AGENT ||--o{ DISPATCH : receives
```

The diagram expresses logical relationships, not a claim that every edge is a SQL foreign key. `event` records each domain transition with hashes and lengths, never content. Schema v6 adds `subspace.kind` (`room` or `self`) with one self-space per Agent, retained and retired vault rows on `subspace_secret`, `membership_consent.basis` (`native`, or `self` with no approval) and `agent_compaction` markers. Room content (messages, fields, dispatch text, invitation/request and close notes, receipts) is stored as `enc1:` ciphertext. Exact fields, indexes and migrations are in `schema.sql`, `sqlite.ts`, LLD 07 and LLD 09. There are no capability-key, artifact, Locker, topic or remote-agent tables.

> **Amended by LLD 15 (§6.2; released in 0.12.5):** Schema v11 adds ten connector tables (`connector`, `connector_revision`, `sealed_value`, `connector_slot`, `connector_token`, `connector_tools`, `connector_use`, `connector_health`, `connector_share`, `host_entry_seen`) and the `agent.tools_seen` and `agent.tools_contract` fields.

> **Amended by LLD 16 (§12; built, not released):** Schema v13 adds `port_job`, `port_session`, `port_route`, `port_item`, `port_wake`, `port_digest`, `agent_turn` and `board_update`; `subspace_message` gains `via`, `status_item` and `wake`, and `agent` gains `session_ended_at`. A Port is a `port_session` row under its thread, in no Agent list, and `subspace.kind` gains `board` for the general space of each space and the one for all.

## 15. Deployment views

### 15.1 Storage

SQLite + an in-process wake notifier + local credential/encryption files. See DEPLOY.md for consistent backups; copying only the database loses the key needed for sealed room content, self-spaces and secrets.

### 15.2 Packaging topology

```mermaid
flowchart LR
    Local[Native adapters] --> Server[Native MainSpace or Docker container]
    Browser[Browser] --> Server
    Server --> Data[(Persistent SQLite and keys)]
```

Docker credentials must be provisioned to host adapters explicitly. Compose/Caddy is a proxy topology example, not an implemented multi-user deployment.

### 15.3 Scaled storage — future

Postgres, Redis, object storage and replicas are candidate components, not available runtime settings. MCP transports are stateful and in memory, so arbitrary replica routing is not supported by the current design.

### 15.4 Federation — future Box 6 Part 4

```mermaid
flowchart LR
    A[MainSpace A: local registry and native consent] -.->|future signed cards and authorized A2A Tasks| B[MainSpace B: local registry and native consent]
    B -.->|future results| A
```

Each side would retain its own identity, admission checks, human consent, ledger and host delivery. Membership cannot be inferred from a remote card; secret values must not become ordinary message parts. This depends on the required Box 3 identity work.

## 16. Trust boundaries

```mermaid
flowchart LR
    Host[Trusted host adapter or relay] -->|platform credential and session binding| Auth[MainSpace local auth]
    Model[Agent tool call] -->|bound session or thread identity| Auth
    Human[Thread human] -->|native host response| Consent[Guarded action decision]
    Auth --> Consent
    Auth --> Content[Member-only room and own self-space content]
    Owner[MainSpace owner] -->|separate owner credential| Meta[Room metadata, owner dispatch, ledger]
    Consent --> State[(Domain state and ledger)]
    Content --> State
    Meta --> State
```

The model, parent Agent, room owner and dashboard cannot manufacture a thread-human decision through an ordinary Agent tool. The owner credential reaches metadata, owner dispatch and the ledger, never room or self-space content; room dispatches appear redacted to the owner. The server holds the content key, so sealing protects against database copies and owner routes, not against someone who controls the server process or reads `secret.key`. The user's credential-readable filesystem and configured host plugins/hooks are inside the local trust boundary; MASP is not an OS sandbox.

## 17. Installation topology

```mermaid
flowchart TD
    Setup[masp-adapter setup] --> Server[Stage paired server runtime and start or find it]
    Server --> Keys[Server-created local credentials]
    Keys --> OCAuth[OpenCode origin-bound auth]
    Keys --> CCAuth[Claude Code origin-bound auth]
    Keys --> CXAuth[Codex origin-bound auth]
    Setup --> OC[Add plugin entry, preserve opencode.jsonc]
    Setup --> CC[Add hooks and stdio relay, preserve settings]
    Setup --> CX[Add hooks and relay for a supported engine]
    CC --> CHooks[Seven hook events, including PreToolUse]
    CX --> Trust[Native hook-trust review by the human]
```

One versioned `npx` command installs both packages. A remote URL alone does not provision credentials. Codex engines older than 0.165.0 or of a newer major than the newest verified engine fail the compatibility gate (`HOST_SUPPORT` in `@masp/shared`). Common tools, Black Boxes, other host adapters and federation remain roadmap work.

> **Amended by LLD 15 (§11; released in 0.12.5):** Common tools are no longer roadmap work: LLD 15 designs them as shared MCP connectors that MainSpace runs and every Agent calls through three fixed tools.
