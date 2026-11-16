# Invitation notices (LLD 10 §10)

## Purpose
Tells the user, on this machine, that a subspace invitation reached one of their sessions, because an idle Claude Code or Codex session cannot be asked when it arrives. Invitations only; once per invitation; metadata only (inviter, invited session, host, space; never the room's purpose, note or content). A notice is never consent and has no answer path: the native form inside the host decides.

## Layout
- `worker.ts`: `checkInvitations` asks `GET /v1/invitations?platform=` for every host with an installed adapter credential, plans notices with `planInviteNotices` (`@masp/adapter-core`) and remembers what it announced in `<data>/notify/invitations.json`. `notifyEnabled`/`setNotify` read and write `<data>/notify/config.json` (on unless turned off). The watcher (`cli.ts watch`) runs a check every five seconds, one at a time; `masp-adapter notify` runs one check, `notify on|off` switches. Not core.
- `usage.ts`: `planUsageNotices` (**core**, `test/planUsageNotices.test.ts`) and `usageNotice`, LLD 11 §8: one notice per new usage warning, in tokens only, for the human; a warning older than 30 minutes is marked shown without a notice. `worker.ts` `checkUsageWarnings` lists the unnotified warnings of each host with an installed credential, shows them and marks them; it runs in the same five-second round as invitations, and `notify off` silences both. `worker.ts` `sweepUsage` runs each host's `--usage-sweep` through the launcher every 30 seconds (LLD 11 §6.2), each in its own process with no channel into a session.
- `desktop.ts`: `showNotice` shows, on every system, a small window in front of other windows that the user closes with OK, plus an ordinary notification that stays in the notification list. Windows: a PowerShell WinForms window (top-most, bottom-right) and a toast, text passed in the environment, run only through the system's own `powershell.exe` by absolute path (`windowsPowerShell`); with none found the notice is skipped, never resolved through PATH (R2-3). macOS: one `osascript` run with `display notification` and `display dialog` (arguments). Linux: `zenity`, else `kdialog`, plus `notify-send --urgency=critical` (arguments, markup escaped). The watcher starts it without waiting. On Windows, PowerShell is started without a console (detaching makes it exit at once) and the window shows itself explicitly, because the hidden start state would otherwise apply to it; Node ends such a child when Node exits, so the one-shot `notify` command waits until the window is closed. Windows notification banners proved unreliable on the owner's machine (toasts reached only the list, whatever the sender), which is why the window exists. `MASP_NOTIFY_COMMAND` (a JSON argv array) replaces both. Never throws; with no facility the notice is skipped. Not core.

## Boundaries
- Fully local (F-22): the local MainSpace, the OS facility and files under the data directory. No push service, account or vendor notification server.
- Uses only the adapter credentials already installed per host; never logs or shows them.
- No domain state and no decision: nothing is written to MainSpace.
- Scope is subspace invitations only (owner decision, 2026-11-05). Widening it is a separate owner decision.

## Testing
`planInviteNotices.test.ts` (adapter-core) for the plan; integration I48 on all three harnesses for the route, the worker and the scope.
