# @masp/shared

## Purpose
The wire contract between MainSpace and every adapter, plus id helpers. Zod schemas are the single definition of every request and response; both sides validate against the same object.

- `register.ts`: `Platform` (`opencode`, `claude-code`, `codex`), handle prefixes, registration/activity bodies. Adapters never send prompt text; the `working_on` excerpt is gone from the contract (LLD 09 §16).
- `agent.ts`, `dispatch.ts`: public Agent/event/roster views and dispatches, including the `delivered_via` labels for every host.
- `approval.ts`: pending/result views and the readable native prompt. Pending is not execution. Consent is per Agent and membership generation; ordinary messages and fields need no repeated approval afterward, secret permissions stay separate. Outcome notices are `system` dispatches with `apr_` references and the `tool.approval` delivery marker.
- `subspace.ts`: SubSpace views (`kind: "room" | "self"`), typed fields, secret metadata (including self-space vault state), invitations and join requests. No public view contains a secret value; the owner's room view is metadata only.
- `connector-tools.ts` (LLD 15 §6.1): the three common-tool tools (`CONNECTOR_TOOLS`, their JSON schemas, `TOOLS_CONTRACT`) and `shareToolAnswer`, the share answer every host gives the model. `masp_secret_put` and `masp_secret_take` take `subspace_id: "all"` for global secrets (LLD 15 §9).
- `tools.ts`, `subspace-tools.ts`: 21 of the 25 model tools (5 core in `tools.ts`, 16 SubSpace in `subspace-tools.ts`) and their JSON Schema catalog definitions, shared by every host; the three common-tool tools are in `connector-tools.ts`, and the 25th, `masp_approval_status`, is declared by each tool surface (MainSpace MCP, the relay, the OpenCode plugin). `CONFIRMED_TOOL_NAMES` names the tools whose command always ends in the user's native form; a host may let only those through its own permission layer (the Claude Code hook does), and a unit test in the Claude Code adapter keeps the list in step with the catalog and with `ApprovalService`.
- `usage.ts` (LLD 11 to 13): usage reports and their cursor, token totals and measures, the optimization rules and conditions, the cache model (`AgentCache`), the idle plan (`AgentIdle`, `IdleAction`), held messages, warnings and the owner's usage views.
- `ids.ts`: UUIDv7 id helpers and `prn_local`.
- `hosts.ts`: `HOST_SUPPORT` and `hostSupport`, the one version policy for every host: a floor, the verified builds, and for Codex alone a ceiling (`maximumMajor`, the newest tested major; past it `beyond`, refused). `codexAccepted` is what the Codex binding and discovery check.

- `connector.ts` (LLD 15, common tools): `ConnectorDefinition`, the one contract every host's MCP entry is turned into; `normalizeEntry`, which turns a Claude Code, Codex or OpenCode entry into it and takes every credential out as a slot to be sealed; `connectorParts`, the fixed parts that decide what a connector is (identity, source, target, version, account) after wrappers such as `cmd /c` are removed; `connectorName` and `compareVersions`. All pure: no file, no network, no model.

## Core functions (the only unit-test targets)
- `hostSupport` (`hosts.ts`): `test/hostSupport.test.ts`.
- `connectorParts` (`connector.ts`, with `compareVersions`): `test/connectorParts.test.ts`.
- `normalizeEntry` (`connector.ts`, with `connectorName`): `test/normalizeEntry.test.ts`.
- `parsePortResult` (`port.ts`, with `stepKindOf`): `test/parsePortResult.test.ts`.
- `parsePortAnswer` (`port.ts`, LLD 16 §19): `test/parsePortAnswer.test.ts`. A one-step Port's answer as its host printed it.
- `planPortAnswer` (`port.ts`, with `oneStepFits` and `settlePortAnswer`): `test/planPortAnswer.test.ts`. What the worker does in MASP for a one-step answer and what it reports; the bounds on where a reply may go.
- `renderHandIn` (`port.ts`, with `midTurnRule`): `test/renderHandIn.test.ts`. What MASP hands into a running turn and the line that tells a session its mark (LLD 16 §19).

The rest is schemas and short helpers, exercised by every server and adapter test that parses a request or response.

## Boundaries
- Runtime dependency: `zod` only. Nothing from Node beyond `node:crypto` in `ids.ts` and `connector.ts` (SHA-256 of the parts).
- No I/O, no logging, no environment reads.
- Never import MainSpace internals, adapter-core or any host adapter. Host-specific interpretation (for example Codex store normalization) stays in the adapter, with one exception decided in LLD 15 §6.10: the format of each host's MCP entry is read by `normalizeEntry` here, because MainSpace reads those entries itself and may share only this package with the adapters.
- A change here is a contract change: update the LLD and `TESTING.md` in the same commit, on every platform (platform-uniformity rule).

## Testing
`npm test` runs the three files above. If another helper grows past a few lines, name it core in this file first.

## Do not
- Add server- or adapter-specific logic. If only one side needs it, it does not belong here.
