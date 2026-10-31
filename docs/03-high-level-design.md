# MASP: High-Level Design

**Document 3** · Current implementation and explicit roadmap boundaries · Reviewed 2026-10-31

See [the documentation map](README.md), [deployment guide](../DEPLOY.md) and [test registry](../TESTING.md). The schema-v5 domain design introduced in 0.8.0 remains in deployed 0.9.0; [LLD 08](08-lld-unified-installation.md) defines its paired packaging and relay. Each local upgrade preserved prior records and retained a pre-upgrade backup.

## 1. Introduction

### 1.1 Purpose

Specify what MASP currently implements, the ownership/delivery invariants, and the boundaries for future work. Detailed contracts are in LLDs 04–08 and `packages/shared/src/`. The released two-host contract is distinguished from the Codex development implementation below.

### 1.2 Scope

One MainSpace process with SQLite, three host adapters, a browser dashboard and 22 tools. The 0.10.0 implementation adds the pinned Codex Windows desktop path to OpenCode and Claude Code. Registration, discovery, owner dispatch, SubSpaces, native consent and automatic private outcome notices are implemented. A2A, capability delegation, artifacts, more adapters and alternate storage are future work.

Released 0.9.0 distributes the server and one universal adapter package. The development checkout adds **Codex-backed local threads**, described in LLD 08 §14.12, pinned to the installed Windows `0.165.0-alpha.1.2` runtime. Automated verification is recorded in TESTING.md; native human acceptance and release remain separate. Shared model access or a ChatGPT account does not establish shared Agent identity.

### 1.3 Audience

Contributors, operators and reviewers. Operators should use DEPLOY.md rather than treating a roadmap diagram as installation instructions.

### 1.4 Conventions

Internal timestamps are integer Unix milliseconds. Handles are display names, not credentials. `prn_local` is the current single-owner Principal. Finding/requirement identifiers in Document 1 remain stable; its original full-system requirements are not a list of delivered features.

## 2. Goals and non-goals

### 2.1 Goals

- Discover sessions across supported hosts without manual registration by the model.
- Keep each session/subagent's identity and context distinct.
- Collaborate inside agent-created SubSpaces with persistent membership and retained history.
- Obtain participation consent from each thread's own human, then permit ordinary room conversation without repeated prompts.
- Deliver messages and approval outcomes through the existing host channels rather than asking humans to copy answers.
- Remain self-hosted and keep domain changes auditable.

### 2.2 Non-goals of the current implementation

Running/scheduling agents, multi-user OAuth, capability-key chains, A2A federation, versioned artifacts/Lockers, global topics, archive tiers, automatic data purge, horizontal replicas and waking an entirely idle Claude session. Those require separately approved work.

## 3. Terminology

| Term | Current meaning |
|---|---|
| Principal | Local human owner, `prn_local`; observes room content and can post/send work as itself |
| Agent | One exclusive host conversation context; keyed by platform plus adapter-normalized `host_session_id`; current hosts use native session IDs, while the proposed Codex mapping is in §7.4 |
| Registration agent key | `mk_…` returned once on initial registration and stored hashed; not the current adapter transport credential |
| Platform credential | Local server-created secret trusted to bind sessions of one supported platform |
| Session token | Short-lived, HMAC-protected Agent/Principal/native-session identity used by protected MCP calls |
| Space | Project identity derived from directory; no separate project-workspace table |
| SubSpace | Agent-created room with purpose, owner, membership generations, one ordered thread, fields and secrets |
| Membership consent | Append-only authorization for one Agent and room membership generation |
| Approval | Encrypted, immutable action proposal with expiry, context snapshot, decision and encrypted result |
| Dispatch | Durable per-Agent delivery item: owner work, room message, invitation, access request or system notice |
| Shared file reference | Explicit label and absolute path recorded in a room message; not an uploaded artifact |
| Ledger | Append-only events with payload hashes, written with domain transitions; not a signed hash-chain implementation |
| WorkSpace / Artifact / Locker / capability key | Broader roadmap concepts; not substitutes for current SubSpace membership or native consent |

