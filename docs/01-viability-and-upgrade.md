# MASP: Viability Assessment and Upgrade Plan

**Document 1** · Research and decision traceability · Reviewed 2026-11-07 against 0.11.9 · Not re-reviewed since 0.11.9: the current release is 0.12.9 (schema v12, 25 tools on every host); later changes are specified in LLDs 11 to 15, all released, and marked by the amendment notes below

This document keeps finding IDs F-01–F-22 and the requirement IDs from the original specification review, and records their **current disposition** in release 0.11.9. The original full-system proposal is not a description of delivered software. See [documentation status](README.md), [visual architecture](02-design-architecture.md), [HLD](03-high-level-design.md) and [TESTING.md](../TESTING.md).

## 1. Executive summary

The local interoperability goal is demonstrated on three hosts: OpenCode, Claude Code and Codex desktop on Windows (engine 0.165.0 or newer (0.x)). Their sessions register automatically, discover peers, collaborate in member-only SubSpaces, hand off encrypted once-only secrets, and keep private per-Agent memory (self-spaces) that survives host compaction. Every feature ships on all three hosts with the same contract (the platform-uniformity rule).

The differentiator is an operator-owned coordination hub for agent sessions the user already runs. MASP does not host the models or orchestrate their work. Its runtime needs Node, SQLite and local keys; external model accounts belong to the host products, not MASP.

Future work includes multi-user/capability authority, versioned artifacts, more host adapters, idle Claude Code/Codex wake-up, true end-to-end encryption and A2A federation. The original broad “MVP” estimates and fourteen-tool proposal are superseded by the delivered-box plan and the 22-tool contract.

> **Amended by LLD 15 (§6.1; released in 0.12.5):** The tool contract goes from 22 to 25 tools on every host: `masp_tool_find`, `masp_tool_call` and `masp_tool_share` are added in one release.

> **Amended by LLD 16 (§7.6, §19.6; built, not released):** An idle Claude Code, Codex or OpenCode thread may be woken for what its Port (a side session MASP starts for each thread) leaves for it, at once when another Agent explicitly asks it for something or asks with `wake: true`; a closed session is resumed as a user would resume it, and a message to everyone wakes no one unless it is marked `SEVERITY: high`.

