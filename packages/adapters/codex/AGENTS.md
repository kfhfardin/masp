# Codex adapter

Private build input of the universal adapter. Owns Codex lifecycle normalization, metadata-only backfill, per-store/per-thread state and reserved-MCP-metadata caller binding. Never import MainSpace or another platform adapter. Reuse adapter-core for registration, activity, context and dispatch. Tokens exist only on the upstream relay request. No transcript parsing, idle wake, hook auto-trust or permission synthesis.

Pinned development runtime: 0.165.0-alpha.1.2 on Windows. I40/I41 and the listed shared harness enrollment are approved on 2026-10-31. Runtime probes are not full release/native acceptance. M7 requires the human.

Core functions: `normalizeThread` (identity/parent/time mapping), `callerThread` (reserved native call validation), `CodexAdapter.handle` (lifecycle/context). Unit tests, if added, belong in test/ and TESTING.md. Real I/O is covered by I40/I41 and shared duties.

LLD 09 and platform uniformity (2026-11-03): the adapter never reports prompt text; a new user turn forces a text-free activity report; `SessionStart` with source `compact` reports `compacted: true` so the next context carries the recovery digest (I45). Invitations arrive at the next hook with the shared frame, and the agent's `masp_subspace_accept` opens the native form (I46). A fully idle thread receives them on its next turn (host limit).
