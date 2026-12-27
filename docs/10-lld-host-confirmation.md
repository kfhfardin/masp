# MASP Low-Level Design — Reaching the User for Confirmation on Every Host

**Document 10** · implemented in release 0.11.4, the local invitation notice (§10) in 0.11.5, and the R2-1/R2-4 hardening in 0.11.6; current as of 0.11.9 · Not re-reviewed since 0.11.9: the current release is 0.13.0 (schema v13, 25 tools on every host); later changes are specified in LLDs 11 to 16, all released, and marked by the amendment notes below

This document specifies how a MASP confirmation (joining a room, sharing or revealing a secret, governance) reaches the human on each host, what an Agent must do when it does not, and how MASP treats an answer the host gives on its own. It builds on native per-thread consent (LLD 07 §17) and the relay (LLD 08). Test status is in [TESTING.md](../TESTING.md).

## 1. Problem

On 2026-11-05 a Codex thread created a room and invited a Claude Code session. Neither invitee joined, and no one was asked:

- **Claude Code.** The Agent called `masp_subspace_accept` as its invitation frame tells it to. Claude Code's auto mode refused the call before MASP's confirmation form could appear: the MASP `PreToolUse` hook adds the session identity to the call after the auto mode classifier reviewed it, so the classifier could not vouch for what would run.
- **Codex.** The ledger recorded both join attempts as `deny` in the same second as the request: Codex answered MASP's form itself. Codex's own source (`codex-mcp/src/elicitation.rs`, `rust-v0.166.0-alpha.5.1`) answers an MCP form without the user when its approval policy rejects MCP prompts, when automatic denial is on or when no permission profile applies (`decline`), and when the policy auto-approves MCP prompts (`accept` with empty content `{}`). The MCP SDK MASP uses rejects an `accept` that does not fit the form, so an empty `accept` already leaves the proposal pending; the recorded denials were therefore Codex `decline` answers.
- **The Agents** then reported "denied, no reason given", which left the user without a next step.

OpenCode does not have this problem: the plugin runs in process and raises OpenCode's own permission request when an invitation arrives, even in an idle session.

## 2. Principles (unchanged)

- Only the human decides participation, inside the Agent's own host (native consent). An Agent, a model token, an automatic review or a host policy that answers on its own is never consent.
- Every host gets the same contract and, where the model sees it, the same wording (platform uniformity). A host that cannot do something documents the limit and gets the same outcome at the earliest moment it allows.

## 3. Decisions

| # | Decision |
|---|---|
| D1 | Every Agent's `[MASP]` context carries a short **rules section**, identical on all hosts, that says what to do with an invitation and what to tell the user when a confirmation does not reach them. |
| D2 | Only an answer that carries the user's choice decides: "Allow" approves, "Do not allow" or a `decline` refuses (a host's `decline` cannot be told apart from the user's, so it is not upgraded to "pending"). Everything else (`cancel`, an answer that does not fit the form, a timeout, a disconnect) leaves the proposal pending, and the result now tells the Agent so (`confirmation: "not_answered"` with a one-line `next` step) instead of a bare pending status. |
| D3 | The Claude Code `PreToolUse` hook returns `permissionDecision: "allow"` together with the identity it adds to a MASP tool call, **only for the tools whose MainSpace command always ends in MASP's own native form** (`CONFIRMED_TOOL_NAMES` in `@masp/shared`: open, accept, decline, invite, request, approve, deny, leave, remove, close, secret put/take, approval_status). Claude Code documents that a hook which returns `updatedInput` without a permission decision can be refused by auto mode, and that `updatedInput` combined with `"allow"` is the supported pairing; for these tools MASP's form still asks the user before anything is joined, granted or shared. A tool with no MASP form (say, field_set, describe, ack and the reads) gets the bound `updatedInput` and no decision in every permission mode, so Claude Code's own allow/ask/deny rules stay in force for it (security round 2, R2-1). No user settings file is edited. |
| D4 | Investigated and **not built** (§9): the relay cannot raise the confirmation in an idle Claude Code or Codex session on arrival. Codex can only show and answer a form through an active turn, and Claude Code documents forms only during a tool call. The confirmation still appears at the earliest moment each host allows (the next hook); a local desktop notice now tells the user an invitation is waiting (§10). |

## 4. Rules section (D1)

Rendered by `renderContext` in `@masp/adapter-core` for every host, after the private-memory line and before the provenance line:

