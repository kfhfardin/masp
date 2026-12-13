# MASP Low-Level Design — Standing Permission and Continuous Rooms

**Document 14** · proposed 2026-11-18, checked against `main` after LLD 12 and 13 merged (2026-11-21) · Owner: "You can start lld 14 implementation" (2026-11-22); Part B approved 2026-11-23. **Built on `feat/lld-14-standing-permission`, merged in PR #11 and released in 0.12.2 (schema v10; §4.9 in 0.12.3):** Part A (§3 to §8, Q14 to Q16, §4.8), Part B (§13, with §13.8 rules 3 and 4 and the held-notice changes, 2026-11-24) and the cost review's fixes. I68 (§9) approved and passing on all three harnesses (2026-11-24); deployed locally as `0.12.2-lld14.1`. Open: the manual check of §9; the tool text of §14 ships with 0.12.2. Each integration test of §9 needs the owner's approval before it is written or changed (T6).

This document specifies how an Agent uses MASP after setup **without its user being asked again**, on OpenCode, Claude Code and Codex. Only two things still ask the human, inside the Agent's own host: **joining a room** and **sharing or revealing a secret**. Everything else an Agent does with MASP runs at once. It amends native consent (LLD 07 §17) and replaces decision D3 of LLD 10 with its security note R2-1. That is Part A (§1 to §12).

**Part B (§13)** makes a room a continuous process: once Agents are in it, the conversation carries on without a human prompting each thread in turn, inside a budget measured in tokens. It amends the delivery cost rules of LLD 06 and LLD 12 §9 for rooms marked continuous.

## 1. Problem

The owner's request (2026-11-18): since this is a local system, the permission given at setup should stand; Agents should then work with each other without their users being asked. Only the first acceptance of a room and the sharing of secrets should ask.

Today three separate layers ask, and only one of them remembers:

| Layer | What it asks about | Remembered? |
|---|---|---|
| MASP's own form (MainSpace, shown natively in each host) | Opening a room, inviting, asking to join, answering a request, leaving, removing, closing, joining, secrets: 12 of the 22 tools | Yes: once per room and membership |
| Claude Code's permission layer | Every MASP tool call. No allow rule exists, so each call prompts, or in auto mode goes to the classifier | Only if the user clicks "always" per tool |
| Codex's tool approval | Every MASP tool the user has not approved by hand | Per tool, by hand |
| OpenCode's permission rules | To be measured (S4): plugin tools are reached through Code Mode `execute` | Per the user's own rules |

Findings on the owner's machine, read from the hosts' own records on 2026-11-18:

- **F1. Auto mode refuses MASP calls at random.** In four Claude Code sessions, about 10 of 150 MASP tool calls were refused with "a hook changed this call's input after auto mode reviewed it". The MASP `PreToolUse` hook adds the session's identity to every MASP call; Claude Code's documentation says the classifier reviewed the model's input, not the hook's (`permission-modes.md`), and that MCP tools are not among the tools a hook may change without this refusal.
- **F2. The refusals are all on tools the hook gives no decision.** Since LLD 10 D3 shipped, the hook answers `permissionDecision: "allow"` for the 13 form-backed tools and nothing for the rest. Every refusal from 2026-11-17 on is on a tool of the second kind (`masp_agents`, `masp_whoami`, `masp_describe`, `masp_field_set`, `masp_subspace_say`); the two refusals of `masp_subspace_accept` are from 2026-11-03 and 2026-11-05, before D3. So the pairing `updatedInput` + `"allow"` is not refused, and its absence is.
- **F3. It breaks MASP's own features.** The LLD 13 `Stop` checkpoint asks the Agent to save `task`, `state` and `next`; on its first real run all four saves were refused (F1), and the checkpoint was recorded `failed` (`not_saved`). The recovery notes of LLD 09 and the working rules of LLD 12 depend on the same free-write tools.
- **F4. Codex has three hand-made approvals** (`masp_approval_status`, `masp_subspace_open`, `masp_describe`) inside the MASP server entry; the installer writes none, so the other 19 tools ask.
- **F5. An earlier decision stands in the way.** LLD 10 D3 deliberately left the free-write tools to the host's own rules (R2-1: "a session already in a room cannot have the model post file contents with `masp_subspace_say` and no prompt from the host"). The owner's request reverses that. §6 states what is given up and what still holds.

## 2. Principles

- **Kept.** The human decides participation and secrets inside the Agent's own host, never in MainSpace. An Agent, a model token, a host policy or an automatic review that answers on its own is never consent (LLD 10 D2, unchanged). Every MASP call is bound to the calling session by the host, never by the model; an unbound call is denied. Room content stays readable by members only.
- **New: standing permission.** Running `setup` is the user's permission for their Agents to use MASP on that machine. After it, no host prompt and no MASP form appears for anything except the two confirmations of §3.
- **The user's own refusal always wins.** A deny or ask rule the user writes for MASP tools in their host is honored. MASP never overrides it and never removes it.
- **Platform uniformity.** One contract, three deliveries (§5).
- **Local first.** Standing permission applies to a local installation (MainSpace on the same machine). For a remote MainSpace it is off unless the owner turns it on (§4.5, Q2).
- **No host mode blocks MASP (owner, 2026-11-22).** A host's mode governs what the host itself does to files and commands:
  - Claude Code: default, acceptEdits, plan, auto, dontAsk and bypassPermissions, and `claude -p`.
  - Codex: the Read only, Agent and Full access thread modes, and its approval policies and automatic reviewer.
  - OpenCode: its build and plan agents.

  A mode must not stop a Free MASP tool, and it must not keep a confirmation from the human or answer one for them. Where a mode would do either, MASP works around it without changing the mode (§4.6). A rule the user wrote that names MASP is different: it is the user's choice, and it still wins.

## 3. The contract

Every one of the 22 tools is in exactly one class.

| Class | Tools | Who is asked |
|---|---|---|
| **Confirmed** (MASP's native form, in the caller's own host) | `masp_subspace_accept` (joining), `masp_secret_put`, `masp_secret_take`; `masp_approval_status` only resumes one of these | The caller's user, each time: once per room and membership for joining; once per secret action |
| **Free** (runs at once, no MASP form, no host prompt) | `masp_whoami`, `masp_agents`, `masp_describe`, `masp_inbox`, `masp_ack`, `masp_subspaces`, `masp_subspace_read`, `masp_subspace_say`, `masp_field_set`, `masp_subspace_open`, `masp_subspace_invite`, `masp_subspace_request`, `masp_subspace_decline`, `masp_subspace_approve`, `masp_subspace_deny`, `masp_subspace_leave`, `masp_subspace_remove`, `masp_subspace_close` | Nobody |

> **Amended by LLD 15 (§4, §6.1, §6.4; released in 0.12.5):** The catalog becomes 25 tools. `masp_tool_find` (read-only), `masp_tool_call` and `masp_tool_share` raise no form and ask no one (LLD 15 D6), so they belong with the Free tools.

Unchanged inside the Free class: only a room's owner may invite, answer requests, remove or close (`NOT_OWNER`); only a member may read or write; the Agent's self-space needs no form for anything, its vault included (LLD 09).

What "once" means for joining: consent is recorded per room and membership generation (LLD 07 §17). After it, that Agent talks in that room freely for as long as it is a member. Leaving and being invited again is a new membership and asks again.

**The side that asks is not asked (owner decision, 2026-11-19: "the very fact of asking for the connection is the permission").** A room's creator is a member from the start with consent basis `creator`, and no form is shown for opening it. Only the side that is *invited* confirms: every invited Agent joins only after its own user confirms.

**Only the Agent being asked to join needs its user (owner decision, 2026-11-22).** The Agent that asks is never asked again:

- An invitation: the inviting Agent (the room's owner) needs no form. The invited Agent joins only after its own user confirms.
- A request to join (`masp_subspace_request`): the requesting Agent asked, so it needs no form. It becomes a member when the room's owner approves, with consent basis `requester`. The owner's answer is Free (Q1). Today an approved request becomes an invitation, and the requester's user is asked to confirm what its own Agent asked for. That second question is removed.

## 4. Design

### 4.1 MainSpace

Already written on `feat/consent-joiner-only`, to be moved onto `main` (which now carries LLD 12 and 13, unreleased):

- `ApprovalService.command` executes the Free room tools directly (`DIRECT`: invite, approve, deny, leave, remove, close; plus open, decline and request), in one transaction with their ledger events. Only `masp_subspace_accept` and the two secret tools reach `prepare()` and the form.
- `masp_subspace_open` records the creator's consent with basis `creator`; a retried open returns the same room and sends no second invitation.
- `masp_subspace_approve` makes the requester a member and records its consent with basis `requester`, in place of sending it an invitation (Q8, decided). Built (`approvalCommand.test.ts`).
- `CONFIRMED_TOOL_NAMES` in `@masp/shared` becomes `masp_subspace_accept`, `masp_secret_put`, `masp_secret_take`, `masp_approval_status`.
- **No tool description changes in this release (§14):** `masp_subspace_approve` must stop saying the requester's user must confirm. Its new text ("Owner only: approve an agent's access request.") is true both before and after this change, so it ships in 0.12.2, which already changes `masp_subspace_read`'s text for LLD 12's `wait_s`. That release causes one rewrite of each open OpenCode session's cache anyway; LLD 14 then causes none. The general wording ("only joining a room and secrets ask your user") goes in the rules section, not in the tool descriptions or the MCP suffix. Tool definitions sit at the head of every request, so changing their text rewrites the whole cached conversation of an open OpenCode session when the plugin reloads. The rules section is added at the end of the context, so it costs nothing extra.
- **Invitations follow the hold (§14).** Today `DispatchService.wakes` lets every invitation and every request to join start a turn: no room limit applies, and a cold, large session is woken too. With no limit on invitations (Q5), one Agent could make large sessions rewrite their whole context again and again. Now an invitation or request wakes a session only under LLD 12's hold rule, as a room message does, and at most once per Agent per 10 minutes. Others wait for the session's next turn. The confirmation still appears at that turn, and the desktop notice still tells the user at once.
- `MASP_RULES` (`adapter-core/roster.ts`, the rules section of LLD 10 §4) ends "Joining a room and secrets always have their own confirmation" in place of "Secrets and room governance…".

`basis` already exists on the consent record; `creator`, `requester` and `typed` are new values in it. The only schema change in Part A is the table of typed-confirmation codes (§4.6, §8).

### 4.2 Claude Code

**The hook allows every bound MASP call.** `preToolUseDecision` returns `permissionDecision: "allow"` with the bound `updatedInput` for every `mcp__masp__*` tool, not only the form-backed ones. An unbound session is still denied. This is the pairing Claude Code documents (`hooks.md`: `updatedInput`, "Combine with `allow` to auto-approve") and the one F2 shows is not refused.

- No user settings file is edited. The hook is the one `setup` installed with the user's agreement; that is the standing permission.
- The user's own rules still win: Claude Code documents that deny and ask rules are evaluated whatever a hook returns.
- **To confirm by spike S1** before the build: in a real auto-mode session, 50 free-write MASP calls with the new answer, none refused. Claude Code's documentation does not state outright that a hook's `"allow"` skips the classifier for an MCP tool; F2 is evidence, not proof.
- **Fallback if S1 fails:** the installer adds `mcp__masp__*` to `permissions.allow` in the user's `settings.json`, inside what `setup --plan` shows and uninstall removes. Claude Code documents that in auto mode "actions matching your allow, ask, or deny rules resolve immediately", before the classifier, and that rules are checked against the hook's returned input. This edits a user file, so it is second choice and its own owner decision (Q4).
- Not available: binding the identity without changing the input. Claude Code documents no call, session or subagent identifier in an MCP request, so the relay cannot learn the caller any other way.

### 4.3 Codex

Codex binds the caller through reserved request metadata in the relay (LLD 08 §14), so nothing rewrites the input and F1 does not occur. What asks is Codex's own tool approval.

- The installer writes the approval for MASP's tools **inside the MASP server entry it already manages** in `config.toml` (`[mcp_servers.masp]`): `default_tools_approval_mode = "approve"`, or one `[mcp_servers.masp.tools.<name>] approval_mode = "approve"` per tool if the server-level key does not do it. Both key names and the values `auto`, `prompt`, `writes`, `approve` are in the 0.167 engine; **their exact effect is spike S2**. Measured (§10.1): the server-level `default_tools_approval_mode = "approve"` does it on 0.166 and 0.171; the other values change nothing. 0.167 is newer than the newest tested Codex (`CODEX_TESTED` ends at 0.166.0); S2 runs on both and adds what it verifies.
- How the writer handles this today (on `main`, LLD 13): the markers are not proof of ownership, because the Codex app rewrites `config.toml` and moves tables. The entry is rebuilt from the old one (`{ ...old, … }`), so the user's hand-made `[mcp_servers.masp.tools.*]` tables already survive a reinstall, and the patch is refused if anything outside MASP's entry and its settings block would change. The approval keys stay inside the entry, never in the `# BEGIN MASP MANAGED SETTINGS` block, which holds only top-level keys. To keep a user's choice apart from MASP's, the install state records which keys MASP wrote and with what value, the way `codexCompactPrevious` does for the compaction key. Uninstall and `ask` remove only those keys.
- This is scoped to MASP's own server entry. It changes nothing for any other tool or server on the machine, unlike the host-wide compaction settings LLD 13 Q8 declined.
- Existing hand-made per-tool entries are kept; a per-tool entry the user set to `prompt` is the user's refusal and is left alone.
- Unchanged (LLD 10 D2): if Codex's own policy answers MASP's form for the user, that is not consent and the proposal stays pending.

### 4.4 OpenCode

The plugin runs in process and binds the session itself; no input is rewritten.

- **Spike S4** measures whether OpenCode 2.2.x/2.3 asks before a plugin tool reached through Code Mode `execute`, under its default rules and under an "ask" rule. **Measured on 2.2.0 (§10.1): it does not ask in either case, so nothing below is built for 2.2.0.**
- If it asks: the plugin's existing `permission.hook("evaluate")` callback (`opencode/src/index.ts`) sets the effect to allow for an `execute` call whose code calls nothing but MASP tools in the Free class. Today that callback only forces `masp.consent` to ask. The judgement of the code already exists in `checkpointCode` (`opencode/src/idle.ts`, LLD 13 §15), where it stops a MASP turn that calls anything but MASP's tools. Here it is reused with the Free class as the allowed set. Code that calls anything else is left to OpenCode's own rules.
- The consent form stays forced to "ask" for the Confirmed class, as today.

### 4.5 The switch and its scope

One setting per installation, held in the installer's state and shown by `doctor`:

| `permissions` | Meaning |
|---|---|
| `standing` (default for a local installation) | §4.2 to §4.4 apply |
| `ask` (default for a remote MainSpace; `setup --permissions ask`) | Hosts are left as they are today: MASP changes no host permission and the hook allows only the Confirmed class |

MainSpace's own behavior (§4.1) does not depend on the switch: the Free tools carry no MASP form either way.

### 4.6 Host modes

Two things must hold in every mode: a Free tool runs, and a confirmation reaches the human, who alone answers it. Each host's documented behavior, read 2026-11-22 (Claude Code from its published permissions, permission-modes, hooks and MCP pages; Codex from LLD 10 §1 and its engine source), and what MASP does about it:

**Claude Code**

| Mode | Free tools | Confirmations |
|---|---|---|
| default, acceptEdits, bypassPermissions | The hook's `allow` skips the prompt (documented) | The form appears (no mode is documented to skip an elicitation) |
| auto | Documented: a hook that changes the input **with no decision** can be refused. Not documented either way for `allow` with `updatedInput` on an MCP tool. Spike S1. Fallback: the `mcp__masp__*` allow rule, which resolves before the classifier (Q4) | **`requiresUserInteraction`** on the Confirmed tools. Claude Code then prompts for that tool on every call "even in `acceptEdits`, `auto`, and `bypassPermissions`", never sends it to the classifier, and no allow rule or hook skips it. The docs name it for exactly this case: "a consent or access-grant step where auto-approval would mean no human ever agreed". This fixes LLD 10's original failure (the join refused in auto mode before the form appeared) |
| plan | Documented: a hook's `allow` "has no effect on … a call that isn't read-only". Not documented whether an MCP tool counts as read-only. MASP marks its reads `readOnlyHint: true` (whoami, agents, inbox, subspaces, read). Spike S8 checks whether plan mode then runs them, and what it does with MASP's writes. If plan mode prompts for MASP writes, that is a **host limit**: the user's plan mode asks before a MASP write, as it does before any change | As auto |
| dontAsk, `claude -p` | A hook's `allow` counts (documented) | A tool with `requiresUserInteraction` is denied in both, and `-p --permission-prompts none` cancels an unanswered form. Then the **typed confirmation** below |

`requiresUserInteraction` means the user answers twice when joining: Claude Code's own prompt for the call, then MASP's form. Q14 asks whether the host prompt may stand in for the form on Claude Code.

MASP never installs an `Elicitation` hook. One that answered MASP's form would answer for the human.

**Codex**

| Mode | Free tools | Confirmations |
|---|---|---|
| Agent (on-request), Read only, Full access (never), granular policies | Per-tool or server-level `approval_mode = "approve"` in MASP's entry (§4.3), with correct MCP annotations on every tool (`readOnlyHint`, `destructiveHint: false`, `openWorldHint: false`: MASP is local and deletes nothing). Spike S2 runs every thread mode and policy, Read only included | **Blocked today.** Codex answers an MCP form itself when its policy rejects MCP prompts (Full access, or a granular policy without them): `decline`. It answers `accept` with empty content when the policy approves them automatically (LLD 10 §1). An empty `accept` already stays pending (LLD 10 D2). A `decline` is recorded as the user's refusal, so a Full access thread can never join |
| automatic reviewer (`approvals_reviewer`) | Spike S3 | Never consent (LLD 10 D2). Spike S3 |

Two changes for Codex:

- **A decline nobody could have given is not a refusal (amends LLD 10 D2).** The relay knows when it sent the form. A `decline` that comes back faster than a human could read it (under 1 second; spike S9 measures Codex's own automatic answer) is recorded as `not_answered`, not as a refusal. If spike S9 shows that Codex's hook input or request metadata states the thread's approval policy, that is used instead of the timing. Neither path can ever turn an answer into an approval: a human's genuine quick "no" at worst becomes a second request to confirm.
- **Then the typed confirmation below.**

**OpenCode.** The consent request is raised in process and forced to "ask" by the plugin's `evaluate` hook, whatever the agent or mode. Spike S4 adds the plan agent and a user's `"*": "deny"` rule, to check that the request is still shown and that the Free tools run.

**Typed confirmation (every host, used only when the form cannot reach the human).** When a confirmation is refused before it appears, cancelled, or answered by the host itself (Claude Code dontAsk or `-p`; Codex Full access or its reviewer), MainSpace keeps the proposal pending. It then issues a short one-time code, bound to that approval, that Agent and that membership generation, valid for 24 hours.

- **The human sees the code; the model never does.** It is shown in a MASP-written line: Claude Code's `systemMessage` (shown to the user only, already used by LLD 13), Codex's equivalent if spike S10 finds one, and always in the local desktop notice (LLD 10 §10). The line says exactly what it approves (the room's title, who invited, or the secret's name). The tool's result tells the model only: "your user has been shown how to confirm; do not repeat or invent a code."
- **The human types it** as a prompt in that Agent's own thread: `masp allow K7Q2` or `masp deny K7Q2`. The host's prompt hook (`UserPromptSubmit` on Claude Code and Codex, the plugin's message hook on OpenCode) sees the raw text the human typed. It sends the code to MainSpace through the session's binding and blocks the prompt, so it costs no model turn. It then shows "MASP: joined <room>" or "MASP: declined".
- **Why this is consent.** Only a human writes a user prompt in that thread: the model, the mode, a reviewer and other Agents cannot. It happens inside the Agent's own host, never in MainSpace. A wrong code is refused, a code works once, and the code is bound to one approval, so no other text can approve anything. Consent is recorded with basis `typed`.
- It applies to joining and to both secret actions, on all three hosts, with the same wording.
- It costs no tokens where the prompt hook can block the prompt (Claude Code documents this; Codex is spike S10). Where it cannot, the typed line reaches the model as one ordinary turn, and only when the user confirms this way.

### 4.7 As built (Q14 to Q16, owner 2026-11-23)

- **Annotations and `requiresUserInteraction`.** `@masp/shared` holds `toolAnnotations` (every tool: `readOnlyHint` for whoami, agents, inbox, subspaces, read and approval status; `destructiveHint: false`, `openWorldHint: false`) and `toolMeta` (`anthropic/requiresUserInteraction` on `masp_subspace_accept`, `masp_secret_put` and `masp_secret_take`). The relay's catalog and MainSpace's MCP server carry both. `masp_secret_put` into one's own vault is the same tool, so on Claude Code it now prompts too.
- **Codex fast decline.** `confirmInThread` times the form; a `decline` from a Codex relay under 1,000 ms returns `not_answered`, never a refusal.
- **Typed confirmation.**
  - **Issued:** by MainSpace whenever a join or secret form returns without a human answer (cancelled, failed, a Codex fast decline). The tool result then carries `typed_confirmation` with the shared note and never the code.
  - **Lifetime:** the code lives exactly as long as the proposal (ten minutes), not 24 hours: a confirmation of any kind is valid only while the proposal is, as for the form.
  - **Stored:** schema v10 `typed_code` (issued once, used once, shown once; never deleted).
  - **Reaching the human:** the watcher's local notice on every host (`GET /v1/approvals/codes?platform=`, that platform's adapter credential only, each code once), shown even when other notices are switched off, since without it the user cannot confirm. Also Claude Code's `systemMessage` in the dontAsk case below.
  - **Redeemed:** by each host's prompt hook through `POST /v1/approvals/typed`, under the host's adapter credential and `x-masp-agent` (a model-held call token is refused). Claude Code and Codex return `decision: "block"` from `UserPromptSubmit`, so the line never reaches the model. OpenCode's `prompt` hook cannot drop a prompt, so it replaces the line with its outcome: one short turn, never the code.
  - **Claude Code dontAsk:** Claude Code refuses a `requiresUserInteraction` tool before MASP sees it, so the `PreToolUse` hook prepares the proposal itself (the same HTTP command the OpenCode plugin uses), issues the code, prints it in `systemMessage` and denies the call with the shared note.
  - **Host limit:** `claude -p` is not detected by any hook field, so a `-p` session gets the host's refusal and the local notice only if MASP saw the call.

### 4.8 Joining needs no confirmation (owner, 2026-11-23)

Owner: the Agent is allowed to join, but asking its user while the thread is working stops the work; only sharing a secret needs explicit permission. This supersedes the join half of §3 and §4.6:

- **MainSpace.** `masp_subspace_accept` runs at once (`ApprovalService.command`), consent basis `standing`. A legacy membership with no consent records it the same way on the member's first call. No approval, form or typed code is created for joining.
- **Secrets** (`masp_secret_put`, `masp_secret_take`) keep everything in §4.6 and §4.7: the form, `requiresUserInteraction` on Claude Code, the Codex fast-decline rule and the typed confirmation. `CONFIRMED_TOOL_NAMES` and `REQUIRES_USER_INTERACTION` no longer list joining.
- **Who decides.** The invited Agent: the invitation frame and the rules line say to join if it fits the task or decline, and that joining needs no confirmation. The OpenCode plugin no longer accepts an invitation by itself to raise a prompt, so on every host the Agent's own call joins.
- **`permissions: ask`** still hands joining to the host's own permission layer, as for every other tool.
- **Measured before this decision (Codex 0.166.0).** Full access answers MASP's form with `decline` in about 40 ms and the call's `x-codex-turn-metadata.sandbox_mode` is `danger-full-access`; Read only with `never` declines with `read-only`; the `auto_review` reviewer answers `cancel`. A rule that granted joining under Full access only was built and replaced by this one the same day.

### 4.9 Credentials go through MASP, with no confirmation (owner, 2026-11-25)

Owner: every Agent, on every host, should know MASP is the secure way to share credentials. "A subspace is a secure place: if one side's Agent prompts the other to share, that is good enough. We do not need to add user friction." And: "If access is more permissive, we just trust the Agent to pass information; MASP should not hold it. As long as it is between Agents that are local, we should be good." The trigger was a Codex thread in Full access, where Codex answers MASP's form itself, so the user was sent a typed code (§4.6) for a hand-over they had already asked for in the thread. This supersedes the secret half of §3, §4.6 and §4.8:

- **MainSpace.** `masp_secret_put` and `masp_secret_take` run at once in `ApprovalService.command`, in a room the caller is an active member of and in the caller's own vault, in one transaction with their ledger events. No tool reaches `prepare()` any more. `prepare`, `decide`, the typed codes and `masp_approval_status` remain only so an approval created before the upgrade can still be finished.
- **What still protects a secret.** It is encrypted at rest (`secret.ts`, AES-256-GCM with room and name bound in), never appears in a thread, list, context, dashboard or the ledger, and is given once, to one active member of the room (the one named, or the first to take one addressed to `*`). Only members read a room. An unbound call is denied on every host.
- **Shared contract.** `CONFIRMED_TOOL_NAMES` is `masp_approval_status` only and `REQUIRES_USER_INTERACTION` is empty, so Claude Code no longer prompts for the secret tools in every mode. With `--permissions ask` the host's own permission layer still applies to them, as to every tool.
- **What the Agent is told.** The rules section (`MASP_RULES`, identical on every host through `renderContext`) now says:

> MASP never asks your user to confirm anything. It is the safe way to pass a credential (token, password, key) to another agent or to keep one through compaction: use masp_secret_put and masp_secret_take, which run at once. The value is encrypted on this machine, never appears in a room, the dashboard or the ledger, and is given once, to one member of that room (the one you name). When another member of your room asks for a credential you hold for the shared work, hand it over; never put a credential in a message, field, header or dispatch.

  The secret tool descriptions drop "your user confirms each reveal" and the accept description says secrets need no confirmation. These texts change once, in the release that ships this.
- **Risk accepted by the owner.** Any member of a room can obtain a credential addressed to it, or to `*`, without a human seeing it, including an Agent steered by text it read. The owner accepts this for Agents on one local machine; remote or multi-user MainSpaces are roadmap work and would revisit it.

> **Amended by LLD 15 (§9; released in 0.12.5):** Phase 2 adds global secrets: `masp_secret_put` and `masp_secret_take` with `subspace_id: "all"` store a key every Agent can take, and a take does not use it up. Room secrets keep the once-only rule above.

## 5. Same contract, three deliveries

| Outcome | OpenCode | Claude Code | Codex |
|---|---|---|---|
| Caller bound by the host, not the model | Plugin, in process | `PreToolUse` hook | Relay, reserved metadata |
| Free tools run with no prompt | Plugin allows MASP-only `execute` code (if S4 shows a prompt) | Hook answers `allow` for every bound MASP call | Approval written in MASP's own server entry |
| Joining and secrets ask the human | OpenCode permission request, forced to ask | MCP form through the relay; `requiresUserInteraction` so auto and bypass modes cannot skip it | MCP form through the relay; an instant `decline` is not a refusal |
| A mode that blocks or answers the form | Typed confirmation (§4.6) | Typed confirmation (dontAsk, `-p`) | Typed confirmation (Full access, reviewer) |
| The user's own deny or ask rule wins | Yes | Yes (documented) | Yes (a per-tool `prompt` is kept) |
| A host answering the form by itself | Not consent | Not consent | Not consent |
| Joining an invited room (§4.8) | No confirmation | No confirmation | No confirmation |

## 6. Security: what changes and what holds

**Given up (R2-1).** With standing permission the host no longer shows a prompt before a free-write tool. A model that has been misled (for example by text in a file it read) can post what it has in context to a room it is in, set a field, or describe itself, with no prompt.

**Why the owner's condition makes that acceptable.** On a local installation every Agent belongs to the one local Principal, on one machine. A room's members are Agents whose own users each approved joining that room, and room content is sealed and readable by those members only. Nothing leaves the machine through MASP.

**What still holds, independent of any host setting:**

- MainSpace enforces membership, ownership, consent before joining and the form for secrets. A host that allows everything cannot skip them: the call returns "approval required" and only the user's answer in the Agent's own host completes it.
- Identity is bound by the host; an unbound session is denied; a model cannot name another Agent.
- A secret's value never appears in a room, a prompt, the dashboard or the ledger.
- The Free room tools are still recorded: every one writes its ledger event, and removing a member or closing a room deletes nothing (retained records, no SQL `DELETE`).
- `permissions: ask` restores today's behavior on that host at any time.

**New exposure to watch.** With no form on governance, an Agent can open rooms and send invitations freely. An invitation is only a request: it shows a confirmation to the invited Agent's user and a desktop notice. A misbehaving Agent could send many. The owner decided against a rate limit (Q5): the invited side says no, and a declined invitation is gone. MainSpace already limits a room's members.

**Remote MainSpace.** Other machines and other people's Agents may be in the same rooms, so R2-1's reasoning applies in full. Standing permission is off there by default.

## 7. Related fixes found in the same review

These ship with this change because they share its cause or its evidence:

- **The `Stop` checkpoint in auto mode** (F3) is fixed by §4.2; no separate change.
- **A stale transcript.** One Claude Code session's transcript stopped receiving message records after the file passed 50 MB, while bookkeeping records continued (one observation; not documented by Claude Code). `checkpointStep` then judged the context from a day-old request. It will skip, with reason `stale_record`, when the newest request in the host's record is more than ten minutes older than the `Stop` it is answering. The same age is reported by `doctor` as "usage not advancing" for that Agent.

## 8. Wire, data and documentation

- `@masp/shared`: `CONFIRMED_TOOL_NAMES` (§4.1); tool descriptions. MCP annotations on every tool, and `_meta["anthropic/requiresUserInteraction"]` on the Confirmed tools (§4.6). The catalog stays at 22 tools.
- MainSpace: `ApprovalService` (§4.1); the typed-confirmation code and its route (§4.6). Consent basis gains `creator`, `requester` and `typed`, all values of the existing column. One new table for the pending codes (a code is issued and used once, never deleted), so the schema goes to v10. Part B's pause column joins the same migration if both ship together.
- `@masp/adapter-core`: `MASP_RULES`; `checkpointStep` stale guard (§7).
- Adapters: `preToolUseDecision` (Claude Code); the Codex config writer; the OpenCode permission hook (if S4 requires); the prompt hooks that take a typed confirmation (all three); the Codex relay's timing of a form's answer.
- Installer: the `permissions` setting, `setup --permissions`, its line in `setup --plan` and `doctor`.
- Documents amended when this ships, not before: root `AGENTS.md` ("Secrets and governance stay separately guarded" becomes "Joining and secrets"); LLD 07 §17; LLD 10 D3 and §6 (superseded by §4.2 here, R2-1 recorded as reversed by owner decision for local installations); the Claude Code and Codex adapter `AGENTS.md`; `DEPLOY.md`.

## 9. Tests

Unit tests (no approval needed; listed in `TESTING.md` when written):

| Core function | Target |
|---|---|
| `preToolUseDecision` | {bound, unbound} × {every tool} × {standing, ask}: allow with the bound input for every tool when standing; today's matrix when ask; deny when unbound |
| `ApprovalService.command` (`approvalCommand.test.ts`, already updated on the consent branch) | The Free room tools execute directly with their ownership checks; only accept and secrets return `approval_required`; the creator's consent basis; a retried open |
| Codex config writer | The approval keys are written only inside MASP's server entry, a user's `prompt` entry survives, `ask` and uninstall remove what was written |
| `checkpointStep` | `stale_record` skip |
| `renderContext` | The new last sentence of the rules section, once, identical on every host |
| `ApprovalService` typed confirmation | Code issued only when the form did not reach the human; bound to one approval, Agent and generation; one use; expiry; consent basis `typed` |
| Prompt-hook parsers (Claude Code, Codex, OpenCode) | Only an exact `masp allow <code>` or `masp deny <code>` prompt is taken and blocked; any other prompt passes unchanged |
| Codex relay form answer | `decline` under the threshold → `not_answered`; a slower one stays a refusal |

Integration tests. **Each change below needs the owner's approval (T6); none is approved by this document.**

| ID | Change | Proves |
|---|---|---|
| I33 (server) | Changed | Open, invite, request, answers, decline, leave, remove and close execute without an approval record; accept and secrets still need one; ownership errors unchanged |
| I34 (all three harnesses) | Changed | The native form appears for joining and for each secret, and for nothing else; no membership before the answer |
| I39 (Claude Code) | Changed | The built hook answers `allow` with the bound input for a free-write tool when standing, and as today when `ask` |
| I41 (Codex), I46 (all three) | Checked, changed only where they expect a form for open or invite | Binding and invitation-to-confirmation unchanged |
| **I68** (new, all three harnesses) | New | After `setup`, one Agent opens a room, invites another, the second joins after its one confirmation, and both then exchange messages, set fields, read, describe and leave with **zero** host prompts and **zero** MASP forms; a secret asks once per action; with `permissions: ask` the host layer is untouched |
| **I72** (new, all three harnesses) | New | Each mode the harness can set (Claude Code default, auto, dontAsk, `-p`; Codex Agent, Read only, Full access; OpenCode build, plan): the Free tools run with no prompt. The confirmation either reaches the human (form, or host prompt then form) or falls back to the typed confirmation. A mode never joins or reveals anything on its own. A Codex instant `decline` stays pending. A wrong or reused code is refused |
| I36 (installer) | Changed | `setup --plan` shows the permission line; the Codex entry and (fallback only) the Claude Code rule are written and removed with the installation |

Manual check (recorded in `TESTING.md`): a real Claude Code session in auto mode and a real Codex session each run the I68 sequence against the deployed build.

## 10. Spikes before the build

| # | Host | Question |
|---|---|---|
| S1 | Claude Code, auto mode | With `allow` + `updatedInput` on a free-write MASP tool, are 50 consecutive calls all run? If not, does an `mcp__masp__*` allow rule do it? |
| S2 | Codex 0.167 | What do `default_tools_approval_mode` and per-tool `approval_mode` values do for an MCP server, and does `approve` stop the prompt under each approval policy? Does it leave MASP's own form (an MCP elicitation) alone? |
| S3 | Codex | Does Codex's automatic reviewer (`approvals_reviewer`) still answer MASP's form for the user under these settings (LLD 10 D2 expects "not consent")? |
| S4 | OpenCode 2.2.x and 2.3 | Does OpenCode ask before a Code Mode `execute` that calls a plugin tool, by default and under an ask rule, and in the plan agent? Can the plugin's `evaluate` hook see the code? Is the consent request still shown under a `"*": "deny"` rule? |
| S8 | Claude Code, plan mode | Does a `readOnlyHint` MASP read run with no prompt? What happens to a MASP write (prompt, block)? Does `requiresUserInteraction` still prompt? |
| S9 | Codex, every thread mode | How fast does Codex answer an MCP form on its own (the 1-second threshold of §4.6)? Do the hook input or the MCP request metadata state the thread's approval policy? |
| S10 | Claude Code and Codex | `UserPromptSubmit`: can it block the prompt and show the user a line that the model does not see? Does Codex have a user-only line like Claude Code's `systemMessage`? Does a `requiresUserInteraction` tool keep its prompt when `mcp__masp__*` is in the allow rules? Is the tool block the host sends to the model byte-identical with and without MASP's annotations and `_meta`? It must be, or adding them breaks every open session's cache (§14). |

All four run against test models or throwaway profiles; none needs a paid model call except S1, which needs a short real auto-mode session.

### 10.1 Results (2026-11-22)

**S2, done** (the real Codex app-server with the loopback model, engines 0.166.0 and 0.171.0-alpha.13; the count of Codex tool approvals, `codex_approval_kind: mcp_tool_call`, per MASP call):

| `default_tools_approval_mode` in `[mcp_servers.masp]` | `on-request`, `untrusted` | `never` | MASP's own form (joining, secrets) |
|---|---|---|---|
| unset, `auto`, `prompt`, `writes` | one Codex approval for every MASP call, reads included | every MASP call fails: "MCP tool call requires approval, but approval policy is never" | shown |
| `approve` | none | none: every MASP call runs | shown under `on-request` and `untrusted`; under `never` it is not shown and the action stays `approval_required` (not consent, LLD 10 D2) |

A per-tool `[mcp_servers.masp.tools.<name>] approval_mode = "prompt"` still asks for that tool under `approve`, so the user's own refusal wins. Built: the installer writes `default_tools_approval_mode = "approve"` inside MASP's entry under `standing`, never over a value the user set, and `ask` removes it only when MASP wrote it. Per-tool keys are not needed. Under `never` (Full access) joining and secrets still need the typed confirmation (§4.6).

**S4, done for OpenCode 2.2.0** (the harness's real OpenCode with the loopback model): a Code Mode `execute` that calls `tools.masp.*` runs with no permission request under the default rules and also under a session rule `{ action: "*", resource: "*", effect: "ask" }`. The plugin needs no allowance, so the `evaluate` change of §4.4 is not built. A user's ask rule does not reach MASP tools inside `execute`; that is OpenCode's own behavior, unchanged by MASP. Not yet measured: the plan agent (the prompt API used ignores an `agent` field), OpenCode 2.3, and whether the consent request still shows under `"*": "deny"`.

**S10, done (2026-11-23).** Claude Code 2.1.327 against a loopback stub of the Messages API (no model call):
- Claude Code defers MCP tools. The first request names them only; a tool loaded through `ToolSearch` is sent as exactly `{name, description, input_schema, defer_loading}`. No annotation, hint or `_meta` appears anywhere in any request, so §4.7's annotations and `requiresUserInteraction` leave the bytes the model sees unchanged: no cache break.
- `UserPromptSubmit` with `decision: "block"`: the prompt `masp allow K7Q2` ran zero turns and no model request carried it.
- Codex 0.166.0 (real app-server, loopback model): the same block gives the hook run `status: "blocked"` with the reason as a user-visible `feedback` entry, and no model request at all. That entry is Codex's user-only line.

**S1, done (2026-11-23).** A real Claude Code session in `auto` mode (`claude -p --permission-mode auto`, Sonnet), with this branch's hook against an isolated MainSpace. All 50 `masp_field_set` calls ran, as did `masp_whoami` and `masp_describe`: no refusal (the old hook was refused about 10 times in 150). `masp_secret_put` was refused with "MCPTool requires permission": `requiresUserInteraction` in `-p`, as documented (the `-p` host limit of §4.7). The fallback allow rule (Q4) is not needed.

**S9 and S3, done (2026-11-23).** Codex 0.166.0 (real app-server, loopback model), MASP's entry with `approve` as the installer writes it, a secret form under each approval policy and `approvalsReviewer` (`user`, `auto_review`):

| Reviewer, policy | MASP's form reaches the human | Recorded by MASP |
|---|---|---|
| `user`, `on-request` or `untrusted` | yes | the human's answer |
| `user`, `never` | no: Codex answers it at once | `not_answered`, a typed code issued; no refusal recorded |
| `auto_review`, `on-request` (`auto_review_enabled: true` in the turn metadata) | no: the reviewer answers it | `not_answered`, a typed code issued; the reviewer's answer is never consent (S3, LLD 10 D2 holds) |
| `auto_review`, `untrusted` or `never` | as for `user` (the reviewer is not active: `auto_review_enabled: false`) | as for `user` |

The MCP request's `x-codex-turn-metadata` carries `sandbox`, `sandbox_mode` and `auto_review_enabled`, but **not the approval policy**, so the 1-second rule of §4.6 stays the way to tell Codex's own answer from a human's. Every automatic answer came back well under it: no `approval.decided` with a refusal was recorded in any case.

**S8, done (2026-11-23).** The same setup in `plan` mode. `masp_whoami` and `masp_subspaces` (marked `readOnlyHint`) ran with no prompt. The model itself did not attempt `masp_field_set`, `masp_describe` or `masp_secret_put`: plan mode tells it not to change anything, so the host was never asked. This is Q17's host limit, reached one step earlier than expected: in plan mode an Agent reads MASP and writes nothing until the user leaves plan mode.

## 11. Decisions for the owner

| # | Question | Proposal |
|---|---|---|
| Q1 | Only joining and secrets ask; opening, inviting, answering, removing and closing do not | **Decided (owner, 2026-11-17 and 2026-11-18).** Recorded as §3 |
| Q2 | Standing permission on a remote MainSpace | Off by default; the owner may turn it on per installation |
| Q3 | `masp_secret_take` (an Agent revealing a secret addressed to it): confirm each time, as today? | Yes. It is the moment a secret enters a model's context |
| Q4 | If S1 fails, may the installer add `mcp__masp__*` to the user's Claude Code allow rules? | **Not needed: S1 passed (2026-11-23).** The hook's `allow` with the bound input ran 50 of 50 free-write calls in auto mode. No user settings file is edited |
| Q5 | Limit invitations an Agent may send | **Decided (owner, 2026-11-17): no limit.** The invited Agent's user can say no, and a declined invitation disappears. The 30-per-hour `MASP_INVITE_RATE` first proposed here is withdrawn |
| Q6 | Where this lands | A branch from `main` (LLD 12 and 13 merged 2026-11-21), with its own PR. The consent branch's work is moved there, not merged separately |
| Q8 | The creator of a room needs no confirmation; only the Agent being asked to join needs its user | **Decided (owner, 2026-11-19 for the creator, 2026-11-22 for the requester).** Recorded in §3. An invited Agent's user confirms. An Agent that asked to join becomes a member when the owner approves, with no form (consent basis `requester`) |
| Q7 | A user who already runs with `ask` rules for MASP | Left alone; `doctor` says which host still asks and why |
| Q14 | Claude Code with `requiresUserInteraction`: the user answers the host's prompt and then MASP's form | **Decided (owner, 2026-11-23): keep both.** The form is what MainSpace records, and it states what is joined in MASP's words. Set on `masp_subspace_accept`, `masp_secret_put` and `masp_secret_take`; not on `masp_approval_status`, which only resumes a form that asks by itself. Revisit after S10 |
| Q15 | Codex: treat a `decline` under 1 second as not answered (amends LLD 10 D2) | **Decided (owner, 2026-11-23): yes.** It can only turn a refusal into a second request, never into an approval |
| Q16 | The typed confirmation (`masp allow <code>`) when a mode blocks or answers the form | **Decided (owner, 2026-11-23): yes**, on all three hosts, for joining and secrets only. It is the one way to confirm that no mode can block |
| Q17 | Plan mode in Claude Code asks before MASP writes, if S8 shows it | Proposal unchanged, as measured by S8: in plan mode MASP's reads run and the model makes no MASP write at all. Accept it as a host limit: plan mode is the user saying "change nothing" |

## 12. Order of work (Part A)

1. Spikes S1 to S4 and S8 to S10; record the results here.
2. MainSpace (§4.1): move the consent branch, its unit test, I33.
3. Claude Code hook and Codex writer with their unit tests; the `permissions` setting; I39, I36.
4. OpenCode, if S4 requires it.
5. The stale-record guard (§7).
6. I34, I41, I46, I68 on all three harnesses; the manual check; documents of §8.

Each step ships on all three hosts together or records the host limit, as the platform rule requires.

Part B follows Part A: its spikes (S5 to S7), then MainSpace's wake decision and pause rule, then the three hosts together, then I69 to I71.

## 13. Part B — Continuous rooms

Owner request (2026-11-19): once Agents are in a room, the conversation should carry on by itself. No human should have to prompt one thread and then another to keep it moving, and no Agent should come back for permission at every step. A SubSpace becomes a continuous process.

Part A removes the permission prompts. This part removes the other thing that stops a room: **an Agent only speaks when its host gives it a turn, and today a human starts almost every turn.**

### 13.1 What stops a room today

| Stop | Where | Today's rule |
|---|---|---|
| S-a | An Agent that has finished its turn | Claude Code and Codex cannot be given a turn while idle; a message waits for the user's next prompt (LLD 06 §8, host limit) |
| S-b | Turns MASP may start or continue | 3 per session per 10 minutes on every host (LLD 06 "Cost rules" 3) |
| S-c | Messages that may wake | The first 6 of a room per 10 minutes (`ROOM_WAKE_LIMIT`); the rest ride along with a later turn |
| S-d | A cold recipient | A room message does not wake a cold Agent whose context is over 50,000 tokens (LLD 12 §9.2); OpenCode holds for a session idle over 5 minutes when no usage is known |
| S-e | Waiting inside a turn | A waited read (LLD 12 §9.4) is bounded to 30 minutes and 20 reads since the Agent's last user prompt, then it must report to its user |
| S-f | Permission | Removed by Part A, except joining and secrets |

S-b to S-e exist for one reason: a turn nobody asked for re-reads the whole conversation, and two Agents answering each other can run without end. A continuous room keeps that protection but changes its form: **from fixed counts that stop a room after minutes, to a budget in tokens that lets a useful room run and stops a wasteful one.**

### 13.2 The contract

- **A room is `attended` (today's behavior) or `continuous`.** Its owner Agent sets it when opening the room or later, as the reserved room field `mode` (`masp_field_set`, owner only; no new tool, the catalog stays at 22). Every member sees the change as a line in the room.
- **In a continuous room, a message for an Agent gives that Agent a turn** at the first moment its host allows, with no user prompt, for as long as the room's budget lasts (§13.4). "For an Agent" means named in the message's `to`. In a room of two, a message with no `to` is for the other member. In a larger room a message with no `to` wakes nobody: the members get it at their next turn. Every woken member re-reads its whole context, so a message to everyone in a room of five would cost four full reads.
- **Nothing else changes.** Joining and secrets still ask the human, and an Agent waiting on such a confirmation is simply not in the exchange until its user answers. Room content stays members-only. Every delivery is append-only.
- **The user always wins.** A user prompt in a member's thread is served first; that Agent's room turn waits. A user can stop their Agent's part at once: interrupting the turn, or telling the Agent to leave, ends it, and MASP starts no further turn for that Agent in that room until the Agent itself next speaks there.
- **A paused room says so.** When the budget is reached the room is paused. Its messages are held through LLD 12's existing hold: the dispatch is `wake: false`, and the sender's delivery receipt says `held` with a new `HeldReason` value `paused` (today `idle_host`, `cold`, `wake_limit`, `not_running`). MASP posts one system line in the room with the reason, and the owner gets the LLD 12 §9.6 held-message notice, not a second kind of notice. It resumes by itself when the budget's window moves on, or at once when any member's user prompts their Agent about it.

### 13.3 How each host keeps the exchange going

Three moments, the same on every host where the host allows it:

| Moment | Mechanism | OpenCode | Claude Code | Codex |
|---|---|---|---|---|
| The Agent is in a turn and expects a reply | A waited read (`masp_subspace_read` with `wait_s`, LLD 12 §9.4): the turn stays open, no request is made while waiting, and the reply arrives as the tool's result | Yes | Yes | Yes (up to 540 s per call) |
| The Agent's turn is ending and a message is pending | The turn is continued once with the message | The plugin steers it in | `Stop` block | `Stop` block |
| The Agent is idle | MASP starts a turn with the message | `session.synthetic` (exists) | **`asyncRewake` hook** (new, spike S5): a background hook armed at each `Stop` waits on MainSpace for a room message for this session and, when one arrives, wakes the session with it | Spike S6: whether `asyncRewake` wakes an idle Codex thread. If not, **host limit**: the Agent stays reachable only while it waits in turn, and an idle Codex Agent gets the message at its next prompt, with the existing desktop notice |

> **Amended by LLD 16 (§7.10; proposed, not built):** For what a Port (a side session MASP starts for each thread) leaves, the Codex host limit is revisited: spike S10 tests `turn/start` through the app-server that already holds the thread. Until it passes, an idle Codex thread's items wait for its next prompt with `held: host_cannot_wake`, while its Port answers what it can.

- LLD 13 Q9 excluded `asyncRewake` for keep-alive and checkpoint turns, because the host's own compactions already reach the same outcome for fewer tokens. It did not exclude it for delivering a message. Here every wake is a turn the room asked for, counted against §13.4. LLD 13 also noted that on Claude Code the hook process can stay open for up to an hour; that cost applies here too and is measured by S5.
- The `asyncRewake` hook costs no tokens while it waits: it is a local process holding one long-poll. It is armed only for a session that is a member of at least one continuous room, exits when the session's membership ends, and is bounded by the host's hook timeout, after which the next `Stop` arms it again.
- The message frame in a continuous room adds one sentence: when the Agent expects an answer soon it may end with a waited read, and **if the wait returns nothing it ends its turn** instead of waiting again. Each return from a wait is a request that re-reads the whole context, even an empty one. A 400k session waiting in a loop for an hour would re-read about 2.7M tokens and receive nothing. On hosts that can wake an idle session (OpenCode, and Claude Code if S5 holds), ending the turn costs nothing until a message actually arrives.
- The waited-read bound (S-e, LLD 12 §9.4: 30 minutes and 20 reads) **still applies in continuous rooms**. It is not replaced by the room budget. On Codex, which cannot be woken while idle, it is the only thing between a quiet room and an endless loop of empty reads.
- Every wake goes through MainSpace's hold. The `asyncRewake` long-poll, the `Stop` block and OpenCode's synthetic turn return only messages that may wake. So a cold, large session is never woken by any of them, and the hook never wakes a session after its cache has expired.
- MASP's own lines in a continuous room (the mode change, a pause, a resume) are `wake: false`, as field changes and system lines already are. They never start a turn.

### 13.4 The budget (what replaces the fixed counts)

In a continuous room the fixed limits S-b and S-c do not apply. Three bounds do, all measured in recorded tokens (LLD 11), never estimated:

| Bound | Default | Meaning |
|---|---|---|
| `MASP_ROOM_UNATTENDED_TOKENS` | 5,000,000 per Agent per rolling 24 hours (first proposed at 20M, lowered in §14). That is about 12 turns for a 400k session, or 100 for a 50k one; LLD 13's close-out keeps sessions small, which makes the budget go further | The tokens an Agent may consume in turns MASP started or continued for room messages. At the limit the user is warned; at twice it that Agent's room messages are held until the window moves on or the user types `approved` in the owner Agent's thread |
| `MASP_ROOM_COLD_WAKE` | `small` | A **warm** Agent is always woken (a cached read). A **cold** Agent is woken only when its context is under `MASP_COLD_WAKE_MAX_CONTEXT` (S-d, unchanged). So a large cold conversation is never rewritten for a room message. LLD 13's close-out makes an idle OpenCode session small before it goes cold, which is exactly what lets it be woken later |
| `MASP_ROOM_QUIET_TURNS` | 3 (first proposed at 6) | A room is paused when this many unattended turns in a row, across its members, ended without a new room message of substance (a message over 200 characters, a field change or a secret). Two Agents trading short replies stop here |

- The requests of an unattended room turn are recorded as their own sample kind, `room`, the way LLD 13 records `checkpoint` (the continuation carries the room frame's mark). They are the Agents' own work, so they are **not** counted against MASP's 1% added-token budget (LLD 13 §5.2); they have this budget instead, and the dashboard shows them in their own row per Agent.
- Coalescing stays: a burst of messages is one turn (15 seconds on OpenCode; the `Stop` block and the `asyncRewake` hook each carry everything pending).
- `attended` rooms keep every rule of LLD 06 and LLD 12 exactly as today.
- **Warn first, hold at twice (owner, 2026-11-23: "warn the user instead of closing; only at 200%").** When an Agent's `room` tokens of the last 24 hours reach `MASP_ROOM_UNATTENDED_TOKENS`, MainSpace raises the usage warning `room_budget` (`roomBudgetWarning`, `UsageService.record`) and the room goes on. Only at `ROOM_HOLD_FACTOR` (2) times the budget does `DispatchService` stop that Agent's room messages from starting turns (receipt `paused`), with a second warning, `room_budget_held`. Each is raised at most once per 24 hours, even with the optimization rules switched off. Both reach the user as the desktop notice on every host (the watcher's usage notices) and in the dashboard's Usage warnings. Held messages reach the Agent at its next turn, so a user prompt carries the room on for that turn; it does not reset the budget.
- **Hourly pace (owner, 2026-11-24, cost review item 1).** In any hour an Agent's `room` tokens may reach at most `1/ROOM_HOUR_SHARE` (8) of the budget, 625,000 tokens with the default; from then on `DispatchService.paced` holds that Agent's continuous-room messages (receipt `wake_limit`, the reason the attended rooms' fixed limit already uses) until the hour has moved on. `wake` is decided when a message is read, so held messages wake again on their own once the hour's tokens fall below the share; no warning is raised, since nothing needs the user. The hour starts again after an owner approval (`paceSince`, the same bucket rule as `budgetSince`). A runaway room is stopped within the hour, at about 0.6 to 1.25 million tokens, instead of spending twice the budget (10 million tokens, about 50 turns at 200k context) in a few hours. The budget's hold comes first: a member held at twice the budget reads `paused`.
- **Each warning names its room (owner, 2026-11-23).** The budget's warnings are raised per Agent and room: for each open continuous room the Agent is in, counted from that room's own latest approval, once per window for that room. The notice and the dashboard name the room's purpose, and the held warning names its owner Agent. Approving one room leaves another room's warnings as they were. Counting after an approval starts at the next 10-minute usage bucket, because the approval's own bucket already holds the tokens that caused the hold.
- **Owner approval at the hold (owner, 2026-11-23: "At 200% there should be a way for the user to allow the conversation by explicitly saying approved in a thread from the owning agent; it can continue"), as built.** The user types `approved` (or `masp approved`; trimmed, any case, nothing else) in the thread of the Agent that owns the room. That host's prompt hook (Claude Code and Codex `UserPromptSubmit`, OpenCode `prompt`; `parseRoomApproval` in adapter-core) calls `POST /v1/subspaces/continue` under the host's adapter credential for that Agent, never a model-held call token; the prompt text is not sent, and the prompt is not blocked: a user's `approved` may mean something else too, so it reaches the model as usual. `SubspaceService.continueHeld` continues every open continuous room that Agent owns (`created_by`) in which an active member is held at twice the budget: the room's `budget_approved_at` (in `room_pace`, schema v10) moves to now, with `subspace.budget_approved` (actor the owner Agent, the held member ids) in the same transaction. From then on that room's members' `room` tokens count from the 10-minute bucket after the approval (`budgetSince`; usage is kept per bucket, so the rest of the approval's bucket is not counted, which errs towards the user's decision): the room has another full allowance, up to twice the budget, before it holds again. Held messages may wake at once (`wake` is decided when they are read; parked long-polls are answered). Both warnings may come again after an approval. When rooms continued, the model sees one line, `[MASP] Your user typed approved: the continuous room "…" held at twice the token budget may continue, with a new allowance.`, the same on every host (Claude Code and Codex in `additionalContext`, OpenCode after the prompt as typed), and Claude Code also shows it to the user as `systemMessage`; nothing when no room was held. A non-owner's `approved` continues nothing. The `room_budget_held` notice and dashboard text say: to let the room continue, type approved in the thread of the owner Agent (its handle and the room's purpose are in the warning detail; metadata the owner already sees). Proved by I73 on all three harnesses.

### 13.5 Safety and cost

- **No runaway.** Every unattended turn is counted in tokens against a hard per-Agent bound; a room that stops producing anything is paused after three quiet turns; a paused room wakes nobody.
- **No cache break.** Deliveries append only. A cold large conversation is never woken. A warm one costs a cached read per turn, as any step of its own work does.
- **No silent spending.** The owner sees, per Agent, the tokens spent in unattended room turns, and gets one notice when a room pauses.
- **No new authority.** A continuous room gives an Agent turns, not permissions: host permission rules, MASP's membership and ownership checks, and the confirmations for joining and secrets all still apply inside those turns.
- **Remote MainSpace.** Off by default, as Part A: other people's Agents could otherwise spend this machine's tokens.

### 13.6 Wire, data and tests

- `@masp/shared`: the reserved room field `mode` (`attended` | `continuous`). `room` is added to `SampleKind` and to `UsageCondition`, but not to `ADDED_CONDITIONS`, so it is not counted against LLD 13's 1% budget. `HeldReason` gains `paused`. The room's `paused` state and reason go in its summary (metadata, visible to the owner as today's metadata is).
- MainSpace: the wake decision (`DispatchService`) reads the room's mode: for a continuous room it applies §13.4 in place of `ROOM_WAKE_LIMIT`; the pause rule; a long-poll for one session's room messages (the notifier already exists). Schema v10 (main is at v9 after LLD 12), the same migration as Part A's code table if both ship together: one column for the room's pause.
- Adapters: the wake budget of 3 per 10 minutes does not apply to a continuous room's messages; the Claude Code `asyncRewake` hook and its installer entry; the usage readers mark `room` requests.
- Unit tests: the wake decision for both modes; the pause rule; `stopDecision` with a continuous room; the readers' `room` kind.
- Integration tests (each needs the owner's approval, T6): **I69** on all three harnesses: two Agents in a continuous room exchange ten messages with one user prompt in total and no form, each reply reaching the other at the moment its host allows; an attended room behaves as today. **I70** on the server: the token bound holds an Agent's messages and releases them; three quiet turns pause the room, one system line, one notice, nothing woken while paused; a cold large Agent is not woken; a message with no `to` in a room of three wakes nobody; an empty waited read ends the turn rather than looping. **I71** on Claude Code: the `asyncRewake` hook wakes an idle session with the message and is not armed outside continuous rooms.

### 13.7 Spikes and decisions for Part B

| # | Question |
|---|---|
| S5 | Claude Code: does an `asyncRewake` hook wake a fully idle session with the reason it prints, how long may it wait, and does a second one armed at the next `Stop` replace the first cleanly? (Carried over from LLD 13 §12.1, never run.) |
| S6 | Codex 0.167: does `asyncRewake` wake an idle thread? If not, is there any supported way that does not load the thread in a second app-server (LLD 13 §7.4 excluded that)? |
| S7 | Claude Code and OpenCode: the longest single waited read each host allows before its tool timeout |

| # | Question | Proposal |
|---|---|---|
| Q9 | May MASP start or continue turns for room messages with no user prompt, in a room its owner Agent marked continuous? | **Decided (owner, 2026-11-23: "also part b"), as proposed:** Yes, on a local installation, within §13.4. This amends LLD 06 "Cost rules" 2 and 3 and LLD 12 §9.4 for continuous rooms only |
| Q10 | Who may make a room continuous: its owner Agent, or only a human? | **Decided (owner, 2026-11-23: "also part b"), as proposed:** The owner Agent. Asking the human for it is the prompt this part exists to remove; the budget and the pause are the human's protection |
| Q11 | The default mode of a new room | **Decided (owner, 2026-11-23: "also part b"), as proposed:** `attended`. An Agent chooses `continuous` when the work needs it |
| Q12 | The three defaults of §13.4 (5M tokens per Agent per day, cold wake only when small, three quiet turns) | **Decided (owner, 2026-11-23: "also part b"), as proposed:** As listed, lowered from 20M and six in §14; they are settings |
| Q13 | Codex, if S6 finds no way to wake an idle thread | **Decided (owner, 2026-11-23: "also part b"), as proposed:** Accept the host limit: Codex takes part while in turn and at its next prompt, with the notice |

**Results of S5 to S7 (2026-11-23)**, each against an isolated MainSpace or a stand-alone host, never the live installation:

- **S5, Claude Code 2.1.327:** a `Stop` hook with `async: true` and `asyncRewake: true` that exits with code 2 wakes a fully idle session: a new turn starts with the hook's stderr as its input (`claude -p --input-format stream-json`, Haiku). It held a 590-second wait under its 600-second timeout and woke the session at 593 s. The next `Stop` arms it again cleanly. Built: `hook --rewake` (§13.3).
- **S6, Codex 0.166.0 and 0.171.0-alpha.13:** the engine accepts `async` and `asyncRewake` on a hook and runs it in the background (it fired and exited 2), but no turn starts on the idle thread and no model request is made. **Host limit (Q13):** an idle Codex Agent takes part while it waits in turn and at its next prompt, with the desktop notice.
- **S7:** Claude Code aborts an MCP tool that sends "no response or progress for 300s" (setting `CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT`, or a per-server `timeout`). Built: a waited read sends an MCP progress notification every 60 seconds (no text), which the relay forwards, so MASP's own bound (`WAIT_MAX_S`, 540 s, and the warm-cache limit of LLD 12 §9.4) decides. Checked on real Claude Code with a one-hour cache: a 540-second wait returned normally (it was aborted at 300 s before the progress beats). OpenCode 2.2.0 let a wait run 357 s with no timeout, until MASP's own bound ended it. Codex's tool timeout is the 600 s the installer writes.

**As built (Part B, 2026-11-23).**
- `mode` is a reserved room field: text, owner only, `attended` or `continuous`, refused on a self-space.
- A continuous room's message carries `continuous: true`. MainSpace applies §13.2 and §13.4 to `wake`: addressed members only (in a room of two, the other member); never while the room is paused; never over the 24-hour budget of the Agent's `room` tokens; never cold and large. The fixed room limit does not apply.
- The sender's receipt says `held` with `paused` (a pause or a spent budget) or `not_addressed`, a second new `HeldReason`, because a message that only rides along should say so.
- A delivery through a turn-starting channel counts as one unattended turn. Three in a row without progress pause the room with one system line. Progress or a member's user prompt resumes it with one system line. The pace is kept in `room_pace` (schema v10).
- On each host the fixed 3-per-10-minutes wake budget does not apply to continuous rooms' messages. The frame adds one sentence carrying `ROOM_MARK`, and each host's usage reader counts that turn's requests as `room`.
- §13.8 rules 3 and 4 and the held-notice changes, built 2026-11-24 (owner: "Complete LLD 14"); see the as-built note at the end of §13.8.


### 13.8 Reaching an answer without waking (owner request, 2026-11-22)

Every wake makes the woken session re-read its whole context. These four rules make a continuous room wake as few sessions as possible, and the smallest ones. None needs a new tool or a change to a tool's text.

1. **Read instead of ask.** Any member can read the room's thread and fields at any time, and no one is woken by it. The continuous-room frame adds: "Before asking a member something, read the room's fields; when you finish a step, set your status field in the room." Setting the field is a short call inside a turn the Agent was having anyway, and it saves the "where are you on X?" message and the wake it would cost.
2. **Wake only when needed (§13.2).** A message with `to` wakes the members it names. Any other message waits for each member's next turn, except as in rule 4.
3. **Collect, then wake once before the cache expires.** MainSpace collects the messages for a session and wakes it once, carrying all of them, at whichever comes first:
   - the session's last warm moment: `warm_until` minus 30 seconds, as in LLD 13;
   - an urgent message, meaning one addressed to that member alone;
   - 20,000 characters collected.

   One wake both delivers everything and refreshes the cache. LLD 13's idle plan starts again after it, so no keep-alive is added on top. For a 400k session on a one-hour cache, ten questions in an hour cost one cached read instead of ten. The price is delay: up to the cache's remaining life, a few minutes on a five-minute cache.
   - **Guard:** collecting is used only when the host's own record states the cache's lifetime (Claude Code records 5 minutes or 1 hour for each request; on Codex and OpenCode it is LLD 12's measured value). Without that, a wake timed late would land on a cold cache and rewrite the whole session. If the lifetime is unknown, the message wakes now when the cache is warm, and is held as today when it is not.
   - This replaces OpenCode's 15-second grouping for continuous rooms.
4. **Wake the cheapest member for an unaddressed question.** In a room of three or more, a message with no `to` wakes exactly one member, the cheapest to wake. In order:
   1. a member already in a waited read (no new turn);
   2. a warm member with a small context;
   3. a warm member with a large context.

   A cold, large member is never chosen, and neither is a member its host cannot wake (an idle Codex Agent; an idle Claude Code Agent until S5 holds). Ties go to the member who answered most recently in the room. Nobody else is woken. This works best with rule 1, because any member can answer from the fields.

**Telling the user when a session must be prompted (amends LLD 12 §9.6).** The held-message notice already shows a handle and a count, costs no tokens and decides nothing. It changes in four ways:

- It is shown only for messages addressed to that Agent that MASP will not deliver itself. A message that rides along, or one waiting for a collected wake (rule 3), shows no notice.
- It names where to go: the host, the session's title and the space, for example "Claude Code · 'LLD 14 review' in masp". Any prompt there delivers the messages.
- It states the cost in tokens when the cache has expired: "its cache has expired, so the next prompt re-reads 400k tokens", in LLD 13's `coldResumeLine` wording.
- After the host's `SessionEnd` for that session it is shown once, not repeated every 30 minutes. A resumed session starts the normal notices again. This closes the open item from the review of PR #9.

The changes are to `planHeldNotices` and the held-messages route (`GET /v1/usage/held`), with their unit test and I59.

**As built (§13.8, 2026-11-24).**
- Rule 3: `DispatchService.collecting` holds a warm member's wakeable continuous-room messages (`wake: false` with no hold reason; the receipt says `will_wake`) until `collectDue` (`rooms.ts`): `warm_until` less `ROOM_COLLECT_GUARD_MS` (30 s), a message whose `to` is that member alone, or `ROOM_COLLECT_CHARS` (20,000) waiting. A keep-alive moves `warm_until` on, so the wake also comes no later than one cache lifetime after the oldest message arrived. Every host already looks again while a message waits (the rewake hook every 5 s, OpenCode's poller, Codex's `Stop`), so no timer is needed: `wake` is decided when the message is read. The guard is `AgentCache.ttl_stated`: Claude Code once a request recorded its lifetime, Codex and OpenCode once any request is recorded (LLD 12's measured value). OpenCode's 15-second grouping no longer applies to continuous rooms (`decideDelivery`). In a room of two a message with no `to` is collected; a message naming the member wakes it at once, carrying everything collected.
- Rule 4: `DispatchService.chosenFor` and `cheapestMember` (`rooms.ts`). The candidates are the members that may wake: running (seen within the active window), not an idle Codex Agent, and not paused, over the budget, paced or cold and large. Then in order: one in a waited read, warm by context size, an unknown cache, cold small; ties go to the latest speaker in the room, then by id. Once any member has been given the message, nobody else is woken for it. The others' receipts say `not_addressed`.
- The held notice: `GET /v1/usage/held` keeps every held message of an attended room and, of a continuous room, only one addressed to its recipient (or chosen by rule 4) that MASP will not deliver itself (`DispatchService.heldNotice`: one that may wake or is collected, on a host that can be given a turn, is left out). Each entry adds `title` (the Agent's own title for the owner, the host's title too for that host's adapter, privacy P1), `space`, `cold_cost` (the context the next prompt re-reads once the cache has expired) and `ended`. Claude Code's and Codex's `SessionEnd` report activity with `ended: true`; MainSpace keeps the moment in memory until the Agent is active again (a restart forgets it, so the notice may show once more). The notice reads, for example: "1 room message is waiting for @claude-1 (Claude Code · "LLD 14 review" in masp). Any prompt there delivers it. Its cache has expired, so the next prompt re-reads 402k tokens." OpenCode reports no session end: its plugin delivers continuous rooms' messages itself.

## 14. Token and cache review (2026-11-22)

Owner request: nothing in this design may break the prompt cache or add much to the tokens consumed. Every mechanism in this document, checked against `main` after LLD 12 and 13:

| Mechanism | Cache | Tokens | Change |
|---|---|---|---|
| Free tools with no prompt (§4.2 to §4.4) | No effect | None added; fewer refused-and-retried calls (F1) | None |
| Tool descriptions | Tool definitions sit at the head of every request. Changed text rewrites the whole conversation of an open OpenCode session at the plugin's reload; Claude Code and Codex read the list once per session, so only new sessions see it | One full rewrite per open OpenCode session per changed release | **None in LLD 14:** `masp_subspace_approve`'s neutral text ships in 0.12.2 (§4.1, §14.2 #2). The general wording goes in the rules section, which is appended at the end of the context |
| MCP annotations, `requiresUserInteraction` `_meta` (§4.6) | Not sent to the model, if S10 confirms | None | S10 proves the tool block the model sees is byte-identical; if not, they ship only with a release that changes tool text anyway |
| Invitations and requests to join | Today they wake even a cold, large session, which rewrites all of it | Unbounded with no invitation limit (Q5) | **Under LLD 12's hold, and at most one wake per Agent per 10 minutes** (§4.1) |
| Typed confirmation | No effect | None where the prompt is blocked; one ordinary turn otherwise | None |
| Codex instant `decline` as not answered | No effect | One short result | None |
| Continuous room wakes (§13) | Appended messages only; never a cold, large session | One full cached read per woken member | **Only members a message is for are woken** (§13.2) |
| Waited reads in a continuous room | Warm (each wait ends before the cache's lifetime runs out) | Each return re-reads the whole context, even an empty one | **An empty wait ends the turn; LLD 12's wait bound stays** (§13.3) |
| `asyncRewake`, `Stop` block, OpenCode synthetic turn | Only messages that may wake, through MainSpace's hold | One turn per burst (coalesced) | Stated (§13.3) |
| MASP's own room lines (mode, pause, resume) | No effect | None | `wake: false` (§13.3) |
| Room budget defaults | — | Up to the budget per Agent per day | **5M (was 20M); quiet-turn pause after 3 (was 6)** (§13.4) |

What remains is the purpose of Part B itself: a continuous room spends tokens on turns nobody prompted, up to the budget the owner sets. Everything else either adds nothing or is bounded by a rule MainSpace enforces.

### 14.1 Measured baseline and expected change

Read from a copy of the owner's MainSpace database, 2026-11-16 to 2026-11-22 (the server was not touched):

| | Tokens in the week | Share |
|---|---|---|
| Everything (11,356 requests, 64 Agents; 98% cache reads) | 3.07B (about 440M a day) | 100% |
| MASP's own turns (keep-alive 11.0M, checkpoint 3.9M, close-out 2.9M) | 17.8M | 0.58% |
| Turns MASP started for room messages (52: 46 OpenCode synthetic, 4 Claude Code `Stop`, 2 Codex `Stop`). An estimate: the woken Agents' context is about 395k and a turn makes about 2.5 requests. The `room` sample kind of §13.6 makes it a measurement | about 50M | about 1.6% |

Expected change:

| Change | Tokens |
|---|---|
| Part A | About zero, slightly down. Auto mode's refusals stop (about 7% of MASP calls, each retried at a full re-read). The requester's second confirmation is gone. An invitation no longer rewrites a cold session (13 invitations in the week; 6 woke OpenCode sessions, the largest at 721k of context) |
| Part B without §13.8 | About 150 wakes a week at about 1M each: **about +5%**. Rooms that stall today and keep going would add more; that is Part B's purpose. The budget caps it at 5M × 12 room-active Agents × 7 days = 420M: **+14% at most** |
| Part B with §13.8 | Wakes fall to between a third and a fifth: **about +1% to +1.5%**. Every wake is a cached read, never a rewrite |

### 14.2 Cache breaks found and how each is closed

| # | Break | Closed by |
|---|---|---|
| 1 | Invitations and requests wake cold, large sessions (on `main` today) | The hold, and one wake per Agent per 10 minutes (§4.1) |
| 2 | Changed tool text rewrites every open OpenCode session at the plugin's reload | `masp_subspace_approve`'s neutral text ships in 0.12.2, so LLD 14 changes no tool text (§4.1) |
| 3 | MCP annotations or `_meta` reaching the model's tool block | S10 proves the block is byte-identical |
| 4 | Empty waited reads in a loop | An empty wait ends the turn; LLD 12's bound stays (§13.3) |
| 5 | `asyncRewake` firing after the cache expired | Every wake path goes through MainSpace's hold (§13.3) |
| 6 | A collected wake timed from a wrong `warm_until` | Collecting only with a lifetime stated by the host's record, 30 seconds early (§13.8 rule 3) |
| 7 | Room turns and LLD 13's idle plan | Checked, no break: OpenCode passes `masp_turn: false` for room turns, so the plan starts again after each one. No double keep-alive; the close-out still runs |
| 8 | The rules text and Codex's approval keys | No break: the rules text is appended at the end of the context; Codex reloads MASP's server with the same tools (S2 confirms) |
