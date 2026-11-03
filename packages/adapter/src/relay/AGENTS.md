# MCP relay

## Purpose
Keeps the downstream stdio server alive across MainSpace outages, advertises the shipped tool catalog and forwards each tool call once. Used by Claude Code and, through the Codex binding, by Codex. Reverse elicitation (native confirmation) stays tied to its originating call and cancellation.

## Core functions
- `classifyFailure` → `test/classifyFailure.test.ts`

## Boundaries
- No identity cache, approval synthesis, secret persistence or business-call replay.
- The Codex binding validates reserved per-call metadata and injects authentication upstream; downstream schemas omit caller credentials. Cold-start Codex calls wait for the initial connection without replaying a submitted operation. Native forms stay pending for automatic or unknown Codex review modes.

## Testing
Integration I39 (relay recovery) and I41 (Codex metadata, concurrency, cancellation and recovery); human acceptance M6/M7. Keep automated and human evidence distinct.
