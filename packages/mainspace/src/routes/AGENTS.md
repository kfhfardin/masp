# routes

## Purpose
Thin Hono handlers: validate wire input, call services and map results to HTTP/MCP responses. `server.ts` supplies caller guards. Agent SubSpace commands use `ApprovalService.command`; the authenticated Principal's observer post uses its own identity. Approved members can send messages/fields directly. OpenCode decisions require the private adapter credential; `collect: true` returns the result and consumes its outcome notice in the same request. MCP decisions come from a native elicitation tied to the initiating request and cancellation signal. MainSpace has owner sign-in but no agent-approval screen.

`agents.ts` serves registration/activity/self-description and per-agent dispatches; `roster.ts` serves directory/context with ETags; `dispatches.ts` serves list/long-poll/delivery/acknowledgement; `subspaces.ts` serves collaboration and file-location reveal; `approvals.ts` serves local sign-in, session credentials and bound-agent approval status/native callbacks. `mcp.ts` serves 22 tools with one stateful SDK transport/server per initialized MCP connection, bounded by count and idle cleanup. Transport session IDs are not Agent credentials. `ui.ts` serves one HTML/JS dashboard with Overview, Agents, Dispatches, SubSpaces, Owner and Ledger.

## Core functions (the only unit-test targets)
LLD 09 §15 (implemented locally 2026-11-02): the owner no longer reads room content. `GET /v1/subspaces/:id` returns metadata with `content_private: true` to the human, owner posts return `CONTENT_PRIVATE`, the shared-file reveal route is removed, the dashboard SubSpaces view is metadata only, dispatch lists are redacted for the human, and the per-Agent roster section requires that Agent's own authentication. The `self` path segment resolves to the caller's self-space through `ApprovalService.command`. `POST /v1/agents/:id/activity` accepts `compacted: true`; `working_on` is no longer part of any route. No new route was added; I32 is retired with the reveal route.
Part 2 adds `subspaces.ts`: existence lists, member-only thread reads, messages, fields, encrypted secret put/take, invitations/requests and membership lifecycle. `roster.ts` includes a per-agent subspace section and fingerprints that section in the ETag. `ui.ts` has a dark **SubSpaces** layout: sidebar, peer/owner bubbles, fixed composer, inline fields/secret-status notices and an information panel for membership and join-flow status. Secret values never reach the DOM. I28–I31/M4 are approved; I8 checks the document and M4 the real browser form. Drafts and scroll position survive refresh; mobile has a back-to-SubSpaces control.

None. Handlers delegate; the logic they call is tested in `services/`. Routes are covered by approved integration tests only; see the `TESTING.md` coverage matrix for which test owns each path. A new route here means a new coverage-matrix row and a proposed integration test, before the route ships.

## Boundaries

The Codex development extension adds a dashboard platform option and uses `AuthService.mcpDecisionSource` for native MCP decisions. No request field selects that decision source; I41 and shared I34 verify the new host path. Published 0.9.0 remains the two-host release.
- Use `hono`, shared schemas, services and the MCP SDK where needed. Do not query SQL or import `SqliteRepository` here. Existing `InvalidCursor` error imports from the repository contract are error mapping, not persistence access.
- No business rules here. If a handler needs an `if` about domain state, that logic belongs in a service.
- Every response carries `X-MASP-Version` (set in `server.ts`).
- Never put a key, a key hash, or a request body in a log line.
- The HTML page escapes every field it renders.

## Testing
Integration only. Do not add unit tests for routes; propose an integration test in `TESTING.md` for any new path and wait for approval before creating it.

## Do not
- Add a route outside the approved registration, discovery, dispatch and local subspace scope; keys and federation remain later work.
- Add an agent-approval dashboard or a human-cookie decision path. Consent belongs to the agent's native thread; local authentication is the approved prerequisite, not full Box 3 authorization.
