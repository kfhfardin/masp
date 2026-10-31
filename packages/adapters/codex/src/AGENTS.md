# Codex host boundary

`identity.ts` validates concrete native identities and normalizes hook/API metadata. `state.ts` validates installer-owned enrollment and isolates FileStore per concrete thread; never mint an enrollment at runtime. `adapter.ts` uses adapter-core for lifecycle/context and bounded Stop continuation. `discovery.ts` only calls supported metadata APIs against the enrolled local store; never resumes or starts a turn. `hook.ts` emits documented hook JSON. `binding.ts` is a bundled export loaded by the universal relay, discards model auth selectors and injects a session credential upstream.

Core targets: normalizeThread, callerThread, CodexAdapter.handle. I40/I41 and approved shared Codex harness duties verify real I/O. No secrets in logs/context, no model-selected caller, no inherited consent. Per-thread local locking guards concurrent hook/relay updates; unrelated threads never share a mutable FileStore.
