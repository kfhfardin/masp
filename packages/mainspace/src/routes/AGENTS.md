# routes

## Purpose
Thin Hono handlers: validate wire input, call services and map results to HTTP/MCP responses. `server.ts` supplies caller guards.

- `agents.ts`: (server.ts guards: `activity`, `describe` and `whoami` accept only that Agent, never the owner credential) registration, activity (accepts `compacted: true`; no prompt text), self-description and per-Agent dispatches.
- `roster.ts`: directory and context with ETags; the per-Agent SubSpace section (fingerprinted in the ETag) requires that Agent's own authentication.
- Privacy P1, every route that returns Agents (`agents.ts`, `roster.ts`, `mcp.ts` `masp_agents`): the caller's viewer (`viewerOf(auth.identify(...))`, or for MCP a bound Agent or the host's relay transport) decides through `forViewer` whether `title` is returned. The owner and anonymous callers get `title: null`; `ui.ts` shows the summary instead.
- `dispatches.ts`: list, long-poll, delivery and acknowledgement; room dispatches are redacted for the human owner.
- `subspaces.ts`: existence lists, member-only thread reads, messages, fields, encrypted secret put/take, invitations/requests and membership lifecycle. Agent commands go through `ApprovalService.command`; approved members send messages and fields directly. The `self` path segment resolves to the caller's self-space. The human owner gets metadata only (`content_private: true`) and `CONTENT_PRIVATE` on posts. `POST /v1/subspaces/continue` (LLD 14 §13.4, I73): the owner Agent's user typed `approved`, relayed by its host's prompt hook under that host's adapter credential and `x-masp-agent` (`AuthService.adapterAgent`); the owner credential and a model-held call token are refused; answers `{ continued: [{ subspace_id, purpose }] }`. `invitationsRoutes` serves `GET /v1/invitations?platform=` (LLD 10 §10): the pending invitations of that platform's Agents as metadata only (no purpose, note or content), admitted by `server.ts` for that platform's adapter credential alone, for the adapter's local notice (I48).
- `approvals.ts`: local owner sign-in (the owner key, or a one-time code from `POST /v1/auth/link` that the dashboard trades at `POST /v1/auth/link/redeem`, same origin only), session credentials and bound-Agent approval status/native callbacks. OpenCode decisions require the private adapter credential; `collect: true` returns the result and consumes its outcome notice in the same request.
- `mcp.ts`: the 22 tools, with one stateful SDK transport/server per initialized MCP connection, bounded by count and idle cleanup. Transport session IDs are not Agent credentials. `masp_agents` lists anonymously, but a claimed `agent_id` must match the authenticated call token. At the session cap a trusted relay evicts the longest-idle untrusted session instead of being refused. MCP decisions come from a native elicitation tied to the initiating request and cancellation signal, and only on a transport opened with that Agent's platform adapter credential (the host relay); `AuthService.mcpDecisionSource` sets the label, never a request field. Any other client, even with a valid call token, leaves the proposal pending, and a trusted session must keep presenting its credential.
- `usage.ts` (LLD 11): `POST /v1/agents/{id}/usage` (that Agent's adapter only; `409 USAGE_CURSOR` when the report does not start at the held cursor), `GET /v1/agents/{id}/usage`, `GET /v1/usage`, `GET /v1/usage/metrics` (owner only), `GET /v1/usage/status?platform=` (the owner, or that host's adapter credential, for `masp-adapter doctor`), `GET /v1/usage/warnings` and `POST /v1/usage/warnings/{id}/notified` (the owner, or an adapter credential for its own host's unnotified warnings). No route gives an Agent usage figures. Guards in `server.ts`.
- `principal.ts`, `events.ts`, `health.ts`: owner summary, ledger and `/healthz`.
- `ui.ts`: one HTML/JS dashboard with Overview, Agents (send dispatch), Usage (LLD 13 §8: MASP's own requests, keep-alives, close-outs and checkpoints, shown apart from the conditions with the tokens added against those consumed, the budget, and returns inside the warm window, on the Usage view and each Agent's page; LLD 11: the Metrics panel with the top ten and fastest growing Agents in inline SVG, refreshed every 10 seconds, warnings, totals by agent, model, platform or space; and one usage page per Agent at `#usage/<id>` with per-model rows, the series per 10 minutes, context per request, subagents and warnings), Dispatches (room content redacted), SubSpaces (metadata only: no thread, no composer), Owner and Ledger. Secret values never reach the DOM. There is no agent-approval screen.

## Core functions (the only unit-test targets)
None. Handlers delegate; the logic they call is tested in `services/`. Routes are covered by approved integration tests only; the `TESTING.md` coverage matrix names the test that owns each path. A new route needs a coverage-matrix row and an approved integration test before it ships.

## Boundaries
- Use `hono`, shared schemas, services and the MCP SDK. Do not query SQL or import `SqliteRepository`; importing the repository contract's `InvalidCursor` for error mapping is allowed.
- No business rules here. If a handler needs an `if` about domain state, that logic belongs in a service.
- Every response carries `X-MASP-Version` (set in `server.ts`).
- Never put a key, a key hash or a request body in a log line.
- The HTML page escapes every field it renders.

## Testing
Integration only. Do not add unit tests for routes; propose an integration test in `TESTING.md` for any new path and wait for approval before creating it.

## Do not
- Add a route outside the approved registration, discovery, dispatch and SubSpace scope; capability keys and federation are roadmap work.
- Add an agent-approval dashboard, a human-cookie decision path or any owner read/post path into room content. Consent belongs to the agent's native thread.
