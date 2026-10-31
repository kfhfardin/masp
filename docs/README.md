# Documentation map

Reviewed against the checkout on **2026-10-31**. [TESTING.md](../TESTING.md) is the authoritative verification record; [DEPLOY.md](../DEPLOY.md) is the operating/rollout guide.

## Read the right version

- **Installed release:** published 0.8.0, schema v5, local service on 8787; upgraded from 0.7.0 with a verified backup.
- **Current implementation:** local caller authentication, thread-native participation consent, 22 tools and private approval-outcome notifications. CI, publication and installation/data-preservation checks passed. Live OpenCode 2.2.5 native participation and ordinary message/field/read checks passed; live cross-host conversation and deferred-notification checks remain pending.
- **Roadmap:** multi-user capability keys/OAuth, artifacts/Lockers, more host adapters, idle-Claude wake-up, A2A federation and alternative storage backends. These are not available configuration options.

The two publishable checkout manifests and lockfile declare the **0.9.0 candidate**; the installed/published baseline is still 0.8.0. The migrated local suite passed 67 integration cases and M6 human acceptance passed. TESTING.md records actual release/deployment evidence; a version field alone does not establish either.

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
| [08 — Universal adapter and installation](08-lld-unified-installation.md) | **0.9.0 candidate:** two distributions, one setup command, durable runtimes and default Claude recovery; local automated/M6 acceptance passed |

The numbered documents retain identifiers and dated delivery evidence so earlier decisions can be traced. Historical release counts are labeled with their release/date; they are not the current test totals. Roadmap protocol examples do not describe the SDK transport currently running in MainSpace.

## Authority and maintenance

Current wire definitions live in `packages/shared/src/`; routes/services implement them; SQLite migrations live in `packages/mainspace/src/db/sqlite.ts` in addition to the initial `schema.sql`. Host behavior is verified by the adapter harnesses and manual checks, not inferred from a generic protocol document.

When behavior changes, update the relevant LLD, package/directory `AGENTS.md`, operating instructions and test registry in the same change. Keep user-facing confirmations in the agent's host, leave internal IDs to the agent, and distinguish build/test success from deployment or release publication.
