# packages/shared/src

## Purpose
The wire contract every MainSpace route and adapter validates against: the Zod schemas and JSON Schemas of the 25 model tools (`tools.ts`, `subspace-tools.ts`, `connector-tools.ts`), the request and response shapes (`register.ts`, `agent.ts`, `dispatch.ts`, `approval.ts`, `subspace.ts`, `usage.ts`), the host version policy (`hosts.ts`), the connector entry contract (`connector.ts`) and id helpers (`ids.ts`). The package's `AGENTS.md` describes each file.

## Core functions
- `hostSupport` (`hosts.ts`) → `test/hostSupport.test.ts`
- `parsePortAnswer`, `planPortAnswer` (`port.ts`, LLD 16 §19: the one-step Port) → `test/parsePortAnswer.test.ts`, `test/planPortAnswer.test.ts`
- `connectorParts` (`connector.ts`, with `compareVersions`) → `test/connectorParts.test.ts`
- `normalizeEntry` (`connector.ts`, with `connectorName`) → `test/normalizeEntry.test.ts`
- `isLoopbackHost` (`defaults.ts`, with `isLoopbackUrl`) → `test/isLoopbackHost.test.ts`
- `matchAction` (`registry.ts`, LLD 17 §4.4: the check before an action, with `specificity`, `globToRegExp` and `commandParts`) → `test/matchAction.test.ts`
- `findCitations` (`registry.ts`, LLD 17 §7.4) → `test/findCitations.test.ts`
- `checkRule` (`registry.ts`, LLD 17 §6.1 and §9.3, with `checkSkillMasp` and `unknownTasks`) → `test/checkRule.test.ts`
- `checkAction` (`registry.ts`, LLD 17 §4.4, §6.4 and §7.5: what an Agent is handed before a tool call, with `checkPrompt` for a task that arrives and `checkTurnEnd` for the verifications of §6.5) → `test/checkAction.test.ts`
- `renderCheck` (`registry.ts`, the words an Agent reads, the same on every host, with `renderVerify`) → `test/renderCheck.test.ts`

`registry.ts` (LLD 17, being built, not released) is the contract of the registry of rules and skills: the front matter of a rule (`RuleMeta`) and the `masp` block of a skill (`SkillMasp`), the keys an entry applies to, the task list (which grows and never refuses an unknown task, D17) and the limits (`REGISTRY_LIMITS`). It parses no YAML and cuts no sections: that is the server's. It also holds the wire of §13 (`CatalogueManifest`, `CatalogueUpload`, `CatalogueResult`, `CheckTextsRequest`, `CheckTexts`). `connector-tools.ts`: `masp_tool_find` takes the optional `task`, and `TOOLS_CONTRACT` is 3 for it (`REGISTRY_TOOLS_CONTRACT`); the common-tool lines need `COMMON_TOOLS_CONTRACT` (2). `rules` and `skills` are reserved connector names. `connector-tools.ts`: `masp_tool_find` takes `keywords` beside the sentence of a search under `rules` or `skills` (LLD 17 §8.2; `TOOLS_CONTRACT` 4, `KEYWORDS_TOOLS_CONTRACT`), on every host, because every host takes the tool from here. `usage.ts` holds the nine conditions that count what the registry adds to contexts (`REGISTRY_CONDITIONS`, part of MASP's own share). The words a model reads are here too, the same on every host: `renderRegistryStart` (the Rules part and the skill index of a context block), `REGISTRY_RULE`, `ruleWriteLine` and `skillNotCurrentLine` (tested in `test/renderCheck.test.ts`). `REGISTRY_LIMITS.about` (120) is the length of the one sentence an author may write about a skill's section, and the description of `masp_tool_find` says how a search answers: the section's text when one clearly leads, otherwise up to ten candidates to choose from. `TASK_CALL` and `TASK_STEP` are how a task is stated (LLD 17 §8.1): the call the start block names, and the one line the check adds once in a context that acted before stating a task; `CheckTextsRequest.stated` and `CheckTexts.stated` carry that one question. `TASK_TOOLS_CONTRACT` (5, `connector-tools.ts`) is the tool list whose `task` is a sentence.

`defaults.ts` holds the values MainSpace and the adapters must agree on: time units, the default host, port and origin, the one loopback rule, the data directory (`maspDataDir`) and the names of the files in it (`DATA_FILES`), the compaction summary size, the cache lifetimes and the connector call ceiling. A value only one side uses belongs with that side (`mainspace/src/config.ts` `DEFAULTS`, `adapter-core/src/defaults.ts`).

## Boundaries
- Runtime dependency `zod` only; no I/O and no logging. The only environment reads are `userHome` and `maspDataDir`, from the environment they are given (`process.env` by default).
- A change here is a contract change for every platform at once: the LLD and `TESTING.md` change in the same commit.

## Testing
`npm test` runs the files above.
