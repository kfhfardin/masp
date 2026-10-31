# Claude MCP relay

Keeps downstream stdio alive across MainSpace outages, advertises the shipped catalog, and forwards tool calls once. Reverse elicitation stays tied to its originating call and cancellation. No identity cache, approval synthesis, secret persistence or business-call replay. Core: `classifyFailure`, tested in `test/classifyFailure.test.ts`. I39 and separate M6 real-human acceptance passed in the documented Windows scope. Preserve the distinction between automated and human evidence.
