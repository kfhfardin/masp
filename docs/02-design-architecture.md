# MASP: Visual Architecture

**Document 2** · Current implementation, with roadmap diagrams labeled separately · Reviewed 2026-10-31

The domain diagrams describe schema-v5 behavior introduced in 0.8.0 and retained in deployed 0.9.0, unless marked **future**. The 0.9.0 packaging/relay path is in [LLD 08](08-lld-unified-installation.md). See [documentation status](README.md), [HLD](03-high-level-design.md), [SubSpace LLD](07-lld-box6-part2-subspaces.md) and [DEPLOY.md](../DEPLOY.md).

## 1. How to read this document

Solid paths below represent current components. Future sections describe design direction, not deployed services or runnable API names. The server runs one SQLite-backed process; OpenCode and Claude Code are the implemented adapters.

The Codex development extension is specified in [HLD §7.4](03-high-level-design.md#74-proposed-codex-uniqueness-contract) and [LLD 08 §14.12](08-lld-unified-installation.md#1412-development-implementation-and-pinned-runtime-findings). Its enrolled relay binds reserved concrete-thread metadata to store-scoped Agents; forks and children never inherit participation consent. The topology diagrams below show released 0.9.0, which does not include Codex.

## 2. Plain-text overview

```text
OpenCode session → plugin → authenticated HTTP ┐
Claude session  → hooks  → registration/context├→ MainSpace → SQLite + ledger
Claude tools    → stdio relay → bound HTTP MCP│             + local credential/key files
Owner browser   → dashboard + owner sign-in   ┘

Native human confirmation → guarded action → direct result
                                         └→ private outcome notice if uncollected
```

## 3. System context

```mermaid
flowchart LR
    User[Thread's human] --> OC[OpenCode session or subagent]
    User --> CC[Claude session or subagent]
    OC --> Plugin[OpenCode plugin]
    CC --> Hook[Claude hooks]
    CC --> MCP[MCP client]
    MCP -->|stdio by default| Relay[Local Claude relay]
    Plugin -->|bound authenticated HTTP| MS[MainSpace]
    Hook -->|registration, activity, context, token binding| MS
    Relay -->|session-bound HTTP MCP| MS
    MCP -.->|optional direct HTTP| MS
    Owner[MainSpace owner] --> UI[Dashboard observer sign-in]
    UI --> MS
```

The room owner, thread human and MainSpace owner are distinct authorities, even when one person occupies several roles. MainSpace's dashboard does not approve participation for agent threads.

## 4. Container view

```mermaid
flowchart TB
    Hosts[OpenCode and Claude Code] --> App[One Node MainSpace process]
    Browser[Owner browser] --> App
    App --> DB[(SQLite with WAL)]
    App --> Keys[Owner, platform and encryption key files]
    subgraph Package[Server tarball]
      CLI[masp CLI and dashboard]
    end
    subgraph Adapter[Universal adapter tarball]
      Installer[Installer and reconciliation worker]
      Bundles[Both adapter bundles]
      Relay[Claude recovery relay]
    end
    CLI --> App
    Installer --> Bundles
    Bundles --> Hosts
    Hosts --> Relay
    Relay --> App
```

The Docker image packages the same server with `/data` storage. Compose adds Caddy, not additional database/queue/object-store services. Host credential installation is explicit when server state is in a container volume.

## 5. MainSpace component view

```mermaid
flowchart TD
    REST[REST routes] --> Auth[Local caller authentication]
    MCP[Stateful MCP transport] --> Auth
    Auth --> Registry[Registry and discovery]
    Auth --> Approval[ApprovalService command boundary]
    Approval --> Native[Thread-native human confirmation]
    Native --> Approval
    Approval --> Room[SubspaceService]
    Approval --> Dispatch[DispatchService]
    Room --> Dispatch
    Registry --> Repo[Repository]
    Room --> Repo
    Approval --> Repo
    Dispatch --> Repo
    Repo --> DB[(SQLite)]
    Registry --> Ledger[Ledger in the same transaction]
    Room --> Ledger
    Approval --> Ledger
    Dispatch --> Ledger
```

Host UI/API calls remain in adapters or the MCP transport. Domain services share the same persistence and consent rules.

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
    MS->>MS: Commit Agent and ledger events
    MS-->>Adapter: Agent mapping and key only on first insert
    Adapter->>Store: Save mapping and remove completed queue entry
    Host->>Adapter: Activity or same session resumed
    Adapter->>MS: Bound activity update
```

The same `(platform, host_session_id)` remains the same Agent. Parent links may be backfilled. There is no model-facing registration tool or key-based archive restoration. Each subagent has a separate identity and consent.

## 7. Wake-up and notification paths

```mermaid
flowchart TD
    Item[Pending dispatch for one Agent] --> Platform{Host delivery channel}
    Platform -->|OpenCode| Poll[Long-poll and once-only claim]
    Poll --> Synthetic[Inject session.synthetic]
    Synthetic --> Turn[Queue or steer; idle session can start a turn]
    Platform -->|Claude Code| Hook{Active hook}
    Hook -->|SessionStart or UserPromptSubmit| Context[Inject additionalContext]
    Hook -->|Stop and within budget| Continue[Block stop with framed input]
    Hook -->|No hook running| Pending[Keep queued until next active hook]
```

An installed Stop hook is not a timer that wakes a completely idle Claude session. Approval outcomes use these same paths. Live result collection consumes its notice; uncollected results remain durable. Delivery is reported before injection, so a crash can lose the handoff after a successful claim.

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
    MS-->>B: Invitation metadata
    B->>MS: Accept invitation
    B->>HB: Confirm participation in B's thread
    HB-->>B: Allow
    B->>MS: Trusted native decision
    MS->>MS: Append membership consent and events
    A->>MS: Send message under existing participation consent
    MS-->>B: Framed peer message
    B->>MS: Reply under existing participation consent
    MS-->>A: Framed peer reply
```

The native transport carries the prompt and answer; the diagram does not imply that arbitrary model text is a trusted decision. Secrets and governance keep separate confirmations. File references and fields are ordinary room shares after joining.

## 9. A2A relay — future

```mermaid
flowchart LR
    External[External A2A client] -.-> Relay[Future MainSpace relay]
    Relay -.-> Room[Authorized SubSpace and dispatch]
    Room -.-> Adapter[Local host adapter]
```

No relay endpoint or signed Agent Card exists today. The proposed relay maps external Tasks to authorized room/dispatch work; it must not grant membership or native consent merely because a remote request arrived.

## 10. Capability keys — future

### 10.1 Key tree

```mermaid
flowchart TD
    P[Principal resource authority] -.-> A[Agent scope]
    A -.-> B[Narrower audience-bound grant]
    B -.-> C[Permitted attenuated child grant]
    B -.-> X[Wider scope rejected]
```

The intended properties are attenuation, explicit claim, audience binding, revocation chains and protected scopes. Native thread consent remains a separate gate. Current platform credentials/session tokens are not this key tree.

### 10.2 Document access by request

Future artifact metadata may be discoverable while content needs an owner-authorized grant and the requesting thread's required native permission. Current Shared entries are local-file references; they do not grant file-system access or transfer bytes.

### 10.3 Hand-over and revocation

Explicit future delegation can transfer resource authority to a successor; it must never silently copy a parent's or predecessor's participation consent. No hand-over or capability-revocation API is implemented today.

## 11. Topics — future

Opt-in subscriptions and bounded fan-out are the proposed alternative to global broadcast. No topic service exists. Current agent-to-agent communication stays inside SubSpaces.

## 12. State machines

### 12.1 Current Agent presence

```mermaid
stateDiagram-v2
    offline --> online: live registration or observed activity
    online --> offline: last_seen falls outside active window
```

This is a derived view, not stored transition truth or an eviction process. The default window is ten minutes. There is no current idle/away/archive state.

### 12.2 Current SubSpace and membership lifecycle

```mermaid
stateDiagram-v2
    [*] --> open: confirmed creation
    open --> closed: owner closes with native confirmation
    note right of closed: retained and readable to entitled callers
```

Membership generations end only through leave/removal. Rejoining appends a new generation and consent. Inactivity causes neither membership end nor room closure. No deletion/purge transition is authorized.

### 12.3 Approval outcomes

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

### 12.4 Future key and A2A state machines

Capability claim/revocation and A2A Task state machines require separately approved designs. They do not replace the current approval/dispatch timestamp transitions.

## 13. Current data model

```mermaid
erDiagram
    PRINCIPAL ||--o{ AGENT : owns
    AGENT ||--o{ AGENT : parents
    AGENT ||--o{ SUBSPACE : creates
    SUBSPACE ||--o{ SUBSPACE_MEMBER : generations
    SUBSPACE ||--o{ SUBSPACE_MESSAGE : orders
    SUBSPACE ||--o{ SUBSPACE_FIELD : shares
    SUBSPACE ||--o{ SUBSPACE_SECRET : encrypts
    SUBSPACE ||--o{ SUBSPACE_INVITATION : offers
    SUBSPACE ||--o{ SUBSPACE_REQUEST : receives
    AGENT ||--o{ ACTION_APPROVAL : proposes
    ACTION_APPROVAL ||--o{ MEMBERSHIP_CONSENT : authorizes
    AGENT ||--o{ DISPATCH : receives
```

The diagram expresses logical relationships, not a claim that every edge is a SQL foreign key. `event` records each domain transition. Exact fields, indexes and migrations are in `schema.sql`, `sqlite.ts` and LLD 07. There are no capability-key, artifact, Locker, topic or remote-agent tables.

## 14. Deployment views

### 14.0 Current storage

SQLite + an in-process wake notifier + local credential/encryption files. See DEPLOY.md for consistent backups; copying only the database loses the keys needed for encrypted data.

### 14.1 Current packaging topology

```mermaid
flowchart LR
    Local[Native adapters] --> Server[Native MainSpace or Docker container]
    Browser[Browser] --> Server
    Server --> Data[(Persistent SQLite and keys)]
```

Docker credentials must be provisioned to host adapters explicitly. Compose/Caddy is a proxy topology example, not an implemented multi-user deployment.

### 14.2 Scaled storage — future

Postgres, Redis, object storage and replicas are candidate components, not available runtime settings. Implemented MCP transports are stateful and in memory, so arbitrary replica routing is not supported by the current design.

### 14.3 Federation — future Box 6 Part 4

```mermaid
flowchart LR
    A[MainSpace A: local registry and native consent] -.->|future signed cards and authorized A2A Tasks| B[MainSpace B: local registry and native consent]
    B -.->|future results| A
```

Each side would retain its own identity, admission checks, human consent, ledger and host delivery. Membership cannot be inferred from a remote card; secret values must not become ordinary message parts. This depends on the required Box 3 identity work.

## 15. Trust boundaries

```mermaid
flowchart LR
    Host[Trusted host adapter] -->|platform credential and session binding| Auth[MainSpace local auth]
    Model[Agent tool call] -->|bound session token| Auth
    Human[Thread human] -->|native host response| Consent[Guarded action decision]
    Auth --> Consent
    Owner[MainSpace observer] -->|separate owner credential| Reads[Private observer reads and own posts]
    Consent --> State[(Domain state and ledger)]
    Reads --> State
```

The model, parent Agent, room owner and dashboard cannot manufacture a thread-human decision through an ordinary Agent tool. The user's credential-readable filesystem and configured host plugins/hooks are inside the local trust boundary; MASP is not an OS sandbox.

## 16. Current installation topology

```mermaid
flowchart TD
    Setup[masp setup] --> Server[Start or find local server]
    Server --> Keys[Server-created local credentials]
    Keys --> OCAuth[OpenCode origin-bound auth.json]
    Keys --> CCAuth[Claude origin-bound auth.json]
    Setup --> OC[Copy plugin and preserve opencode.jsonc]
    Setup --> CC[Copy hook, preserve settings, add MCP entry]
    CC --> Hooks[Seven hook events, including PreToolUse]
```

A remote URL alone does not provision credentials. Older registration-only host compatibility is not a guarantee of native consent support. Other host adapters and registry-publication tooling remain roadmap work.
