# Host-specific installation

OpenCode discovery/configuration belongs in opencode.ts, Claude hooks/MCP in claude.ts. Core: `patchHostConfig` combines host-specific pure JSONC edits and is tested in `test/patchHostConfig.test.ts`. No host restart, native approval or host application upgrade is implicit. Config-only discovery is not verified compatibility. I36 includes former I37 and passed on both host paths; M6 real-human acceptance passed. Semantic no-op edits must preserve the original config text.

`codex.ts` owns desktop/PATH detection, exact-version gating, canonical store enrollment, a lossless marked TOML MCP block and exact owned JSON hook handlers. `patchHostConfig` also tests this TOML/JSON path. Preserve foreign comments/options and disabled MCP choices. Never trust hooks, force old home variables into copied configs or silently re-enroll missing/cloned stores. I40 covers real Codex installation; M7 is human-only.
