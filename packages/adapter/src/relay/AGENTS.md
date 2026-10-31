# Claude MCP relay

Keeps downstream stdio alive across MainSpace outages, advertises the shipped catalog, and forwards tool calls once. Reverse elicitation stays tied to its originating call and cancellation. No identity cache, approval synthesis, secret persistence or business-call replay. Core: `classifyFailure`, tested in `test/classifyFailure.test.ts`. I39 and separate M6 real-human acceptance passed in the documented Windows scope. Preserve the distinction between automated and human evidence.

The optional Codex binding validates reserved per-call metadata and injects authentication upstream; its downstream schemas omit caller credentials. Cold-start Codex calls wait for the initial connection, without replaying a submitted operation. Native forms remain pending for automatic/unknown Codex review mode. I41 verifies reserved metadata, concurrency, cancellation and recovery; native human acceptance is M7.
