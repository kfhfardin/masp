# packages/mainspace/src

## Purpose
The MainSpace server's source: the CLI entry (`cli.ts`) and its owner commands (`connector-cli.ts`, `secrets-cli.ts`, `send.ts`, `keys.ts`, `protect.ts`), the HTTP app (`server.ts`), configuration (`config.ts`) and key helpers (`crypto.ts`), with the business rules, routes, database and setup in their own folders. The package's `AGENTS.md` describes every file here.

## Core functions
None at this level: the CLI, server, config and key files are covered by approved integration tests. Core functions live in `services/` (see its `AGENTS.md`), `db/` (`SqliteRepository.migrate`, `linkWaitingChildren`) and `setup/` (`unsafeWindowsArg`, `isServeCommandLine`, `windowsPowerShell`).

## Boundaries
- Imports `@masp/shared` only from the workspace; never an adapter.
- Every state change goes through `services/` and commits its ledger event in the same transaction.
- No test code here (T1).

## Testing
`npm test` for the core functions listed in `services/`, `db/` and `setup/`; the commands and routes through `npm run test:integration` (approved tests only, `TESTING.md`).