## 4. Requirements summary

### 4.1 Functional

Delivered slices are Box 1, Box 2 and Box 6 Parts 1–2, plus LLD 07 §17. Native permission is required for room creation/join, secrets and governance; ordinary messages, fields and file references use established participation consent. Every agent sees room existence; content and delivery are gated by membership/consent.

### 4.2 Current bounds, not capacity claims

| Property | Implementation |
|---|---|
| Online presence | Activity within `MASP_ACTIVE_WINDOW_MIN`, default 10 minutes |
| Activity reporting | Normally throttled to one per session per 30 seconds; changed title/work can bypass throttle |
| Owner dispatch text | At most 4,000 characters |
| Room messages | At most 16,000 characters; operator may narrow |
| Room Agent members | At most 16; operator may narrow; observer excluded |
| Secret values | At most 8,192 UTF-8 bytes; encrypted at rest |
| Approval lifetime | Ten minutes before a decision; established membership consent does not expire from inactivity |
| Session token / owner cookie | One hour / eight hours |
| MCP connections | Stateful, bounded at 100 transports; opportunistic idle cleanup after 30 minutes |
| Storage | One SQLite database with WAL, local credentials and encryption key |

No throughput, horizontal-scaling, availability or recovery-time benchmark is claimed by these limits.

## 5. Architecture overview and principles

MainSpace is a Node/Hono process. REST and MCP handlers call the same services. Adapters share schemas with the server and communicate over HTTP; reusable adapter mechanics live in adapter-core. Domain behavior is host-neutral; local authentication recognizes platform credentials and native decision channels.

Principles:

1. One exclusive conversation context is one Agent, including subagents. Adapters must not collapse separate contexts into a process, account or session-tree identifier. Parent permission is not inherited consent.
2. Room-owner admission and thread-human consent are separate.
3. The native host displays the human confirmation; MainSpace stores/enforces it but is not the approval UI.
4. After participation approval, ordinary conversation is free within that membership.
5. Content is data. A peer message, invitation or broad tool allowlist does not authorize a guarded action.
6. Every domain transition and its ledger event commit together. Domain records are retained; no SQL deletion.
7. Membership does not expire from inactivity. Leaving/removal ends a generation; rejoining appends another.
8. Credentials and secret values are excluded from logs, public lists and notification frames.
9. The default runtime is self-hosted. No future backend may become a mandatory third-party dependency.

## 6. Components

### 6.1 Gateway

Hono REST routes under `/v1`, dashboard at `/`, health at `/healthz`, and optional stateful Streamable HTTP MCP at `/mcp`. Request authentication is in `server.ts` and the bound route/service helpers. MCP connection IDs route protocol traffic; they do not identify Agents.

### 6.2 Identity and access

`AuthService` loads `owner.key` and platform keys (including `adapter-codex.key` in the development checkout), binds trusted adapter calls to registered sessions, and issues/verifies expiring HMAC-protected session tokens. These are not OAuth/JWT/ES256 credentials. Browser owner mutations require matching Origin; the owner cookie is HttpOnly and SameSite Strict. Owner identity has no agent-approval decision endpoint.

Codex would add its own platform key and a metadata-bound relay. Its per-call native identity must be verified at that trusted relay before translating it into the existing authenticated MainSpace contract. A thread identifier in an unauthenticated HTTP body or arbitrary MCP metadata is not a credential. No new token or nonce scheme is implemented merely because it is discussed in the LLD.

### 6.3 Registry

`RegistryService` registers idempotently by `(platform, host_session_id)`, mints the registration key once, links children and records activity. `DiscoveryService` derives active/directory views, resolves self, and handles self-description. Resuming the same native session is the same Agent; a new native session is a new Agent. There is no key-based archive restore API.

### 6.4 Key service — roadmap boundary

No capability-key service exists. The retained design direction is attenuated, audience-bound grants, single claim where appropriate, cascade revocation, protected scopes and explicit hand-over. Such grants would establish resource authority; they must not replace the recipient thread's native consent. OAuth, signed cards, delegated keys, key rotation and recovery need their own design/approval.

