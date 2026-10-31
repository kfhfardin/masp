# @masp/shared

## Purpose
The wire contract between the MainSpace server and every plugin or shim, plus id helpers. Zod schemas are the single definition of every request and response; both sides validate against the same object.

`approval.ts` defines pending/result views and the readable native prompt. Pending is not execution. Consent is per Agent/membership generation; ordinary messages/fields need no repeated approval afterward. Secret permissions remain separate. Outcome notices use `system` dispatches with `apr_` references and the `tool.approval` delivery marker.

Part 2 adds `subspace.ts` (existence/content views, typed fields, secret metadata, join requests) and `subspace-tools.ts` (sixteen tools and their JSON Schema catalog definitions). Dispatches carry optional room metadata; rosters may carry a caller-specific subspace section. Neither public view contains secret values.

## Core functions (the only unit-test targets)
None. This package is schemas and three-line helpers. It is exercised by every server and plugin test that parses a request or response.

## Boundaries

The Codex development extension adds `codex` to Platform, its handle prefix, and `codex.context`/`codex.stop` delivery labels. Store normalization and native metadata handling remain in the adapter, not this package. The protected-tool count remains 22; schema-v5 persistence needs no new table for these labels.
- Runtime dependency: `zod` only. Nothing from Node beyond `node:crypto` in `ids.ts`.
- No I/O, no logging, no environment reads.
- Never import MainSpace internals, adapter-core or either platform adapter.
- A change here is a contract change: update LLD §5 and `TESTING.md` in the same commit.

## Testing
No unit tests here (T3: no core functions). If a helper grows past a few lines, name it core in this file first.

## Do not
- Add server- or plugin-specific logic. If only one side needs it, it does not belong here.
