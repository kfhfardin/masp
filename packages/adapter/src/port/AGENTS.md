# The Port worker (LLD 16 §7.2, §7.6)

## Purpose
The adapter worker's part of the MASP Port. It asks MainSpace for the Port jobs and the wakes of each host this machine has an adapter credential for, starts one small session of that host for each job through the host's own command line (the user's own login), and reports what the session returned. For a closed thread it resumes the thread's own session with the work order as the prompt, as a user would. The thread's session and its hooks have no part in starting a Port, so a Port does not depend on its thread being active, open or running.

## Layout
- `worker.ts`
  - `HOSTS`: one launcher per host, each with `port(claim, prompt, ctx)`, `resume(wake, ctx)` and, on Claude Code and Codex, `live(wake, ctx)`: the order given to the thread's open, idle session (LLD 16 §19.6). Claude Code: `claudeChannel` finds the session's `uds:` channel in the host's session list, and one sender session with the SendMessage tool alone delivers the order; `claudeSent(stdout)` (**core**, `test/claudeSent.test.ts`) reads whether it went through. Codex: `thread/queue/add` through `codex app-server`, withdrawn with `thread/queue/delete` when no engine takes it in 20 seconds.
    - Claude Code: `claude -p --output-format json --setting-sources project --strict-mcp-config --mcp-config <file> --tools Read,Grep,Glob --allowedTools mcp__masp,Read,Grep,Glob --disable-slash-commands --no-session-persistence --system-prompt-file <file>` (the Port's instructions in place of the default system prompt), the prompt on stdin. `--setting-sources project` leaves the user's own hooks out, so the Port session is not registered as a thread. The MCP entry is MainSpace over HTTP with the Port's key as its bearer. Resume: `claude -p --resume <session id>`.
    - Codex: `codex exec --json --ephemeral -s read-only` with `approval_policy="never"`; the instructions and the brief on stdin. The `masp` relay Codex starts is handed the Port's key in a file (`MASP_PORT_KEY_FILE`, set through `-c mcp_servers.masp.env…`) and binds every call to it. Resume: `codex exec resume <thread id>`.
    - OpenCode: `opencode run --standalone --format json --file <prompt>`, so no OpenCode needs to be running. The plugin sees `MASP_PORT_SESSION` and is in Port mode (`packages/adapters/opencode`). Resume: `opencode run --session <id>`.
  - `outcomeOf(run)` (**core**, `test/outcomeOf.test.ts`): what is reported for one finished session: the result object the session printed (`parsePortResult`, `@masp/shared`), the tokens the host counted, and a folded trail summary when the Port wrote one.
  - `portRound(data, server, env, hosts, waitS)`: one round. Each job and wake is started at once and runs beside the others; MainSpace bounds how many run. `portIdle()` resolves when the started ones have ended.
  - Why a session did not end well is appended to `<data>/port/errors.log` (the host's own last output, cut short). Scratch files of a job (the MCP entry, the key file, the prompt) live under `<data>/port/` with mode 0600 and are removed when the job ends.
- `cli.ts`: `masp-adapter port [--wait <seconds>]` runs one round to its end; `watch` runs a round every two seconds. Asking is also what tells MainSpace a Port can be started on this machine.

## Boundaries
- The worker starts the host's own command with fixed arguments in the thread's directory. No argument comes from a message: the brief and the questions go in on stdin or in a file the worker wrote.
- The Port's key is never an argument and never logged. It is given to Claude Code in a 0600 file named by an argument, to Codex in a 0600 file named in the relay's environment, and to OpenCode in the environment of the process the worker starts.
- A Port session may read and search files and call MASP tools. It may not change a file or run a command: Claude Code is given only read tools, Codex the read-only sandbox, and the OpenCode plugin refuses every other action in Port mode.
- The worker decides nothing. Which jobs exist, how many run at once, whether a thread is woken and how are MainSpace's decisions.
- A resume is run only for a wake MainSpace handed out, which it does only for a session whose host reported it ended and that has not been seen since.

## Testing
`test/outcomeOf.test.ts`, `test/claudeSent.test.ts`, `test/codexOthersOff.test.ts` (the user's other Codex servers are named bare: a quoted name made Codex refuse its configuration), `test/openCodeBinary.test.ts` (the desktop app's `opencode-cli`, shared with setup). Integration, on all three harnesses: I82 (a Port answers), I83 (the main thread is untouched), I84 (the Port's MASP work and its limits), I91 and I99 (wakes and the resume of a closed session), I92 (no person in the loop). The harnesses stand in for the model inside a Port session (`test-integration/helpers/fake-host-port.mjs`); a real model's answer is spike S1's evidence.
