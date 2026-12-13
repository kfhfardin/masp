# Security policy

## Reporting a problem

Report security problems privately by email to **kfhfardin@gmail.com**, with a subject starting `[MASP security]`. Only the repository owner reads it. Do not open an issue, a pull request or a discussion for a security problem, and do not describe it in a commit message before the fix is published. (GitHub's private vulnerability reporting is only available on public repositories, so it is not used while this repository is private.)

Include the affected version (`/healthz`), the host or hosts involved, and the steps to reproduce. Never include real keys, tokens, `auth.json` contents, secret values or room content; describe them instead.

## How findings are handled

Each finding gets a severity and its own `security/` branch. The fix includes a test that fails without it. Fixes land through the normal pull request and are published in a release whose notes name the fix once it is out. Release evidence is recorded in `TESTING.md`.

## Scope and trust model

MASP is self-hosted and loopback by default. The local filesystem, the operating-system user and the host applications (OpenCode, Claude Code, Codex) are trusted; MASP is not a multi-user sandbox. Native consent, room confidentiality, credential handling (including the encryption keys in the system key store, global secrets and shared connectors' credentials) and code loading are in scope. A shared connector (LLD 15) runs a command from a host's own MCP configuration, which is trusted like the host. See `AGENTS.md` and `docs/03-high-level-design.md` for the design rules.
