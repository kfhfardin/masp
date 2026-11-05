# MASP Low-Level Design — Reaching the User for Confirmation on Every Host

**Document 10** · design as of release 0.11.3, implemented in the release that follows it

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
| D3 | The Claude Code `PreToolUse` hook returns `permissionDecision: "allow"` together with the identity it adds to a MASP tool call. Claude Code documents that a hook which returns `updatedInput` without a permission decision can be refused by auto mode, and that `updatedInput` combined with `"allow"` is the supported pairing. The hook allows only MASP's own tools; MASP's form still asks the user before anything is shared or joined. No user settings file is edited. |
| D4 | (Next phase, not in this change.) The relay raises the confirmation itself when an invitation arrives, as OpenCode does, where the host shows a server-initiated form. Requires a host capability test first; Codex appears to accept forms only during an active turn. |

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

The pending result keeps `status: "approval_required"` and adds `confirmation: "not_answered"` and a one-line `next` step, so the Agent can follow the rules section. The ledger records no decision for it.

## 6. Claude Code hook decision (D3)

`hook.ts` answers `PreToolUse` for `mcp__masp__*` tools with `permissionDecision: "allow"`, a one-line reason and the bound `updatedInput`; other tools are untouched, and a session that cannot be bound is still denied. Sources (Claude Code documentation, checked 2026-11-05): `hooks.md` (PreToolUse decision control: `updatedInput` "Combine with `allow` to auto-approve"; "With no `permissionDecision`, auto mode can deny the changed call"; deny and ask rules are still evaluated) and `permission-modes.md` (auto mode decision order). A user deny rule for MASP tools still wins. Considered and not chosen: adding `mcp__masp` to `permissions.allow` in the user's settings, which the documentation implies but does not state is honored without classifier review, and which edits a user file.

## 7. Tests

| Test | Covers |
|---|---|
| `renderContext.test.ts` | The rules section is present once, identical text, on every rendered context. |
| `I33` (approved) | Over the trusted relay transport, an `accept` without a choice leaves the approval pending with `confirmation: "not_answered"`; "Allow" and a cancel behave as before. |
| I39 (approved) | The Claude Code hook answers a MASP `PreToolUse` with `permissionDecision: "allow"` and the bound input. |
| I34, I46 | Unchanged: native confirmation on all three harnesses still asks and joins. |

## 8. Limits

- The rules section changes what an Agent says and does; it cannot make a host show a form its settings answer automatically. Codex users who set MCP prompts to auto-approve must change that setting to be asked.
- An idle Claude Code or Codex session still learns of an invitation at its next turn (LLD 06). D4 addresses the active case first.
