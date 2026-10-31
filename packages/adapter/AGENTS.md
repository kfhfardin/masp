# Universal adapter

Owns LLD 08 installation, all-host reconciliation and the Claude stdio relay. Published as `@kfhfardin/masp-adapter`; host implementations remain private build inputs under `packages/adapters`.

Never import MainSpace or platform-adapter source. Server operations use its CLI/HTTP API; copy only built host artifacts. Preserve native consent, exact session binding, domain state and unrelated configuration. Never replay a tool call after an uncertain transport outcome.

Core functions: `planHost` (install policy), `patchHostConfig` (host-owned config edits), `classifyFailure` (relay recovery). Their unit files are listed in TESTING.md. I36 (including former I37), I38, I39, M6 and legacy fixture migration are approved and passed in the documented Windows scope. New installs default to the verified relay. No test files under src.
