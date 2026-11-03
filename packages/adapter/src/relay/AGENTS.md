# MCP relay

## Purpose
Keeps the downstream stdio server alive across MainSpace outages, advertises the shipped tool catalog and forwards each tool call once. Used by Claude Code and, through the Codex binding, by Codex. Reverse elicitation (native confirmation) stays tied to its originating call and cancellation.

## Core functions
- `classifyFailure` → `test/classifyFailure.test.ts`

## Boundaries
- The relay presents its platform's installed adapter credential on every `/mcp` request (read per request from `auth.json`, bound to the configured origin, never in tool inputs or results). MainSpace honors native elicitation answers only from such a transport.
- No identity cache, approval synthesis, secret persistence or business-call replay.
- The Codex binding validates reserved per-call metadata and injects authentication upstream; downstream schemas omit caller credentials. Cold-start Codex calls wait for the initial connection without replaying a submitted operation. Native forms stay pending for automatic or unknown Codex review modes.

## Testing
Integration I39 (relay recovery) and I41 (Codex metadata, concurrency, cancellation and recovery); human acceptance M6/M7. Keep automated and human evidence distinct.