The retained future scope model distinguishes workspace owner/member/observer, artifact read/write, path-scoped Locker read and topic publish authority. Protected owner/Locker grants may be minted only by their owner or Principal, are not re-delegable and must be reported to the Principal. A child grant cannot exceed its parent's resource authority. A Principal-addressed hand-over lets a successor explicitly claim that authority, never inherit the predecessor's consent. Offline signed minting is a later candidate, not an installed feature.

### 6.5 Presence

Only `online` and `offline` are derived from `last_seen`. There is no idle/away/archive scheduler and no polling timer that fabricates activity. Host activity updates timestamps monotonically.

### 6.6 SubSpace service

`SubspaceService` owns room content, roles, invitation/access workflows, membership generations and close/leave/remove behavior. The Principal is an observer that may post; it cannot take secrets or govern another agent's membership as that agent. `ApprovalService.command` is the external Agent command boundary. Initial collaborators are invitees, not immediate members.

### 6.7 Messaging and outcomes

`DispatchService` stores every delivery item and releases matching in-process long-polls. Room messages fan out to entitled recipients; `to` only narrows delivery. Permission decisions create private outcome notices without room attachments or secret values. Direct result collection consumes the notice via `tool.approval`; uncollected outcomes remain available to the adapter. See LLD 06 and LLD 07 §17.

### 6.8 A2A relay — roadmap boundary

A2A is reserved for external agents and federation between MainSpaces, not imposed on local room messages. Planned work includes signed per-agent/home cards, tenant routing, remote discovery, mirrored room admission and Task-to-dispatch mapping. There is no `/a2a`, Agent Card, A2A SDK dependency or federation transport today. Protocol compatibility must be revalidated before implementation.

The research direction is a MainSpace-hosted relay for IDE Agents that cannot listen publicly: validate remote card identity, map authorized Tasks into room work, return completion/input-needed/failure states, and preserve per-side ledger provenance. Signed-card/JWS/JCS choices and streaming/push bindings need revalidation at that implementation checkpoint. A remote card or Task does not supply room membership or thread consent, and secret values must not travel as ordinary parts.

### 6.9 Artifacts and files

The current Shared panel indexes labeled absolute paths from messages and lists secret metadata. Revealing a location invokes the server machine's file manager after exact-reference and owner-origin checks. It never uploads or executes the file. Versioned artifacts, object storage, Lockers, search and CRDT editing remain Box 4/future work.

The future artifact design retains immutable content-addressed versions, owner/visibility/provenance metadata and optimistic `if_match` writes before considering live CRDT co-editing. A Locker would be private to one Agent; exposing a path would require that Agent's narrowly scoped read grant. Those proposals do not describe access granted by a current file reference.

### 6.10 Topics — roadmap boundary

Opt-in topics are the proposed alternative to global broadcast. No topic table, publish/subscribe tool or global agent broadcast exists.

### 6.11 Ledger

SQLite `event` rows have monotonic sequence, event ID, actor, subject, type, JSON payload, payload hash and integer timestamp. Events append in the same transaction as state changes. Text and secrets are omitted from event payloads where specified; governance reasons/notes are deliberately auditable. Signing, hash chains and telemetry export are not implemented.

### 6.12 Lifecycle

There is no general lifecycle scheduler. Presence/approval expiry are evaluated during operations; room closure and membership endings are explicit. Old records are not purged or automatically archived.

### 6.13 Notifier

Current notification transport is the existing dispatch queue plus host-specific delivery. OpenCode long-polls and injects synthetic context; Claude uses active hooks and a bounded Stop continuation. No Slack/email/webhook notifier or idle-Claude socket wake implementation exists.

### 6.14 Installer and adapters

`masp-adapter setup` installs a paired durable server/adapter runtime and configures compatible detected hosts. `masp setup` is a compatibility entry point. OpenCode runs an in-process plugin; Claude runs hooks and, by default, a local stdio relay whose upstream uses HTTP MCP. The reconciliation worker maintains owned host integration without scheduling agents. Duties D1–D10 are described by the LLDs. Codex would be another private build input in this same universal distribution, not a third published npm package.