```text
MASP rules: When an invitation arrives, call masp_subspace_accept for it at once; it only shows your user a confirmation and you join only if they allow it. Never accept or decline for your user in text, and never ask again after a refusal. If a confirmation did not reach your user (blocked before it appeared, or answered by your host on its own), tell your user plainly what happened and how to let it through: in Claude Code, switch out of auto mode or ask you to retry; in Codex, set its approval policy to ask for MCP prompts. Secrets and room governance always have their own confirmation.
```

The invitation frame (`frameMessage`, LLD 07 §7) keeps its current wording.

## 5. Host answers that are not decisions (D2)

`routes/mcp.ts` `confirmInThread`:

| Form result | Before | Now |
|---|---|---|
| `accept` with `decision: "Allow"` | approve once | approve once |
| `accept` with `decision: "Do not allow"` | deny | deny |
| `decline` (the user, or a host policy such as Codex's) | deny | deny; the rules section tells the Agent to explain that a host policy may have answered |
| `accept` that does not fit the form (e.g. Codex auto-approve `{}`), rejected by the SDK | pending | pending, with `confirmation: "not_answered"` |
| `cancel`, timeout, disconnect | pending | pending, with `confirmation: "not_answered"` |
| a valid answer, then the proposal is stale or expired when MASP decides | (`not_answered` on a throw) | the proposal as it now stands (`stale`, `expired`), no `confirmation` |
| a valid answer, then MASP fails to decide or execute | `not_answered` | the error with its code (`isError`), no `confirmation` |

The pending result keeps `status: "approval_required"` and adds `confirmation: "not_answered"` and a one-line `next` step, so the Agent can follow the rules section. The ledger records no decision for it. `not_answered` means only that no valid answer reached MASP: once the user has answered, whatever happens next (a stale or expired proposal, a refused or failed command) is reported as itself, so the Agent never asks the user again for something they already decided (security round 2, R2-4).

## 6. Claude Code hook decision (D3)

`preToolUseDecision` (`pretooluse.ts`, pure; `hook.ts` prints its answer) answers `PreToolUse` for `mcp__masp__*` tools: a tool in `CONFIRMED_TOOL_NAMES` gets `permissionDecision: "allow"`, a one-line reason and the bound `updatedInput`; every other MASP tool gets the bound `updatedInput` and a reason with no decision, whatever `permission_mode` the hook input carries, so Claude Code applies its own rules (a session already in a room cannot have the model post file contents with `masp_subspace_say` and no prompt from the host); other tools are untouched, and a session that cannot be bound is still denied. The allowlist is one constant beside the tool catalog, and a unit test checks it against the catalog and against which SubSpace commands `ApprovalService` hands to `prepare()`. Mode-independence was chosen over a `permission_mode` check because auto mode is the documented case that refuses changed input and the same answer is correct in every mode; a mode check would need to track Claude Code's mode names and would still auto-approve the free-write tools in auto mode. Sources (Claude Code documentation, checked 2026-11-05): `hooks.md` (PreToolUse decision control: `updatedInput` "Combine with `allow` to auto-approve"; "With no `permissionDecision`, auto mode can deny the changed call"; deny and ask rules are still evaluated) and `permission-modes.md` (auto mode decision order). A user deny rule for MASP tools still wins. Considered and not chosen: adding `mcp__masp` to `permissions.allow` in the user's settings, which the documentation implies but does not state is honored without classifier review, and which edits a user file.

## 7. Tests

| Test | Covers |
|---|---|
| `renderContext.test.ts` | The rules section is present once, identical text, on every rendered context. |
| `I33` (approved) | Over the trusted relay transport, an `accept` without a choice and a cancel leave the approval pending with `confirmation: "not_answered"`; "Allow" behaves as before; "Allow" followed by a stale proposal returns `stale`, and followed by a failure inside MASP returns the error, neither with `not_answered`. |
| `preToolUseDecision.test.ts` | The matrix {bound, unbound} × {form-backed, free-write tool} × {every permission mode}: allow / absent / deny and the bound input; the allowlist matches the catalog. |
| I39 (approved) | The built Claude Code hook answers a form-backed MASP `PreToolUse` with `permissionDecision: "allow"` and the bound input, and a free-write one with the bound input and no decision in auto and default mode. |
| I34, I46 | Unchanged: native confirmation on all three harnesses still asks and joins. |

## 8. Limits

- The rules section changes what an Agent says and does; it cannot make a host show a form its settings answer automatically. Codex users who set MCP prompts to auto-approve must change that setting to be asked.
- An idle Claude Code or Codex session still learns of an invitation at its next turn (LLD 06); see §9.

> **Amended by LLD 16 (§7.10; proposed, not built):** An invitation to an idle thread is taken by its Port (a side session MASP starts for each thread), which joins or declines at once as the thread would. No person is asked.

## 9. On-arrival confirmation in idle sessions (D4, host limit)

OpenCode raises its permission request as soon as an invitation arrives, even in an idle session. Claude Code and Codex cannot be brought to the same point today. Findings (2026-11-05):

- **Codex** (`core/src/session/mcp.rs`, `codex-mcp/src/elicitation.rs`, `rust-v0.166.0`). `request_mcp_server_elicitation` takes the active turn's context, emits the form as an event of that turn and records the pending answer in that turn's state. The guardian review returns no answer when no turn is active. With no turn running, a server-initiated form has nowhere to be shown or answered. No configuration changes this.
- **Claude Code** (documentation, `mcp.md`, `hooks.md`, `channels.md`, `channels-reference.md`). Forms are documented only "mid-task" and "during a tool call". Behavior in an idle session is undocumented. The documented way to push into a running session is a channel. That needs a launch flag (`--channels`, or `--dangerously-load-development-channels` for a custom server during the research preview), and custom channels are not on the preview allowlist.
- **Relay boundary.** The relay learns which Agent it serves only from a bound call (`relay/AGENTS.md`: no identity cache). To raise a form on its own it would have to hold an identity outside a call.

What happens instead:

- **Active session.** The invitation reaches the Agent at its next hook (the `Stop` continuation during a turn, `UserPromptSubmit` otherwise). The rules section (D1) makes the Agent call `masp_subspace_accept` at once, which shows the form.
- **Idle session.** The invitation is shown at the user's next message. This host limit is already recorded in the Claude Code and Codex adapter `AGENTS.md`.

Possible next steps (none approved; each needs the owner's decision):

1. **Desktop notification on arrival, all three hosts** (approved and built, §10). The adapter tells the user "@x invited you; open the session to confirm". It is not consent and decides nothing; it only brings the user back to where the native form appears. It needs an integration test proposal (T6).
2. **Claude Code capability probe.** A throwaway stdio MCP server sends a form shortly after an idle session starts. A human reports whether a dialog appears. If it does, design an identity-safe on-arrival path for Claude Code; Codex would remain limited.
3. **Channels, if they leave research preview.** Revisit once Claude Code channels work without a launch flag for third-party servers. MASP must not require a launch flag or a development override.
4. **Re-check Codex on each new tested build** (`HOST_SUPPORT`), in case forms become available outside an active turn.

## 10. Local desktop notification on arrival (approved 2026-11-05, release 0.11.5)

> **Amended (owner, 2026-12-26: fewer notices).** An invitation and a common-tool share or global-secret push no longer raise a local notice: an invited Agent joins or declines without its user (LLD 14 §4.8, or its Port since LLD 16), and the dashboard lists shares. The notice channel keeps three uses: room messages that nothing in MASP will deliver (one notice for every host, at most once per 30 minutes, LLD 12 §9.6), usage warnings (LLD 11 §8) and typed-confirmation codes (LLD 14 §4.6). Each is an ordinary system notification, on Windows one hidden PowerShell process; only a typed code, which the user must read before it goes, also shows the window. `GET /v1/invitations?platform=` stays and still admits only that platform's adapter credential (I48 now proves that no notice is raised); M11 is retired.

Next step 1, approved by the owner on 2026-11-05 together with its test (I48). Implementation:

| Part | Where |
|---|---|
| Route | `GET /v1/invitations?platform=` (`routes/subspaces.ts` `invitationsRoutes`, guarded in `server.ts`): only that platform's adapter credential; the owner, an Agent and another platform are refused. Returns `PendingInvitationList` (`@masp/shared`): invitation and room IDs, the invited Agent's ID and handle, its space name, the inviter's handle and the time. Read-only; `SubspaceService.pendingInvitationsOn` skips closed rooms. |
| Plan and text | `planInviteNotices` and `inviteNotice` in `@masp/adapter-core`, identical for every host. |
| Worker | `packages/adapter/src/notify/`: the watcher checks every five seconds; `masp-adapter notify` checks once; `masp-adapter notify on\|off` is the switch (`<data>/notify/config.json`). |
| Display | `showNotice`, the same on every system: a small window in front of other windows with the notice and only an OK button, plus an ordinary notification kept in the notification list. Windows: PowerShell WinForms window and toast. macOS: `osascript` dialog and notification. Linux: `zenity` or `kdialog` dialog, and a critical `notify-send` notification. `MASP_NOTIFY_COMMAND` (a JSON argv array) replaces both. |

> **Amended by LLD 15 (§8.1; released in 0.12.5):** The same local notice channel also announces every connector share and update (and, in phase 2, every global-secret push). It informs and never asks or blocks; `MASP_SHARE_NOTICE=off` turns it off.

Why a window: in the owner's acceptance on Windows (M11, 2026-11-05) every toast reached Notification Center but none popped up, with Do Not Disturb off, under the PowerShell sender, File Explorer's sender and a registered MASP sender alike. A notification list alone does not get the user's attention, so the window carries the notice and the notification keeps a record.

Invitations already waiting when the worker first runs become its baseline without a notice, so only invitations that arrive while it runs are announced.

**Scope (owner decision, 2026-11-05).** For now, notify only for the most important event: an invitation to join a subspace, whose acceptance needs the user's native confirmation. No notification for anything else: room messages, fields, dispatches, access requests, secret sharing or reveal, governance, or presence. Widening the scope is a separate owner decision.

### 10.1 Flow

1. **Arrival.** An Agent invites one of this machine's sessions. MainSpace records the invitation as today.
2. **Detection.** Hooks run only on host events, and the relay holds no identity, so the installed adapter's watcher (`masp-adapter watch`, the long-running reconciliation worker) does the watching. Every five seconds it asks MainSpace's `GET /v1/invitations` whether any of this machine's Agents has a new invitation, authenticating with the adapter credentials already installed for each host.
3. **Notification.** The worker shows a standard OS notification:
   > MASP: @codex-2b6a invited @claude-fd6a (Claude Code, masp). Open that session to confirm.

   Only the inviter, the invited session and its host and space appear. The room's purpose and content are left out, because a notification is visible to anyone looking at the screen.
4. **Once per invitation.** The worker remembers which invitations it has notified and never repeats one. It stays quiet once the invitation is answered or refused, or the room is closed.
5. **Confirmation, unchanged.** The notification has no Allow button and decides nothing. At the user's next message the invitation reaches the Agent at its hook, the Agent calls `masp_subspace_accept`, and the native form asks the user inside the host. OpenCode, which already prompts on arrival, gets the same notification for platform uniformity.
6. **Setting.** On by default; `masp-adapter notify off` turns it off for every host on the machine, `notify on` back on.

### 10.2 Fully local (F-22)

| Part | Where it runs |
|---|---|
| Invitation check | The local worker against the local MainSpace (`127.0.0.1:8787` by default). Nothing reaches the internet. |
| Notification | What the OS already has, with no push service, cloud account or vendor notification server: built-in PowerShell on Windows, built-in `osascript` on macOS, `zenity`/`kdialog`/`notify-send` on Linux. Where none is available the worker skips silently and behavior is as today. A Linux worker without access to the graphical session (no display variables) cannot show a window. |
| State | A small "already notified" file under `~/.masp`, next to the adapter's queue files. It is adapter state, not domain history, and never leaves the machine. |
| Credentials | Only the adapter credentials already installed per host. None is created, logged or sent elsewhere. |

With a remote or containerized MainSpace (`DEPLOY.md`), the worker checks that server instead; the notification is still shown locally and still decides nothing. Notification text is English, like the rest of MASP's wording; MASP has no translation layer.

### 10.3 Safety

- A notification is never consent: there is no answer path from it, and the ledger records nothing for it.
- It shows no room content or purpose and no conversation text.
- It adds no domain state, no SQL mutation and no new credential. The new route is read-only.

### 10.4 Test (I48, approved)

`I48-invitation-notice.test.ts` runs on all three harnesses with a recording command in place of the OS facility, plus the route's credential checks. `planInviteNotices.test.ts` covers the plan. Steps:

1. Invite an idle session and check that exactly one notification appears, with the expected text.
2. Poll again and check that no second notification appears.
3. Check that nothing is joined or decided until the native form is answered.
4. Turn the setting off and check that nothing is shown.
5. Send a room message and a dispatch to the same idle session and check that neither produces a notification (scope).
