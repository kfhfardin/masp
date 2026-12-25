# The folder watch (LLD 17 §4.4, §9.1, §9.5)

## Purpose
The adapter worker's part of the registry of rules and skills. A rule or skill file changed outside a tool call (an editor, a pull) is seen by no hook, so the worker looks at the rule and skill folders of every open session of every host this machine has an adapter credential for, and catalogues them when they changed: the same manifest and uploads a session's start sends, for that session's Agent and under its host's adapter credential. It decides nothing; MainSpace makes of the files what it makes of them at a start (a rule file is a proposal, a skill folder one revision, a copy that is gone is marked absent).

## Layout
- `watch.ts`
  - `folderRound(data, server, watch, env, now)`: one round. Every five seconds it asks MainSpace for each host's online Agents (`GET /v1/agents?platform=…&active_only=1`, the adapter credential alone). For each directory it stamps the folders without reading a file (`libraryStamp`, `@masp/adapter-core`), asks `planWatch` whether they are due (quiet for two seconds, not as last catalogued) and, when they are, sends them through `LibraryHooks.catalogue`, which sends nothing if the folders changed while they were read. Folders seen for the first time are catalogued once. Returns how many times it catalogued.
  - `openFolders(agents)`: one Agent for each directory, a thread before a subagent, then the one seen last. Pure.
  - `newFolderWatch()`: what the rounds remember, in the worker's memory only: each directory's stamp, since when, and the stamp last catalogued.
- Run by `masp-adapter watch` twice a second, one round at a time, and by `masp-adapter folders [--for <seconds>]` for a while (three seconds by default), which prints `{"sent": n}`.

## Core functions
- `openFolders` → `test/openFolders.test.ts`.

## Boundaries
- Reads only the rule and skill folders a host reads (`@masp/adapter-core` `library.ts`); writes no file and follows no link.
- Talks to MainSpace only over HTTP; no MainSpace or host-adapter source imports.
- `MASP_LIBRARY=off` in the worker's environment turns the watch off.
- A round that took longer than 50 ms is followed by a rest nine times as long, so the watch never takes more than a tenth of a processor.
- An open session is an Agent that is online (the active window). A session idle for longer is watched again once it is active; with no open session nothing is watched, and the next start catalogues.

## Testing
`npm test` for `openFolders`; the round on every host by `test-integration/adapters/I120-registry-watch.test.ts`. No test files under `src/`.