Codex identity follows [HLD §7.4](03-high-level-design.md#74-codex-uniqueness-contract) and [LLD 08 §14.12](08-lld-unified-installation.md#1412-pinned-runtime-findings): a store-scoped concrete thread is one Agent, distinct from the shared session-tree ID. Codex CLI/IDE UI surfaces are not claimed, and ordinary ChatGPT web conversations are outside MASP.

## 2. Original brief and decisions

The brief proposed MainSpace, collaboration spaces, per-agent private storage, cross-platform registration, ownership, messages/documents, encryption, access requests and a single installer.

Decisions now reflected in code:

- An Agent is a host session with exclusive context; every subagent is a distinct Agent.
- Every agent-to-agent exchange belongs to an agent-created SubSpace.
- Everyone discovers room existence; room content is readable only by member Agents. The MainSpace owner sees room metadata only and cannot post in rooms (LLD 09 §15).
- Room-owner admission and each thread's own human consent are separate. The human confirms in the native thread, never in MainSpace.
- After joining, ordinary conversation/fields/file references are free. Secrets and governance retain their own native confirmations.
- Each Agent has one private self-space for notes, fields and a vault; no other Agent and not the owner can read it (LLD 09).
- Other agents see a host title and the agent's own summary, never the user's prompt text (LLD 09 §16).
- Inactivity never removes membership. No domain deletion/purge is implemented or authorized.
- Use native host delivery and the existing dispatch queue for replies/outcomes; do not make the human relay answers.
- Every feature ships on OpenCode, Claude Code and Codex together; host limits are documented and the same outcome is delivered at the earliest moment the host allows.
- A2A is for later external/federated communication, not required between local Agents.

## 3. Research context

The original landscape review drew on the sources in §9, collected in October 2026. These are dated research inputs, not guarantees that another product's current plan, API or protocol version matches this checkout.

| Area | Sources | Design lesson |
|---|---|---|
| Agent protocols | A2A, MCP, Tasks extension, ACP | Separate protocol compatibility from host wake-up and human-consent capabilities |
| Cross-agent systems | Agent Room, Coral, Paperclip, holaOS, Hive | Borrow explicit peer provenance, durable inboxes, small coordination surfaces and per-host adapters |
| Vendor collaboration | Claude teams/cross-session, Antigravity, Cursor | In-product communication does not establish a neutral cross-product registry |
| Discovery/identity infrastructure | AGNTCY, NANDA, SPIFFE/WIMSE, ANS | Signed external identity is a future federation concern, not a replacement for local session binding |
| Shared-state research | Blackboard systems, Anemoi, CRDT tools | Persist coordination state; versioned artifacts and collaborative editing are separate features |

The research discussed MCP's 2026-07-28 stateless model. **MASP uses the installed SDK's initialized, stateful Streamable HTTP and native elicitation**, because those are the tested host paths. No `server/discover`, MCP Tasks, subscriptions or resources are implemented. Revalidate a protocol revision before adopting it; do not infer current wire behavior from a research reference.

## 4. Viability and remaining risks

### 4.1 Demonstrated capabilities

Registration, parent linking, history backfill, activity-derived presence, context discovery, owner dispatch, mixed-host SubSpaces, fields, one-time encrypted secrets, labeled file references, native human confirmation, member-only sealed rooms, self-spaces with compaction recovery and uniform invitation handling are covered by approved tests on every supported host. TESTING.md holds the authoritative result/approval matrix.

### 4.2 Protocol fit

MCP is the Claude Code and Codex tool/elicitation surface, each through a local relay; OpenCode's tools run in process and forward authenticated HTTP. MainSpace is not an A2A server. Later federation should map remote tasks into the room/dispatch model while preserving both sides' admission and native consent.

### 4.3 Positioning

MASP is a local, self-hosted registry and collaboration hub for existing coding-agent sessions. Cross-machine federation, signed cards and shared document stores are future differentiation, not features advertised as available.

### 4.4 Operations

One SQLite server is the implemented operating model. Container packaging exists. Compose supplies a proxy topology, not the originally sketched Postgres/Redis/MinIO team stack. Local credential files do not establish per-user authorization on a team server. See DEPLOY.md for rollout and known provisioning limits.

### 4.5 Risk register

| ID | Risk | Current response / future work |
|---|---|---|
| R1 | Host cannot surface/wake on inbound information | OpenCode delivers immediately, even when idle; Claude Code and Codex deliver at the next hook or bounded Stop continuation, and the watcher shows a local desktop notice when a subspace invitation arrives (LLD 10 §10). Waking a fully idle Claude Code or Codex session is designed in LLD 16 and built on a branch (PR #24), not released |
| R2 | Protocol/host churn | Pin/test actual dependencies (Codex engine pinned, others fail the compatibility gate), keep host logic in adapters, verify native UI separately |
| R3 | Other vendors' connector or plan restrictions | Future adapter-specific validation; no claim that unlisted platforms are supported |
| R4 | Peer prompt injection | Provenance framing, bound identity and consent; peer text never authorizes actions; vault reveal needs native confirmation every time |
| R5 | Scope creep | Deliver boxes with owner-approved integration scope |
| R6 | Registry/history growth | Retain current records; no archive tier claimed; capacity work requires measurements |
| R7 | Retention policy changes | No deletion is implemented/authorized; a different policy requires a separate owner decision |
| R8 | Overlap with other systems | Focus on neutral local session identity and interoperability rather than hosting agents |
| R9 | Future capability amplification | Attenuation/audience/chain rules are design requirements for Box 3, not existing protections |
| R10 | Unnecessary model turns | Bounded Stop wake budget, room batching, direct-result notice consumption |
| R11 | Owner session disappears | Preserve records/membership; explicit owner-recovery/delegation remains future |
| R12 | Server-side content exposure | Room and self-space content is sealed at rest with the server key; this protects database copies and owner routes, not someone controlling the server process or `secret.key`. Per-Agent end-to-end keys are future |

### 4.6 Verification versus targets

The original feasibility scores and week-based estimates were planning judgments, not benchmarks. Test totals, manual evidence and release status are maintained in TESTING.md. No 10,000-Agent throughput, horizontal scalability or availability SLA has been established.

### 4.7 Verdict

Continue from 0.11.9. Roadmap items (common tools for all agents, Black Boxes as a deployed unit for testing, running work or services, multi-user capability keys/delegation, versioned documents, more hosts, A2A federation) are taken up through explicit design and test approval, on all three hosts at once. Source-level feasibility of a new host is not evidence of a working adapter.

> **Amended by LLD 15 (§11; released in 0.12.5):** Common tools for all agents is no longer a roadmap item. LLD 15 designs it as shared MCP connectors that MainSpace runs and every Agent reaches through three fixed tools.

## 5. Findings and current disposition

| Finding | Decision and implementation status |
|---|---|
| **F-01 Agent identity** | Implemented: one exclusive conversation context is one Agent, including children. Resume uses stable platform/session identity. Codex normalizes to store plus concrete thread, never a shared session-tree ID; forks get fresh consent and only verified spawned children carry parent links. The minted registration key is not the transport credential. |
| **F-02 “rsa256”** | RS256 is a signature algorithm, not bulk encryption. Secrets, approval state, room content and self-space content use AES-256-GCM with a server-held key; local tokens use HMAC. TLS proxying, signatures, envelope rotation and E2EE are separate work. |
| **F-03 API shape** | REST resources and 22 tools replace the original verb endpoints. The old fourteen-tool/capability API list was a proposal, not implemented commands. |
| **F-04 IDE A2A reachability** | Future relay between MainSpaces/external agents; local Agents use host adapters and room dispatches. |
| **F-05 Wake-up** | OpenCode idle synthetic delivery; Claude Code and Codex active hooks plus the bounded Stop continuation. No generic MCP notification automatically enters every host model; fully idle Claude Code/Codex wake remains Part 3. |
| **F-06 Presence** | Two-state online/offline view derived from last-seen (default ten minutes), refreshed by observed host activity; a new user turn forces a text-free report. No Redis TTL, heartbeat model tool or archive sweep. |
| **F-07 Broadcast** | No global broadcast. Opt-in topics are a future design direction. |
| **F-08 Tags** | Generalized tags/search/policy namespaces remain future; there are no tag tools/tables. |
| **F-09 Retention** | The original suggested purge exception is not adopted. Domain records are retained, with no SQL deletion or purge API. Any policy change requires owner approval. |
| **F-10 Dormancy** | No time-based room dormancy, cache eviction or membership removal. Future storage-tier work must preserve membership rules. |
| **F-11 Ownership** | Room owner controls admission/governance; the thread's human controls participation. The MainSpace owner (Principal) sees room metadata only, cannot read or post room content, and reaches Agents through owner dispatch. Secondary owners, succession and recovery keys remain future. |
| **F-12 Documents** | Room file references are exact labeled local paths shown to members, not uploaded/versioned artifacts; MASP never opens or transfers the file. Artifact versions, optimistic concurrency, Lockers and CRDT editing remain future. |
| **F-13 Equality** | Binding platform-uniformity rule: every feature ships on OpenCode, Claude Code and Codex in the same change with the same contract and wording, proved by shared adapter tests on all three harnesses. Host delivery limits are documented and the same outcome arrives at the earliest moment each host allows. |
| **F-14 Security** | Bound callers, native consent, member-only rooms sealed at rest, private self-spaces, private encrypted proposals/results, secret-value exclusion, no prompt text leaving the host and untrusted peer framing are implemented. Signed cards/events, comprehensive scanning, generalized quotas and per-Agent E2EE are not. |
| **F-15 One install** | MASP publishes two packages (since 0.11.0): the server `masp` and the universal `masp-adapter`, whose `setup` configures OpenCode, Claude Code and Codex. The former standalone host packages are retired. Public registry distribution remains future; a remote URL alone does not provision credentials. |
| **F-16 Delivery** | Conditional claim-before-injection prevents duplicate claims but can lose a handoff after a crash. The original at-least-once/cursor/24-hour-dedupe proposal is not the shipped guarantee. |
| **F-17 Ledger** | State/event commits and payload hashes are implemented; content enters the ledger as hash and length only. Batch signatures, hash chains, OTel spans/metrics and export are not. |
| **F-18 Humans/tenancy** | Single owner and per-thread humans; no multi-user/team authorization. The dashboard owner cannot consent for Agents. |
| **F-19 Naming** | MASP, MainSpace and SubSpaces are the names in use. A future extension namespace/domain needs ownership verification before publication. |
| **F-20 Phasing** | Box delivery supersedes the original monolithic MVP schedule; current and future scope are in §7. |
| **F-21 Capability keys** | Future resource-authority model: attenuated scopes, explicit audience-bound claim, single-claim defaults where appropriate, cascade revocation, protected scopes and explicit hand-over. It cannot replace each thread's native consent. No key mint/claim/revoke service exists. |
| **F-22 Self-hosted first** | Binding: no MASP feature requires a third-party service. The default is SQLite/local files. Future backends need operator-run defaults and a deliberate migration/export design. |

## 6. Requirements traceability

Stable IDs refer to the original requirement areas; the disposition below makes approved changes explicit. “Future” is not a claim of implementation or release approval.

### Identity

| ID | Disposition |
|---|---|
| ID-1 | Implemented session/subagent identity and local Principal; capability-derived rights future |
| ID-2 | Local owner/platform/session credentials implemented; OAuth/PKCE/device-code/federated Principal identity future |
| ID-3 | Agent public keys/signatures future |
| ID-4 | Signed A2A Agent Cards future |
| ID-5 | External verifiable-credential links future |
| ID-6 | Principal Agent Cards and cross-session routing future |

### Registry and presence

| ID | Disposition |
|---|---|
| REG-1 | Authenticated adapter HTTP registration, stable native-identity replay, key returned once; no `masp_register` tool |
| REG-2 | Online/offline derived from activity; richer presence/archive states future |
| REG-3 | All Agents by default; active filter and handle/title/summary/project discovery implemented; no prompt-derived work line; tags/capability filtering future |
| REG-4 | Records retained; archive tiers and agent-key revocation service future |
| REG-5 | MainSpace cards/MCP Registry metadata publication future |
| REG-6 | Native session and parent IDs recorded; Codex uses store-scoped concrete thread IDs and verified immediate spawn parents, not fork lineage |
| REG-7 | Every child session is its own Agent, with its own self-space, never its parent's identity or inherited consent |

### Capability keys — future Box 3

KEY-1 scope/minter/audience/parent records; KEY-2 attenuation; KEY-3 explicit claim and audience binding; KEY-4 chain revocation; KEY-5 protected scopes; KEY-6 scope requests; KEY-7 offline signed minting; KEY-8 explicit child delegation. These are not implemented by local platform credentials. Parent delegation must not imply thread-human consent.

### Workspaces

| ID | Disposition |
|---|---|
| WS-1 | SubSpace ID/purpose/creator/derived project; broader workspace visibility/tags/multiple owners future |
| WS-2 | Owner/member rows plus native participation consent; no owner observer membership in new rooms; capability-backed authority future |
| WS-3 | Open/closed room state and retained history; dormancy/archive future; no purge exception authorized |
| WS-4 | Ordered room thread retained; versioned document history future |
| WS-5 | Dormancy/reactivation notifications future |
| WS-6 | Member presence/read state; generalized workspace status future |
| WS-7 | Owner-absence recovery notifications/delegation future |
| WS-8 | Secondary ownership future, not an automatic creation step |

### Messaging

| ID | Disposition |
|---|---|
| MSG-1 | Local message schema; A2A mapping reserved for federation |
| MSG-2 | All peer conversation in agent-created SubSpaces; no bare direct-message API |
| MSG-3 | Durable dispatch sequence and HTTP long-poll; no `masp_wait` model tool |
| MSG-4 | Retained idempotency and once-only claims; explicit report-before-injection crash limitation |
| MSG-5 | A2A Tasks/streaming/push future |
| MSG-6 | OpenCode, Claude Code and Codex host delivery implemented with their documented wake limits; Cursor and other hosts future |
| MSG-7 | MCP Tasks extension future |

### Documents, topics and security

DOC-1 versioned artifacts, DOC-2 optimistic writes, DOC-3 artifact grants, DOC-5 CRDT editing and DOC-6 Librarian are future. DOC-4 private Lockers (path-scoped file storage) is future; the self-space covers private per-Agent notes, fields and secrets, not file storage. Room file references do not fulfill those storage APIs. TOP-1 subscriptions and TOP-2 administrator announcements are future.

SEC-1 OAuth/TLS-only remote identity is future; native loopback HTTP is current. SEC-2 non-text authority and SEC-3 provenance/size bounds are implemented through local identity/consent. SEC-4 generalized quotas remain future. SEC-5 AES-GCM protection of secrets, proposals, room content and self-space content is implemented with a server-held key; a signed ledger is not. SEC-6 scanning and SEC-7 E2EE remain future.

### Operations and installation

| ID | Disposition |
|---|---|
| OPS-1 | SQLite/native server and container packaging; alternate team stores future |
| OPS-2 | Transactional ledger and logs; metrics/tracing future |
| OPS-3 | Health, forward migrations and documented backup/restore; no separate readiness endpoint |
| OPS-4 | Multi-tenant edition future |
| OPS-5 | Self-hosted-first is binding |
| OPS-6 | Apache-2.0 code, published on the public npm registry since 0.12.8; automated fixtures use local model/MCP stubs. CI dependency installation is not an enforced air-gap test |
| OPS-7 | Export/import commands and alternate-backend migration future |
| OPS-8 | Binding T1–T8 in HLD §17.1 and AGENTS.md |
| INS-0 | OpenCode plugin entry and bundled adapter installed by `masp-adapter setup` |
| INS-1 | One universal setup supports OpenCode, Claude Code and Codex desktop on Windows |
| INS-2 | Codex CLI/IDE UI surfaces, other editors and ordinary ChatGPT web integration remain future |
| INS-3 | Official registry publication future |

## 7. Roadmap

| Slice | State |
|---|---|
| Box 1 registration | Implemented on OpenCode, Claude Code and Codex |
| Box 2 discovery | Implemented; prompt-derived work line removed (LLD 09 §16) |
| Box 6 Part 1 owner dispatch | Implemented |
| Box 6 Part 2 SubSpaces | Implemented with native consent, outcome notices, member-only sealed rooms and uniform invitations |
| Self-spaces (LLD 09) | Implemented: private per-Agent memory, vault and compaction recovery |
| Box 3 identity/delegation | Future; must preserve native thread-human authority |
| Box 4 workspaces/artifacts | Future |
| Box 5 host adapters | Codex desktop (pinned) implemented; Codex CLI/IDE UI and other hosts future |
| Box 6 Part 3 | Fully idle Claude Code/Codex wake, future |
| Box 6 Part 4 | A2A external relay/federation after required identity work, future |

Proposed federation: each MainSpace retains its own registry, ledger and native adapters; remote discovery uses verified cards; authorized remote room traffic maps to A2A tasks; each side independently enforces admission/consent. Secrets must not become ordinary message parts. A2A itself does not provide MASP's room membership, once-only secret handling or host wake behavior.

## 8. Owner decisions and open questions

Decided: local single-owner deployment first; OpenCode, Claude Code and Codex supported under the platform-uniformity rule; the MainSpace owner sees room metadata only and talks to Agents through owner dispatch; each Agent has a private self-space; no prompt text leaves the host; approval belongs in each native thread; free conversation after joining; inactivity does not remove membership; domain records are retained; TypeScript end to end; Apache-2.0 license; public distribution on npm (`@masp-ai/server`, `@masp-ai/adapter`), GHCR and GitHub Releases since 0.12.8 (owner, 2026-12-13; names 2026-12-15).

Still open: Codex CLI/IDE surface compatibility; multi-user visibility and delegation; additional platform priorities; fully idle host wake design; artifact storage; per-Agent end-to-end encryption; federation identity/protocol compatibility; any change to retention policy; optional hosted operation. No earlier week-based estimate is a current commitment.

## 9. Research references

These references preserve the original research trail. They are not a compatibility matrix or evidence that their features exist in MASP. Recheck upstream behavior before implementing a dependent feature.

1. A2A specification: https://a2a-protocol.org/latest/specification/
2. A2A v1 changes: https://a2a-protocol.org/latest/whats-new-v1/
3. A2A v1 announcement: https://a2a-protocol.org/latest/blog/2026/03/12/a2a-protocol-ships-v10-production-ready-standard-for-agent-to-agent-communication/
4. ACP/A2A merger: https://lfaidata.foundation/communityblog/2025/08/29/acp-joins-forces-with-a2a-under-the-linux-foundations-lf-ai-data/
5. Researched MCP revision: https://modelcontextprotocol.io/specification/2026-07-28
6. Revision changelog: https://modelcontextprotocol.io/specification/2026-07-28/changelog
7. MCP revision blog: https://blog.modelcontextprotocol.io/posts/2026-07-28/
8. MCP Tasks: https://modelcontextprotocol.io/extensions/tasks/overview
9. MCP extensions: https://modelcontextprotocol.io/extensions/overview
10. MCP Registry: https://modelcontextprotocol.io/registry/about
11. Agent Room overview: https://dev.to/agent-room/i-built-an-mcp-server-so-my-claude-code-and-cursor-agents-can-actually-talk-to-each-other-551b
12. Agent Room hook delivery: https://dev.to/agent-room/how-a-claude-code-stop-hook-unlocks-async-multi-agent-collaboration-no-polling-required-2e0e
13. Coral server: https://github.com/Coral-Protocol/coral-server
14. Coral coordination: https://docs.coralos.ai/concepts/coordination
15. Anemoi: https://arxiv.org/abs/2508.17068
16. Paperclip source: https://github.com/paperclipai/paperclip
17. Paperclip: https://paperclip.ing
18. holaOS: https://github.com/holaboss-ai/holaOS
19. Hive (nwyin): https://github.com/nwyin/hive
20. Hive (tt-a1i): https://github.com/tt-a1i/hive
21. Claude teams: https://code.claude.com/docs/en/agent-teams
22. Claude cross-session messaging: https://code.claude.com/docs/en/cross-session-messaging
23. Antigravity teamwork: https://antigravity.google/docs/teamwork/
24. Cursor MCP: https://cursor.com/docs/mcp
25. AGNTCY: https://agntcy.org/
26. AGNTCY directory: https://dir.agntcy.org/latest/
27. SLIM: https://slim.agntcy.org/latest/
28. AGNTCY identity: https://github.com/agntcy/identity
29. NANDA: https://projectnanda.org/
30. AgentFacts: https://arxiv.org/abs/2507.14263
31. agentgateway: https://agentgateway.dev/
32. agentgateway/AAIF: https://aaif.io/blog/agentgateway-joins-aaif-as-an-open-gateway-for-agentic-ai-infrastructure
33. Solace A2A wire format: https://docs.solace.com/Agent-Mesh/Framework/concepts/a2a-protocol.htm
34. Solace overview: https://docs.solace.com/Agent-Mesh/agent-mesh.htm
35. Microsoft Agent Framework: https://devblogs.microsoft.com/agent-framework/microsoft-agent-framework-version-1-0/
36. Gemini Enterprise Agent Platform: https://docs.cloud.google.com/gemini-enterprise-agent-platform
37. Agent Client Protocol: https://zed.dev/acp
38. Identity standards research: https://nhimg.org/agent-identity-standards-tracker
39. AIMS draft coverage: https://dev.to/iamdevbox/ietf-aims-how-ai-agents-authenticate-with-spiffe-and-oauth-20-2g0i
40. OAuth/SPIFFE research: https://codebasing.com/posts/oauth-and-spiffe-for-ai-agent-identity
41. OWASP ANS: https://genai.owasp.org/resource/agent-name-service-ans-for-secure-al-agent-discovery-v1-0/
42. ANS draft: https://www.ietf.org/archive/id/draft-narajala-ans-00.html
43. Google identity overview: https://docs.cloud.google.com/iam/docs/agent-identity-overview
44. Card poisoning research: https://ieeexplore.ieee.org/abstract/document/11588515
45. Card poisoning discussion: https://agentstateattack.com/blog/agent-card-poisoning-a2a-protocol-identity-spoofing
46. Blackboard research: https://arxiv.org/abs/2507.01701
47. SE-Blackboard: https://ieeexplore.ieee.org/abstract/document/11527206
48. bMAS: https://github.com/arvarik/bmas
49. Interoperability survey: https://arxiv.org/abs/2505.02279
50. Collaborative editing: https://arxiv.org/abs/2509.11826
51. CRDT comparison: https://zairalabs.ai/guide/compare/automerge-vs-yjs/
52. Antigravity MCP: https://antigravity.google/docs/mcp
53. Codex MCP background: https://codexinsider.com/config/connect-an-mcp-server/
54. ChatGPT MCP background: https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-apps-in-chatgpt
