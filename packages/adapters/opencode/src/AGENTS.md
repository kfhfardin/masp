# OpenCode host implementation

## Purpose
The OpenCode SDK boundary: registration/backfill, context, in-process tools, native consent and synthetic delivery. The parent `AGENTS.md` holds the file layout and host shapes.

## Core functions
`SessionFilter.acceptsLive`, `RegistrationBuilder.build`, `Backfill.run`, `buildSystemPart`, `confirmParticipation` and `decideDelivery` (including single and batch delivery). Their unit tests live in `../test/` and are registered in `TESTING.md`.

## Boundaries
Host shapes belong in `types.ts`. Reuse adapter-core for authenticated HTTP, registration/activity, framing and dispatch claims. No MainSpace imports, no model-selected caller identity and no automatic consent. Invitation receipt starts a native ask for the mapped recipient without waiting for a model tool call; waiting for the human never blocks dispatch polling. Only the recipient location may claim its delivery, and plugin unload prevents late automatic decisions. A human refusal is never retried automatically.

## Testing
Unit tests in `../test/`; real-host tests (shared `test-integration/adapters/` and `test-integration/opencode/`) require owner approval in `TESTING.md`.