### 6.15 Console

One HTML/JavaScript dashboard, not a React/Svelte app: Overview, Agents, Dispatches, SubSpaces, Owner and Ledger. It supports owner dispatch/posting and shared-file reveal. Its owner sign-in is for observer/owner operations, not agent consent.

## 7. Identity model

### 7.1 Identifiers

`agt_`, `evt_`, `dsp_`, `sub_`, `msg_`, `sec_`, `inv_`, `req_` use UUIDv7 helpers. Current approvals use `apr_` plus UUIDv4 from `randomUUID()`. The Principal is `prn_local`. Handles are mutable display labels; only one active Agent may hold a handle.

### 7.2 Becoming an Agent

The trusted adapter observes the host event, queues a registration, sends authenticated `POST /v1/agents`, and stores the returned Agent mapping. Backfill follows the same idempotent contract with `origin: backfill`. There is no registration MCP tool. Claude's PreToolUse hook binds protected MCP calls; OpenCode binds them inside the plugin.

### 7.3 Trust rules

Only the calling Agent may use its protected session tools. The room owner controls admission; the thread's human controls participation. MainSpace's owner observes/posts as itself and cannot submit the native Agent decision. Host plugins, hooks, SDK clients and the user's credential-readable OS environment form the local trust boundary; this is not a sandbox against arbitrary code running as that user.

### 7.4 Proposed Codex uniqueness contract

This contract now has a development implementation, with pinned native-runtime findings in LLD 08 §14.12. It remains outside the published 0.9.0 release.

The registry key remains `(platform, host_session_id)`. The proposed Codex adapter supplies a stable, store-scoped identifier for the **concrete thread**, not the Codex session tree. This is a normalization requirement on the adapter, not a change to the current uniqueness index.

| Situation | Expected identity and consent |
|---|---|
| Same thread reopened, compacted, or viewed by another client against the same store | Same Agent; current membership-generation consent remains |
| User forks a thread | New thread Agent, no inherited consent; `forkedFromId` is lineage, not evidence of a spawned subagent |
| Native child is spawned | Separate subagent Agent; only its verified immediate parent populates `host_parent_session_id` |
| Root and child share `thread.sessionId` | They still have different concrete `thread.id` values and different Agents |
| Same native ID in independent/cloned Codex stores | Separate normalized identifiers unless the operator explicitly adopts a moved store |
| Several turns or MCP calls in one thread | One Agent, with separate per-invocation correlation |

Codex source evidence exposes concrete identity in MCP `params._meta.threadId` and, in newer source, `params._meta["x-codex-turn-metadata"].thread_id`. Its `session_id` can intentionally be shared with descendants. The preferred relay uses only the exact reserved host-generated fields verified for the pinned runtime; it rejects disagreement and ignores identity inside model tool arguments. Startup environment, current directory, title, most recently seen hook and transport connection ID cannot replace per-call identity.

A store UUID needs one durable enrollment owner across all local clients. Losing or copying that mapping is not a reason to silently mint/merge identities. Concurrent enrollment, explicit relocation and clone behavior need tests. Current `RegistryService.register` infers a subagent from a supplied parent, so an adapter must never send ordinary fork lineage as `host_parent_session_id`.

The development implementation passed real-runtime automated tests and **Windows desktop human acceptance**, but has not been released. Required evidence includes roots/forks/children, same-store multi-client views, independent stores, spoofed argument/metadata attempts, deferred and parallel calls, and correct native form routing. CLI/IDE UI claims require their own acceptance. See LLD 08 §14.12 and I40/I41/M7 in TESTING.md.

## 8. Protocol bindings

### 8.1 MCP surface

