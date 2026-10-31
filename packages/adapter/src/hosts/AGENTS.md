# Host-specific installation

OpenCode discovery/configuration belongs in opencode.ts, Claude hooks/MCP in claude.ts. Core: `patchHostConfig` combines host-specific pure JSONC edits and is tested in `test/patchHostConfig.test.ts`. No host restart, native approval or host application upgrade is implicit. Config-only discovery is not verified compatibility. I36 includes former I37 and passed on both host paths; M6 real-human acceptance passed. Semantic no-op edits must preserve the original config text.
