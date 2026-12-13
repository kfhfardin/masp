# packages/shared/src

## Purpose
The wire contract every MainSpace route and adapter validates against: the Zod schemas and JSON Schemas of the 25 model tools (`tools.ts`, `subspace-tools.ts`, `connector-tools.ts`), the request and response shapes (`register.ts`, `agent.ts`, `dispatch.ts`, `approval.ts`, `subspace.ts`, `usage.ts`), the host version policy (`hosts.ts`), the connector entry contract (`connector.ts`) and id helpers (`ids.ts`). The package's `AGENTS.md` describes each file.

## Core functions
- `hostSupport` (`hosts.ts`) → `test/hostSupport.test.ts`
- `connectorParts` (`connector.ts`, with `compareVersions`) → `test/connectorParts.test.ts`
- `normalizeEntry` (`connector.ts`, with `connectorName`) → `test/normalizeEntry.test.ts`

## Boundaries
- Runtime dependency `zod` only; no I/O, no logging, no environment reads.
- A change here is a contract change for every platform at once: the LLD and `TESTING.md` change in the same commit.

## Testing
`npm test` runs the three files above.
