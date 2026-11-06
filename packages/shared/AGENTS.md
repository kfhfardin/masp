# @masp/shared

## Purpose
The wire contract between MainSpace and every adapter, plus id helpers. Zod schemas are the single definition of every request and response; both sides validate against the same object.

- `register.ts`: `Platform` (`opencode`, `claude-code`, `codex`), handle prefixes, registration/activity bodies. Adapters never send prompt text; the `working_on` excerpt is gone from the contract (LLD 09 §16).
- `agent.ts`, `dispatch.ts`: public Agent/event/roster views and dispatches, including the `delivered_via` labels for every host.
- `approval.ts`: pending/result views and the readable native prompt. Pending is not execution. Consent is per Agent and membership generation; ordinary messages and fields need no repeated approval afterward, secret permissions stay separate. Outcome notices are `system` dispatches with `apr_` references and the `tool.approval` delivery marker.
- `subspace.ts`: SubSpace views (`kind: "room" | "self"`), typed fields, secret metadata (including self-space vault state), invitations and join requests. No public view contains a secret value; the owner's room view is metadata only.
- `tools.ts`, `subspace-tools.ts`: 21 of the 22 model tools (5 core in `tools.ts`, 16 SubSpace in `subspace-tools.ts`) and their JSON Schema catalog definitions, shared by every host. The 22nd, `masp_approval_status`, is declared by each tool surface (MainSpace MCP, the relay, the OpenCode plugin). `CONFIRMED_TOOL_NAMES` names the tools whose command always ends in the user's native form; a host may let only those through its own permission layer (the Claude Code hook does), and a unit test in the Claude Code adapter keeps the list in step with the catalog and with `ApprovalService`.
- `ids.ts`: UUIDv7 id helpers and `prn_local`.
- `hosts.ts`: `HOST_SUPPORT` and `hostSupport`, the one version policy for every host: a floor, the verified builds, and for Codex alone a ceiling (`maximumMajor`, the newest tested major; past it `beyond`, refused). `codexAccepted` is what the Codex binding and discovery check.

## Core functions (the only unit-test targets)
None. This package is schemas and short helpers, exercised by every server and adapter test that parses a request or response.

## Boundaries
- Runtime dependency: `zod` only. Nothing from Node beyond `node:crypto` in `ids.ts`.
- No I/O, no logging, no environment reads.
- Never import MainSpace internals, adapter-core or any host adapter. Host-specific interpretation (for example Codex store normalization) stays in the adapter.
- A change here is a contract change: update the LLD and `TESTING.md` in the same commit, on every platform (platform-uniformity rule).

## Testing
No unit tests here (T3: no core functions). If a helper grows past a few lines, name it core in this file first.

## Do not
- Add server- or adapter-specific logic. If only one side needs it, it does not belong here.
