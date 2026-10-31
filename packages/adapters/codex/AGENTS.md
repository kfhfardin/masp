# Codex adapter

Private build input of the universal adapter. Owns Codex lifecycle normalization, metadata-only backfill, per-store/per-thread state and reserved-MCP-metadata caller binding. Never import MainSpace or another platform adapter. Reuse adapter-core for registration, activity, context and dispatch. Tokens exist only on the upstream relay request. No transcript parsing, idle wake, hook auto-trust or permission synthesis.

Pinned development runtime: 0.165.0-alpha.1.2 on Windows. I40/I41 and the listed shared harness enrollment are approved on 2026-10-31. Runtime probes are not full release/native acceptance. M7 requires the human.

Core functions: `normalizeThread` (identity/parent/time mapping), `callerThread` (reserved native call validation), `CodexAdapter.handle` (lifecycle/context). Unit tests, if added, belong in test/ and TESTING.md. Real I/O is covered by I40/I41 and shared duties.