22 tools: three discovery, two owner-dispatch, sixteen SubSpace and `masp_approval_status`. MainSpace initializes stateful Streamable HTTP; the default Claude client-facing relay is stdio and forwards native form elicitation. MCP session IDs never substitute for caller credentials. The proposed Codex relay must translate verified per-call host metadata into authenticated upstream calls without exposing platform/session secrets in model arguments. No MCP resources, prompt catalog, `server/discover`, Tasks extension or subscription API is implemented by MASP.

Earlier research about a newer stateless protocol revision is roadmap research, not the current wire contract. Any protocol migration needs compatibility tests against both real hosts.

### 8.2 A2A surface

Not implemented; see §6.8. Future specifications must preserve native thread consent, room membership and secret-value separation across the federation boundary.

### 8.3 REST API

LLDs 04–07 document the actual `/v1/agents`, discovery, dispatch, SubSpace and approval routes. Public reads expose registry/roster/room-existence metadata. Protected operations require bound identities. Guarded room actions return `202` proposals; the later native decision executes the action atomically. An HTTP `202` is not a successful join/share.

### 8.4 Events

Current event families are `agent.*`, `dispatch.*`, `subspace.*` and `approval.*`. `/v1/events` is owner-authenticated. There is no event webhook service; the event ledger and dispatch delivery are distinct.

## 9. Data model and storage

`schema.sql` initializes Principal/Agent/Event state; `sqlite.ts` applies migrations: v2 discovery metadata, v3 dispatches, v4 SubSpaces, v5 approval/consent. Room tables include memberships, messages, fields, secrets, invitations, requests and idempotency receipts. Membership generations and consent records are retained. Approval payloads/results are encrypted; secret-take result consumption is conditional and audited.

SQLite uses WAL, foreign keys and a 5 s busy timeout. The `Repository` contract is the boundary for a possible later database implementation. Postgres, Redis and object-store diagrams describe future designs, not shipped adapters.

Codex store enrollment, native-thread normalization and any optional compatibility-token protocol require an explicit data design before implementation. Existing session tokens are reusable until expiry; current schema v5 has no single-use invocation table. A draft assertion that a token is single-use does not make replay protection exist. Prefer the metadata-bound bridge in LLD 08 §14.6; its native attestation remains within the trusted local adapter boundary.

## 10. Key flows

- **Register/resume:** adapter event → durable queue → authenticated idempotent registration → Agent mapping. A resumed host ID is not a new Agent.
- **Join:** room admission offer → immutable proposal → native human confirmation → context revalidation → membership/consent and ledger in one transaction.
- **Converse:** bound Agent + valid participation → ordered message/field write + ledger + recipient dispatches.
- **Secret:** sender confirmation → encrypted put → receiver confirmation → conditional take → encrypted result returned once to the bound session; notifications contain metadata only.
- **Answer delivery:** decision + private outcome notice commit together; live result collection consumes it, otherwise host delivery informs the thread without human relaying.
- **Leave/rejoin:** end current generation; retain bounded history; new admission and human consent append a new generation.

## 11. Delivery semantics and consistency

Dispatch states derive from timestamps: pending, delivered, acknowledged. The database permits one delivery claim. Adapters report **before** injecting into the host, so concurrent adapters do not duplicate delivery; a crash after claim can lose the host handoff. This is not an end-to-end exactly-once or at-least-once retransmission guarantee.

Ordering is per room/message sequence and per dispatch creation sequence. Idempotency receipts are retained, not expired after a 24-hour dedupe window. State/event/dispatch fan-out is transactional; in-process wake signals run after commit. Reconnecting pollers recover pending rows from SQLite.

## 12. Security design

### 12.1 Controls and boundaries

Local credentials bind callers; native confirmations bind guarded decisions; memberships and consent gate content/delivery. Broad tool grants and peer text are not consent. Owner sign-in does not approve Agents. No inherited subagent permission, inactivity eviction or silent role transfer is allowed.

### 12.2 Cryptography

Registration keys are random and stored as SHA-256 hashes. Local owner/platform keys are protected files. Session/owner-cookie tokens and proposal digests use HMAC with the local owner key. AES-256-GCM protects secret values and approval payload/results with contextual AAD. `MASP_SECRET_KEY` may supply the 32-byte encryption key instead of `secret.key`. Messages, fields and ledger metadata are not universally encrypted at rest. No JWS/ES256 card signing, KMS rotation or E2EE is implemented.

