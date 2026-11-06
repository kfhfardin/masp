# Security policy

## Reporting a problem

Report security problems privately through [a private vulnerability report](https://github.com/kfhfardin/masp/security/advisories/new). Only the repository owner sees it. Do not open an issue, a pull request or a discussion for a security problem, and do not describe it in a commit message before the fix is published.

Include the affected version (`/healthz`), the host or hosts involved, and the steps to reproduce. Never include real keys, tokens, `auth.json` contents, secret values or room content; describe them instead.

## How findings are handled

Each finding gets a severity and its own `security/` branch. The fix includes a test that fails without it. Fixes land through the normal pull request and are published in a release whose notes name the fix once it is out. Release evidence is recorded in `TESTING.md`.

## Scope and trust model

MASP is self-hosted and loopback by default. The local filesystem, the operating-system user and the host applications (OpenCode, Claude Code, Codex) are trusted; MASP is not a multi-user sandbox. Native consent, room confidentiality, credential handling and code loading are in scope. See `AGENTS.md` and `docs/03-high-level-design.md` for the design rules.
