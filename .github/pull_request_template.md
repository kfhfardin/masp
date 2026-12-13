<!-- Title: [Area][Host] summary. Area: Server, Installer, Relay, Consent, Rooms, Discovery, Dispatch, Notify, Security, Tests, Docs, CI, Release, Deploy, Hosts, Design, Chore. Host: OpenCode, ClaudeCode, Codex, or general-adapter for all three. Example: [Installer][general-adapter] Back up only state during upgrade -->

## Overview

<!-- One or two lines. Closes #N. -->

## Claims

<!-- What this change does, as concrete bullets. -->

## Validation

<!-- Exact commands and results: npm run check (N cases), each integration test run and on which harnesses, the CI run. For a bug or security fix, show the new test failing without the fix. -->

## Details

<!-- Root cause, design choices, trade-offs, host limits. -->

---

<details>
<summary>Checklist</summary>

- [ ] Every host: the change ships on OpenCode, Claude Code and Codex with the same contract and wording, or the host limit is recorded in `TESTING.md` and the LLD.
- [ ] `TESTING.md` is updated in this change (T7).
- [ ] Any new integration test already has an `approved` row in `TESTING.md` (T6); no test file lives under `src/` (T1).
- [ ] Any new core function is listed in its directory's `AGENTS.md` and in `TESTING.md` (T8).
- [ ] No SQL `DELETE`; every state change writes its ledger event in the same transaction.
- [ ] No key, token, secret value or room content in logs, events, errors or test output.
- [ ] LLD, README and `DEPLOY.md` are updated where behaviour changed.
- [ ] Release PRs only: native Linux parity passed on the release commit (the macOS lanes run on the tag).
</details>