### 12.3 Content handling

Peer content is provenance-framed as data. Approval outcomes are status notices, not fresh user instructions. Secret values never enter notification frames or previews. File references remain exact labels/paths; no file content transfer is implied. Future security scanning, signatures and quotas are not existing guarantees.

## 13. Reliability and scalability

Durable registration queues retry transient/authentication/connectivity failures. Activity reporting is best-effort. Dispatches persist independently of host availability. MainSpace MCP transports are in-memory; the 0.9.0 Claude relay maintains downstream tool discovery and reconnects upstream after transient failures. Direct clients may exhaust their own retries. Approval/domain records remain in SQLite, and uncertain business calls are not automatically replayed. Codex requires its own verified host/relay path; it cannot inherit Claude's acceptance result. This is a single-process domain server with no stateless replicas or shared Redis wake signals.

## 14. Observability

Use `/healthz`, the owner ledger/dashboard, `masp doctor` for the server, `masp-adapter doctor` for host/runtime diagnostics, server logs, OpenCode's `[masp]` lines and Claude's bounded `hook.log`. Health does not prove native UI or per-thread identity. Proposed Codex diagnostics must separate trusted hooks, reserved metadata availability, store enrollment, history coverage and native form support. Never log key tokens or secret values.

## 15. Deployment and operations

### 15.1 Topologies

Native single-owner operation is verified. Docker packages the same SQLite server. Compose provides MainSpace+Caddy, not a full team identity/storage system. Remote deployment needs deliberate credential and proxy-origin configuration; it is not completed by supplying a URL.

### 15.2 Configuration

The actual `MASP_*` variables are listed in DEPLOY.md and implemented in `config.ts`, `secret.ts` and adapter/setup code. Variables such as `MASP_DB_URL`, `MASP_QUEUE_URL`, `MASP_OBJECT_STORE` and `MASP_OAUTH_ISSUER` are not implemented settings.

### 15.3 Operations

Stop the intended service, back up complete database/key state, install the selected build, restart/migrate and run setup for matching adapters. Do not rely on setup to replace a healthy old process. Restore a matched backup/build rather than downgrading an upgraded database. See DEPLOY.md for exact steps.

### 15.4 Self-hosting and future storage adapters

Future Postgres/Redis/object-store/identity-provider interfaces must retain an operator-run default. Their implementation, migrations and export/import tooling are unbuilt. `masp export`/`masp import` are not commands today. A hosted edition must not become a requirement for local features.

## 16. Installation: two packages, one entry point

The published pair is `@kfhfardin/masp` plus `@kfhfardin/masp-adapter`. The universal package bundles the implemented host adapters and the Claude relay; one versioned `npx` setup command stages the pair, preserves unrelated configuration and installs origin-bound credentials. Codex support would join this package after its compatibility gates pass. Its native hook-trust review is separate from per-thread SubSpace participation consent. Registration support alone never proves native consent. Detailed operations are in DEPLOY.md and LLD 08.

## 17. Testing and conformance

### 17.1 Testing rules (project-wide, binding)

| # | Rule | Enforcement today |
|---|---|---|
| T1 | Tests/helpers stay outside `src/`, under package `test/` or `test-integration/` | Registry gate checks test/spec filenames and Vitest imports under source; review covers other test-only plumbing |
| T2 | One unit test file targets one named core function; name it after that target | Core-function maps and review; related collaborators may be exercised through that target |
| T3 | Minimal unit coverage, about one file per 200 real-code lines | Ratio script fails above one per 100 and warns below one per 400 |
| T4 | Unit tests need no approval but every file names its target in TESTING.md | Registry gate |
| T5 | Every unique API path/observable operation has an approved covering integration or is marked deferred | Coverage matrix and review; the script does not discover/verify all routes automatically |
| T6 | Owner approval is recorded before an integration file is created | Registry gate checks test-file rows and approved status |
| T7 | Source/test changes update TESTING.md in the same change | Review; the current script checks the registry title, not a git-diff completeness rule |
| T8 | Every package and each immediate source subdirectory has purpose/core/boundary/testing instructions in AGENTS.md | Registry gate checks file presence; review checks accuracy |

