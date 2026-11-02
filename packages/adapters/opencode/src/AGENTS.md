# OpenCode host implementation

Owns the OpenCode SDK boundary, registration/backfill, context, in-process tools, native consent and synthetic delivery. See the parent `AGENTS.md` for the core-function registry and host-version evidence.

Core targets: `SessionFilter.acceptsLive`, `RegistrationBuilder.build`, `Backfill.run`, `buildSystemPart`, `confirmParticipation`, and `decideDelivery` (including single/batch delivery). Their unit tests live in `../test/` and are registered in `TESTING.md`; real-host tests require owner approval.

Host shapes belong in `types.ts`. Reuse adapter-core for authenticated HTTP, registration/activity and dispatch claims. No MainSpace implementation imports, model-selected caller identity or automatic consent. Invitation receipt starts a native ask for the mapped recipient; it does not wait for a model tool call. Waiting for the human must not block dispatch polling. Only the recipient location may claim its delivery, and plugin unload must prevent late automatic decisions. The human's refusal is never retried automatically.
