# Documentation map

Reviewed against the checkout on **2026-10-31**. [TESTING.md](../TESTING.md) is the authoritative verification record; [DEPLOY.md](../DEPLOY.md) is the operating/rollout guide.

## Read the right version

- **Installed runtime:** local main-based build at `4e8991d` (version field 0.10.0), schema v6, service on 8787. LLD 09 self-spaces, member-only sealed rooms and prompt privacy were installed on 2026-11-03 with a verified backup and `protect-rooms`; the 2026-11-02 OpenCode invitation fix is included (I43/M9 passed). Its bytes are distinct from the immutable published 0.10.0 artifacts. See TESTING.md and the installed `main-build-provenance.json` for source/deployment evidence.
- **Current implementation:** paired universal installer, durable runtimes, three host adapters, metadata-bound Codex relay, native consent and 22 tools. Automation, M7 Windows desktop acceptance, all CI/publication jobs and live preservation checks passed. Normal-profile Codex registration and hook trust were verified. Parentless historical guardian records remain explicitly deferred.
- **Roadmap:** multi-user capability keys/OAuth, artifacts/Lockers, more host adapters, idle-Claude wake-up, A2A federation and alternative storage backends. These are not available configuration options.

The two publishable manifests and lockfile declare **0.10.0**, published at verified commit `993c8ba`. The current local main build includes later changes without a new release. TESTING.md records the exact release/deployment evidence; a version field alone does not establish publication or deployment.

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
| [08 — Universal adapter and installation](08-lld-unified-installation.md) | **0.10.0:** two distributions, one setup command, durable runtimes, Claude recovery and pinned Codex desktop support; published and locally deployed |
| [09 — Self-spaces](09-lld-self-space.md) | **Implemented and locally deployed 2026-11-03 (schema v6, not a published release):** one private SubSpace per Agent, invisible even to the owner, for notes, fields and a re-revealable vault with recovery after compaction; member-only confidentiality for every SubSpace, superseding the LLD 07 owner-observer rules (§15); prompt text no longer shared in rosters (§16) |

Release 0.10.0 adds **Codex thread support** beside OpenCode and Claude Code. [HLD §7.4](03-high-level-design.md#74-proposed-codex-uniqueness-contract) defines concrete-thread/store uniqueness; [LLD 08 §14.12](08-lld-unified-installation.md#1412-development-implementation-and-pinned-runtime-findings) records the installed `0.165.0-alpha.1.2` pin, native metadata findings and implementation limits. Verification passed 107 unit cases, 85 integration cases across completed runs and M7 real Windows desktop human acceptance. CLI/IDE UI and future releases remain separate gates.

[LLD 08 §15](08-lld-unified-installation.md#15-linux-and-macos-parity-plan--proposed) records the approved Linux/macOS parity work. GitHub run [41261204287](https://github.com/kfhfardin/masp/actions/runs/41261204287) passed **108 unit and 85 integration cases per lane** on macOS ARM64/Intel and Linux x64/ARM64, including real service-manager setup, reconciliation and upgrades, with zero skipped tests. These are development-branch results at `ae18847`, not a new release. The owner selected automated checks for now; I42/M8 remain deferred.

The numbered documents retain identifiers and dated delivery evidence so earlier decisions can be traced. Historical release counts are labeled with their release/date; they are not the current test totals. Roadmap protocol examples do not describe the SDK transport currently running in MainSpace.

## Authority and maintenance

Current wire definitions live in `packages/shared/src/`; routes/services implement them; SQLite migrations live in `packages/mainspace/src/db/sqlite.ts` in addition to the initial `schema.sql`. Host behavior is verified by the adapter harnesses and manual checks, not inferred from a generic protocol document.

When behavior changes, update the relevant LLD, package/directory `AGENTS.md`, operating instructions and test registry in the same change. Keep user-facing confirmations in the agent's host, leave internal IDs to the agent, and distinguish build/test success from deployment or release publication.
