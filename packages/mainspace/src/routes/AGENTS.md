# routes

## Purpose
HTTP surface. Each file is one group of thin Hono handlers: parse and validate input with the `@masp/shared` schemas, call one `RegistryService` method, map the result to a status and JSON body (codes in LLD §5). `ui.ts` serves the one static HTML page.

## Core functions (the only unit-test targets)
None. Handlers delegate; the logic they call is tested in `services/`. Routes are covered by approved integration tests only (`TESTING.md` coverage matrix: I1 covers `POST /v1/agents` 201, `GET /v1/agents` default, `GET /`; I4–I6 are deferred for the remaining paths).

## Boundaries
- Import only `hono`, `@masp/shared`, and `../services`. Never `../db`.
- No business rules here. If a handler needs an `if` about domain state, that logic belongs in a service.
- Every response carries `X-MASP-Version` (set in `server.ts`).
- Never put a key, a key hash, or a request body in a log line.
- The HTML page escapes every field it renders.

## Testing
Integration only. Do not add unit tests for routes; propose an integration test in `TESTING.md` for any new path and wait for approval before creating it.

## Do not
- Add a route from a later box (MCP, keys, workspaces, messages).
- Add auth middleware here; Box 1 has none and the bind guard lives in `cli.ts`.
