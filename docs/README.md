# Documentation map

Reviewed against the checkout on **2026-10-31**. [TESTING.md](../TESTING.md) is the authoritative verification record; [DEPLOY.md](../DEPLOY.md) is the operating/rollout guide.

## Read the right version

- **Installed release:** published 0.9.0, schema v5, local service on 8787; upgraded from 0.8.0 with a verified backup.
- **Current implementation:** paired universal installer, durable runtimes, host reconciliation, Claude recovery relay, native consent and 22 tools. The migrated suite, M6 and five CI jobs passed; live data/key/config preservation, OpenCode activation and the installed Claude relay were verified. Existing Claude sessions may need one reconnect to adopt the new transport.
- **Roadmap:** multi-user capability keys/OAuth, artifacts/Lockers, more host adapters, idle-Claude wake-up, A2A federation and alternative storage backends. These are not available configuration options.

The two publishable manifests and lockfile declare the authorized **0.10.0 release candidate**. The installed/published 0.9.0 baseline remains recorded above until the new release and upgrade are verified. TESTING.md records exact release/deployment evidence; a version field alone does not establish publication or deployment.

## Documents

| Document | Use it for |
|---|---|
| [01 — Viability and upgrade](01-viability-and-upgrade.md) | Dated research, stable finding/requirement identifiers and labeled future directions |
| [02 — Visual architecture](02-design-architecture.md) | Current implementation diagrams and explicitly labeled roadmap diagrams |
| [03 — High-level design](03-high-level-design.md) | Current architecture, design boundaries, roadmap specifications and binding testing rules |
| [04 — Registration](04-lld-box1-registration.md) | Adapter-driven identity, backfill, activity and registry contracts |
| [05 — Discovery](05-lld-box2-discovery.md) | Per-session roster/context, directory and discovery tools |
| [06 — Dispatch](06-lld-box6-part1-dispatch.md) | Delivery channels, once-only claim, acknowledgements and host wake limits |
| [07 — SubSpaces](07-lld-box6-part2-subspaces.md) | Collaboration, membership, secrets, local file references and native consent (§17) |
| [08 — Universal adapter and installation](08-lld-unified-installation.md) | **0.9.0:** two distributions, one setup command, durable runtimes and default Claude recovery; published and locally deployed |

The development checkout adds **Codex thread support** beside OpenCode and Claude Code. [HLD §7.4](03-high-level-design.md#74-proposed-codex-uniqueness-contract) defines concrete-thread/store uniqueness; [LLD 08 §14.12](08-lld-unified-installation.md#1412-development-implementation-and-pinned-runtime-findings) records the installed `0.165.0-alpha.1.2` pin, actual native metadata findings and implementation limits. Verification passed 107 unit cases, 85 integration cases across completed runs, and M7 real Windows desktop human acceptance. CLI/IDE UI and new release/CI/publication remain separate gates. This is not part of published/deployed 0.9.0.

The numbered documents retain identifiers and dated delivery evidence so earlier decisions can be traced. Historical release counts are labeled with their release/date; they are not the current test totals. Roadmap protocol examples do not describe the SDK transport currently running in MainSpace.

## Authority and maintenance

Current wire definitions live in `packages/shared/src/`; routes/services implement them; SQLite migrations live in `packages/mainspace/src/db/sqlite.ts` in addition to the initial `schema.sql`. Host behavior is verified by the adapter harnesses and manual checks, not inferred from a generic protocol document.

When behavior changes, update the relevant LLD, package/directory `AGENTS.md`, operating instructions and test registry in the same change. Keep user-facing confirmations in the agent's host, leave internal IDs to the agent, and distinguish build/test success from deployment or release publication.