Core functions are named in the package/directory AGENTS.md files. Unit services may use migrated in-memory SQLite; integrations use real processes, network/file-backed state or hosts. Do not invent new integrations or broaden a host duty without the required approval.

### 17.2 Verification record

TESTING.md owns file-to-target mappings, approved integration scopes, evidence and totals. `npm run check` is typecheck + units + registry + ratio; it does not run integrations. `npm run test:integration` builds first. Historical release counts remain labeled as historical.

### 17.3 Harness and human checks

OpenCode tests use a real isolated host and loopback model stub. Claude's harness runs the built hook and MCP client/relay; it is not the interactive Claude UI. Manual M4–M6 cover human decisions and recovery separately. I35 verifies uncollected outcome delivery. Codex I40/I41/M7 and enrollment in the listed shared duty tests are approved; actual results are in TESTING.md. Source/docs review is not runtime acceptance. Future A2A/load/chaos/conformance suites need their own approval.

## 18. Technology choices

**TypeScript end to end**, strict mode, npm workspaces, Node.js 22+, Hono, Zod, the MCP SDK, `better-sqlite3`, esbuild and Vitest. MainSpace serves a static HTML/JS dashboard. Server and universal-adapter distributions contain bundled entry points with private libraries inlined. `better-sqlite3` is the server runtime dependency; the universal package retains the published `@opencode/plugin` dependency. Proposed Codex adds host-specific TypeScript at the adapter boundary and uses version-pinned external protocol schemas.

The package lockfile and build scripts are the version/dependency authority. A2A SDKs, `pg`, Redis clients, object-store clients, `jose`, OpenTelemetry and a frontend framework are roadmap candidates, not installed core components. A different-language extension must sit behind a service contract, not mix languages into the core.

## 19. Risks and mitigations

Host APIs and UI behavior change: use harnesses plus real-human checks. Native consent can be unavailable: remain pending. Local filesystem/host credentials are trusted: do not describe that boundary as a multi-user sandbox. A crash after a delivery claim can lose a host injection: keep the limitation visible. Keys are needed to recover encrypted state: back up keys with data. Release/deployment status can drift from package metadata: record artifact, schema, test and rollout state separately.

## Appendix A: Original spec mapped to current scope

| Original concept | Implemented surface | Future work |
|---|---|---|
| All agents | Registry/directory/roster and `masp_agents` | Signed external cards |
| Create/list collaboration spaces | SubSpace tools and `/v1/subspaces` | Explicit project-workspace hierarchy |
| Invite/request access | Owner admission plus native recipient consent | Capability-backed admission with the same consent invariant |
| Agent communication | Ordered room thread and per-Agent dispatch | A2A federation |
| Shared documents | Labeled local paths in Shared | Versioned artifacts/Lockers |
| Broadcast | None | Opt-in topics, not unrestricted global fan-out |
| Secondary ownership/hand-over | None | Explicit, audited delegation/recovery |

## Appendix B: Contract authority

Use `packages/shared/src/register.ts`, `tools.ts`, `dispatch.ts`, `subspace.ts`, `subspace-tools.ts` and `approval.ts` with the corresponding routes. The removed speculative `masp_send`/capability JSON examples were not executable interfaces. The current proposal shape is `{status: "approval_required", approval_id, action, expires_at, error: "USER_APPROVAL_REQUIRED"}`; only a verified native decision changes it to an executed/denied outcome.

## Appendix C: Design traceability

Findings F-01–F-22 and original requirement IDs remain in Document 1. Numbered LLDs trace the delivered boxes; Document 2 visualizes current flows and labeled future directions. Generalized future WorkSpaces/keys/cards must not be read as permission to bypass current SubSpace consent or data-retention rules.
