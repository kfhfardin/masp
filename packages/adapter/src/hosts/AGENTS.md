# Host-specific installation

## Purpose
- `opencode.ts`: OpenCode discovery and `opencode.jsonc` configuration.
- `claude.ts`: Claude Code hooks and MCP entry (relay or HTTP transport).
- `codex.ts`: **markers are a convenience, never the proof of ownership**: the Codex app re-serializes `config.toml` when a setting changes, moving tables and dropping comments (observed 2026-11-19). The `[mcp_servers.masp]` entry is this installation's when its `args` run this installation's launcher; when the markers do not enclose it, it is taken out by its table headers (`withoutMaspEntry`) and written again, and the patch is refused if anything else would change. The compaction key is MASP's when it holds the value MASP last wrote (`codexCompactPrevious`, from the install state). `patchCodexSettings` writes Codex's post-turn compaction share (LLD 13 §7.2; `--codex-compact`, default 50) as one top-level key in a `# BEGIN MASP MANAGED SETTINGS` block at the head of `config.toml` (a key after a table header would belong to that table), never beside a value the user set, removed by `off` and uninstall. LLD 14 §4.3: under `permissions: standing` the entry carries `default_tools_approval_mode = "approve"` (spike S2: no Codex tool prompt for MASP's tools under any approval policy; MASP's own form still shown), never over a value the user set, removed by `ask` only when MASP wrote it (`codexApprovalPrevious`). The entry counts as enclosed only when no `[mcp_servers.masp…]` table lies outside the markers. Codex desktop/PATH detection, version gating by the shared host policy (`hostSupport`: from the floor on is accepted, older is `incompatible`, unreadable is `version_unknown`), canonical store enrollment, a lossless marked TOML MCP block and exactly owned JSON hook handlers. LLD 17 §10: `PreToolUse` is registered with the others (the check of rules and skills before a tool call, timeout 5 s); it is a new MASP command, so it waits for its user's approval in the one group (`masp-adapter approve-hooks`).
- `config.ts`: `patchHostConfig`, the pure JSONC/TOML/JSON edit combiner.

## Core functions
- `openCodeBinary` (`opencode.ts`) → `test/openCodeBinary.test.ts`: `OPENCODE_BIN` or PATH, else the desktop app's newest `opencode-cli` (Windows `%APPDATA%i.opencode.desktop\cli\<version>`, macOS inside the app); setup and the Port worker share it.
- `patchHostConfig` → `test/patchHostConfig.test.ts` (JSONC and the Codex TOML/JSON path). Semantic no-op edits preserve the original text.
- `newestCodexEngine` (`codex.ts`) → `test/planHost.test.ts`: the engine `codexBinary` returns, after `CODEX_BIN` and PATH, is the newest accepted version among `%LOCALAPPDATA%\OpenAI\Codex\bin\*` and, on Windows, the Codex Store app's `<package root>\app\resources\codex.exe` (package roots read with the system's `reg.exe` from the user's AppModel package repository; the WindowsApps folder cannot be listed). An update leaves the older engine in place, so file dates decide nothing (2026-11-24).

## Boundaries
- No host restart, native approval or host application upgrade is implicit. Config-only discovery is not verified compatibility.
- Preserve foreign comments and options and disabled MCP choices. Never trust Codex hooks on the user's behalf, force old home variables into copied configs, or silently re-enroll missing or cloned Codex stores.

## Testing
Unit test above; integration I36 (OpenCode and Claude Code) and I40 (real Codex installation); M6/M7 are human-only.
