# Contributing to MASP

`AGENTS.md` holds the binding rules; this page is the short version for working through GitHub.

## Who can push

Only the owner pushes to this repository. Everyone else forks it, works on a branch in the fork, and opens a pull request against `main`. The owner merges.

## Issues

Use one of the issue forms; blank issues are off. Security problems go by private email to kfhfardin@gmail.com ([SECURITY.md](SECURITY.md)), never an issue. Never paste keys, tokens, `auth.json` contents, secret values or room content anywhere.

A new feature or behaviour change starts as a **design proposal**. A new integration test starts as a **test proposal**: the owner approves it (`status/approved`) before its `TESTING.md` row and file are created.

## Titles

Issue and pull request titles start with tags: `[Area][Host] summary`.

- Area: `Server`, `Installer`, `Relay`, `Consent`, `Rooms`, `Discovery`, `Dispatch`, `Notify`, `Security`, `Tests`, `Docs`, `CI`, `Release`, `Deploy`, `Hosts`, `Design`, `Chore`.
- Host: `OpenCode`, `ClaudeCode` or `Codex` for host-specific work; `general-adapter` for work on all three hosts. Server-only work needs no host tag.

Examples: `[Installer][general-adapter] Back up only state during upgrade`, `[Security][Codex] Cap the engine major`, `[Server] Bound the events page size`.

Release notes are built from merged pull request titles and labels.

## Branches

In your fork: `feat/`, `fix/`, `security/`, `docs/`, `chore/` and `release/` prefixes. Merged branches are deleted.

## Pull requests

Fill in the template: Overview, Claims, Validation, Details and the checklist. Validation means exact commands and results; for a bug or security fix, show the new test failing without the fix.

Before you open it:

```sh
npm run build
npm run check
npx vitest run --project integration <the integration tests your change touches>
```

Never start a second server against the live data directory (`~/.masp`, port 8787); tests use isolated servers.

CI must pass. The pull request workflow checks the title tags and that `TESTING.md` changes with any source or test change (T7). Native Linux parity runs on pull requests that touch packages, tests or the lockfile, and must pass on release pull requests; the macOS lanes run only in the release workflow, on the `v*` tag, before anything is published.

## Releases

A release is a `[Release] x.y.z` pull request that bumps both publishable packages and the lockfile together and records acceptance in `TESTING.md`. Tagging, publication and deployment each need the owner's separate approval and are recorded in `TESTING.md`.
