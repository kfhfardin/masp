# routes

## Purpose
HTTP surface. Each file is one group of thin Hono handlers: parse and validate input with the `@masp/shared` schemas, call one service method, map the result to a status and JSON body (codes in LLD 04 §5, LLD 05 §5). `ui.ts` serves the dashboard: one static HTML page with four views (overview with the *Active now* table, agents, owner, ledger) that reads only `/healthz`, `/v1/principal`, `/v1/agents`, `/v1/roster` and `/v1/events`. `principal.ts` serves the owner. Box 2: `roster.ts` serves the active table with an ETag; `agents.ts` gains `POST /:id/describe` and `?active_only`; Box 6 Part 1: `dispatches.ts` serves `GET /v1/dispatches` (with `wait=` parked on `DispatchService.waitForPending`, aborted with the request), `…/delivered` and `…/ack`; `agents.ts` gains `POST /:id/dispatches` (the Principal sends) and `GET /:id/dispatches`; `mcp.ts` adds `masp_inbox` and `masp_ack`. `mcp.ts` serves the discovery and dispatch tools over MCP (Streamable HTTP, stateless, one `McpServer` per request) from the definitions in `@masp/shared`, so the OpenCode in-process tools are the same tools.

## Core functions (the only unit-test targets)
None. Handlers delegate; the logic they call is tested in `services/`. Routes are covered by approved integration tests only; see the `TESTING.md` coverage matrix for which test owns each path. A new route here means a new coverage-matrix row and a proposed integration test, before the route ships.

## Boundaries
- Import only `hono`, `@masp/shared`, `@modelcontextprotocol/sdk` (in `mcp.ts` only) and `../services`. Never `../db`.
- No business rules here. If a handler needs an `if` about domain state, that logic belongs in a service.
- Every response carries `X-MASP-Version` (set in `server.ts`).
- Never put a key, a key hash, or a request body in a log line.
- The HTML page escapes every field it renders.

## Testing
Integration only. Do not add unit tests for routes; propose an integration test in `TESTING.md` for any new path and wait for approval before creating it.

## Do not
- Add a route from a later box (MCP, keys, workspaces, messages).
- Add auth middleware here; Box 1 has none and the bind guard lives in `cli.ts`.
