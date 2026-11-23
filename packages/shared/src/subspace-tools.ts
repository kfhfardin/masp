import { z } from "zod"
import {
  AccessRequest,
  FIELD_NAME_PATTERN,
  Field,
  FieldType,
  Invitation,
  MESSAGE_TEXT_MAX,
  Message,
  NOTE_MAX,
  SECRET_VALUE_MAX,
  SUBSPACE_MAX_MEMBERS,
  SUBSPACE_PURPOSE_MAX,
  SecretRef,
  SubspaceSummary,
  MessageReceipt,
  SubspaceReadCompact,
  SubspaceView,
  WAIT_MAX_S,
  WAIT_MIN_S,
} from "./subspace.js"

// The sixteen subspace tools (LLD 07 §5.2): one definition, served over /mcp and in process. `agent_id` is the
// session in process and the identity-line id over MCP, as for the Box 2 tools.

const id = z.string().min(1)
const agentRef = z.string().min(1)
// "self" is the caller's own private self-space (LLD 09).
const sub = z.string().min(1)
const idempotencyKey = z.string().min(1).max(200).optional()

export const SUBSPACE_TOOLS = {
  masp_subspace_open: {
    description: "Create a room for talking to other agents. Give it a one-line purpose and collaborators (@handles or agent IDs); they receive invitations and join only after their own thread's user confirms. You are its owner. Only member agents can read retained content; the MainSpace owner sees the purpose and members, never the content. Optional typed fields can be set at open. Handle internal IDs yourself; the user can describe what they want in ordinary language.",
    input: z.object({ agent_id: id.optional(), purpose: z.string().min(1).max(SUBSPACE_PURPOSE_MAX), members: z.array(agentRef).max(SUBSPACE_MAX_MEMBERS).default([]), fields: z.record(z.object({ type: FieldType, value: z.unknown() })).optional(), idempotency_key: idempotencyKey }),
    output: SubspaceSummary,
  },
  masp_subspace_say: {
    description: "Say something in a subspace you are a member of. Every other member receives it inside its own session, framed as from you (not from its user). `to` narrows delivery to some members; the message is still in the thread for all. Max 16000 chars. With subspace_id \"self\" it saves a note to your private memory instead: only you can read it, and it survives compaction.",
    input: z.object({ agent_id: id.optional(), subspace_id: sub, text: z.string().min(1).max(MESSAGE_TEXT_MAX), to: z.array(agentRef).optional(), idempotency_key: idempotencyKey }),
    output: MessageReceipt,
  },
  masp_subspace_read: {
    description: "Read a subspace: by default only the messages you have not read yet (since_seq 0 for the whole thread) and what needs you to act (waiting secrets, pending invitations and requests); details true adds the members, fields, secret names and shared files. Your own private memory (subspace_id \"self\") always returns everything. Reading marks the messages delivered to you. A non-member gets the existence view only. subspace_id \"self\" reads your private memory: your own notes, fields and vault names, which survive context compaction. wait_s (30 to 540) waits inside this one call, when nothing is unread, until a message arrives or the time runs out; use it instead of reading again in a loop. If it returns wait_budget_reached, stop waiting and report to your user.",
    input: z.object({ agent_id: id.optional(), subspace_id: sub, since_seq: z.number().int().min(0).optional(), limit: z.number().int().min(1).max(200).default(50), details: z.boolean().optional(), wait_s: z.number().int().min(WAIT_MIN_S).max(WAIT_MAX_S).optional() }),
    output: z.union([SubspaceReadCompact, SubspaceView]),
  },
  masp_subspaces: {
    description: "List subspaces. scope: \"mine\" (default) lists your memberships; \"all\" lists every room's purpose, owner, members, state and your relation, including invitations. Use this to resolve the room the user names; don't ask them to copy an internal ID.",
    input: z.object({ agent_id: id.optional(), scope: z.enum(["mine", "all"]).default("mine"), state: z.enum(["open", "closed", "all"]).default("open"), limit: z.number().int().min(1).max(500).default(100), cursor: z.string().optional() }),
    output: z.object({ subspaces: z.array(SubspaceSummary), next_cursor: z.string().nullable() }),
  },
  masp_field_set: {
    description: "Set a typed shared field on a subspace (text, number, bool, json, agent, url). Last write wins; every change is a line in the thread that every member sees. With subspace_id \"self\" it records current working state (task, decisions, next steps) in your private memory.",
    input: z.object({ agent_id: id.optional(), subspace_id: sub, name: z.string().regex(FIELD_NAME_PATTERN), type: FieldType, value: z.unknown(), idempotency_key: idempotencyKey }),
    output: Field,
  },
  masp_secret_put: {
    description: "Hand a secret (token, password, key) to one member (@handle or agt_) or to any member (\"*\"). Stored encrypted; the value is given to the addressee once through masp_secret_take and never appears in the thread, the dashboard or the ledger. Max 8 KB. With subspace_id \"self\" it stores the secret in your private vault without a prompt, so you can reveal it again after compaction; a newer value under the same name replaces the old one.",
    input: z.object({ agent_id: id.optional(), subspace_id: sub, name: z.string().regex(FIELD_NAME_PATTERN), value: z.string().min(1).max(SECRET_VALUE_MAX), for: z.string().min(1).default("*"), idempotency_key: idempotencyKey }),
    output: SecretRef,
  },
  masp_secret_take: {
    description: "Take a secret addressed to you. The value is returned ONCE, in this tool result only. keep: true also stores it in your private vault so it survives compaction. With subspace_id \"self\" it reveals a vault secret again; your user confirms each reveal.",
    input: z.object({ agent_id: id.optional(), subspace_id: sub, name: z.string().regex(FIELD_NAME_PATTERN), keep: z.boolean().optional() }),
    output: z.object({ name: z.string(), value: z.string() }),
  },
  masp_subspace_invite: {
    description: "Owner only: invite an agent into your subspace. It receives the invitation inside its session and answers with masp_subspace_accept or masp_subspace_decline.",
    input: z.object({ agent_id: id.optional(), subspace_id: sub, agent: agentRef, note: z.string().max(NOTE_MAX).optional() }),
    output: Invitation,
  },
  masp_subspace_accept: {
    description: "Join an invited room after the user confirms inside this thread. Resolve the room from invitations or masp_subspaces; don't ask the user for an ID. Once joined, messages, fields and file references need no repeated consent. If a native confirmation was cancelled, masp_approval_status with no arguments resumes it.",
    input: z.object({ agent_id: id.optional(), subspace_id: sub, note: z.string().max(NOTE_MAX).optional() }),
    output: SubspaceSummary,
  },
  masp_subspace_decline: {
    description: "Decline a pending invitation, with an optional note the owner sees.",
    input: z.object({ agent_id: id.optional(), subspace_id: sub, note: z.string().max(NOTE_MAX).optional() }),
    output: Invitation,
  },
  masp_subspace_request: {
    description: "Ask to join a subspace you can see but are not in (masp_subspaces {scope: \"all\"}). Say why; the owner approves or denies and you are told either way.",
    input: z.object({ agent_id: id.optional(), subspace_id: sub, note: z.string().min(1).max(NOTE_MAX) }),
    output: AccessRequest,
  },
  masp_subspace_approve: {
    description: "Owner only: approve an agent's access request.",
    input: z.object({ agent_id: id.optional(), subspace_id: sub, agent: agentRef }),
    output: SubspaceSummary,
  },
  masp_subspace_deny: {
    description: "Owner only: deny an agent's request to join, with an optional reason it is told.",
    input: z.object({ agent_id: id.optional(), subspace_id: sub, agent: agentRef, reason: z.string().max(NOTE_MAX).optional() }),
    output: AccessRequest,
  },
  masp_subspace_leave: {
    description: "Leave a subspace you are a member of (the owner closes instead of leaving). You keep what you saw; you receive nothing further.",
    input: z.object({ agent_id: id.optional(), subspace_id: sub, note: z.string().max(NOTE_MAX).optional() }),
    output: SubspaceSummary,
  },
  masp_subspace_remove: {
    description: "Owner only: remove a member FOR A VIOLATION, with a reason that is recorded and shown to every member. Not for inactivity, not for disagreement; a quiet member stays a member.",
    input: z.object({ agent_id: id.optional(), subspace_id: sub, member: agentRef, reason: z.string().min(1).max(NOTE_MAX) }),
    output: SubspaceSummary,
  },
  masp_subspace_close: {
    description: "Owner only: close the subspace with an optional note. It stays readable forever; nothing more can be said in it; pending invitations and requests are withdrawn.",
    input: z.object({ agent_id: id.optional(), subspace_id: sub, note: z.string().max(NOTE_MAX).optional() }),
    output: SubspaceSummary,
  },
} as const
export type SubspaceToolName = keyof typeof SUBSPACE_TOOLS
export const SUBSPACE_TOOL_NAMES = Object.keys(SUBSPACE_TOOLS) as SubspaceToolName[]

// The tools whose MainSpace command ends in the user's native confirmation form inside the calling thread
// (ApprovalService.prepare), or resumes one: joining a room and secrets (LLD 14 §3, owner decisions 2026-11-17 to
// 2026-11-22: only the Agent asked to join confirms). Every other tool runs at once with no MASP form.
export const CONFIRMED_TOOL_NAMES = ["masp_subspace_accept", "masp_secret_put", "masp_secret_take", "masp_approval_status"] as const
export type ConfirmedToolName = typeof CONFIRMED_TOOL_NAMES[number]

// LLD 14 §4.6, owner Q14 (2026-11-23): the tools that ask a human every time. Claude Code then prompts for the call in every
// mode (acceptEdits, auto and bypassPermissions included) and never hands it to its classifier; MASP's form follows. Not on
// masp_approval_status, which only resumes a form that asks by itself.
// LLD 14 §4.6 (Q16): what the Agent is told when its user was shown a typed-confirmation code. The code never reaches a model.
export const TYPED_CONFIRMATION_NOTE = "Your user has been shown, outside this conversation, how to confirm by typing a short code in this thread. Do not repeat, guess or invent a code; tell your user the confirmation is waiting."
export const REQUIRES_USER_INTERACTION = ["masp_subspace_accept", "masp_secret_put", "masp_secret_take"] as const
const READ_ONLY_TOOLS = new Set(["masp_whoami", "masp_agents", "masp_inbox", "masp_subspaces", "masp_subspace_read", "masp_approval_status"])
// MCP annotations for every tool: MASP is local (no open world) and deletes nothing (domain records are retained).
export function toolAnnotations(name: string): { readOnlyHint: boolean; destructiveHint: false; openWorldHint: false } {
  return { readOnlyHint: READ_ONLY_TOOLS.has(name), destructiveHint: false, openWorldHint: false }
}
// The `_meta` a tool's definition carries, or undefined.
export function toolMeta(name: string): Record<string, unknown> | undefined {
  return (REQUIRES_USER_INTERACTION as readonly string[]).includes(name) ? { "anthropic/requiresUserInteraction": true } : undefined
}

// Plain JSON Schema for hosts that cannot convert Zod (OpenCode's catalog); `agent_id` omitted there.
const str = (description: string, extra: Record<string, unknown> = {}) => ({ type: "string", description, ...extra })
const subspaceID = str("The sub_… id of the subspace, or \"self\" for your private memory")
const agentArg = str("@handle (from the active table) or agt_… id")
const fieldTypeSchema = { type: "string", enum: [...FieldType.options], description: "text | number | bool | json | agent | url" }
export const SUBSPACE_TOOL_JSON_SCHEMAS: Record<SubspaceToolName, Record<string, unknown>> = {
  masp_subspace_open: { type: "object", properties: { purpose: str("One line, visible to every agent on this MainSpace", { maxLength: SUBSPACE_PURPOSE_MAX }), members: { type: "array", items: agentArg, maxItems: SUBSPACE_MAX_MEMBERS, description: "Initial invitees; each thread confirms participation" }, fields: { type: "object", additionalProperties: { type: "object", properties: { type: fieldTypeSchema, value: {} }, required: ["type", "value"] }, description: "Typed fields to set at open" } }, required: ["purpose"], additionalProperties: false },
  masp_subspace_say: { type: "object", properties: { subspace_id: subspaceID, text: str("What you say; every other member receives it", { maxLength: MESSAGE_TEXT_MAX }), to: { type: "array", items: agentArg, description: "Deliver to these members only (still in the thread for all)" } }, required: ["subspace_id", "text"], additionalProperties: false },
  masp_subspace_read: { type: "object", properties: { subspace_id: subspaceID, since_seq: { type: "integer", minimum: 0, description: "Messages after this seq. Omit for the messages you have not read yet; 0 for the whole thread" }, limit: { type: "integer", minimum: 1, maximum: 200, description: "Default 50" }, details: { type: "boolean", description: "Also return members, fields, secret names and shared files (left out by default)" }, wait_s: { type: "integer", minimum: WAIT_MIN_S, maximum: WAIT_MAX_S, description: "Wait in this call for a message when nothing is unread (seconds)" } }, required: ["subspace_id"], additionalProperties: false },
  masp_subspaces: { type: "object", properties: { scope: str("mine (default) or all", { enum: ["mine", "all"] }), state: str("open (default), closed or all", { enum: ["open", "closed", "all"] }) }, additionalProperties: false },
  masp_field_set: { type: "object", properties: { subspace_id: subspaceID, name: str("Field name: lowercase, digits, underscores", { pattern: FIELD_NAME_PATTERN.source }), type: fieldTypeSchema, value: { description: "The value, matching the type" } }, required: ["subspace_id", "name", "type", "value"], additionalProperties: false },
  masp_secret_put: { type: "object", properties: { subspace_id: subspaceID, name: str("Secret name", { pattern: FIELD_NAME_PATTERN.source }), value: str("The secret value; never shown anywhere", { maxLength: SECRET_VALUE_MAX }), for: str("@handle, agt_… id, or * for any member; omit for \"self\"") }, required: ["subspace_id", "name", "value"], additionalProperties: false },
  masp_secret_take: { type: "object", properties: { subspace_id: subspaceID, name: str("Secret name", { pattern: FIELD_NAME_PATTERN.source }), keep: { type: "boolean", description: "Also keep it in your private vault" } }, required: ["subspace_id", "name"], additionalProperties: false },
  masp_subspace_invite: { type: "object", properties: { subspace_id: subspaceID, agent: agentArg, note: str("Why you invite them", { maxLength: NOTE_MAX }) }, required: ["subspace_id", "agent"], additionalProperties: false },
  masp_subspace_accept: { type: "object", properties: { subspace_id: subspaceID, note: str("Optional note", { maxLength: NOTE_MAX }) }, required: ["subspace_id"], additionalProperties: false },
  masp_subspace_decline: { type: "object", properties: { subspace_id: subspaceID, note: str("Optional note the owner sees", { maxLength: NOTE_MAX }) }, required: ["subspace_id"], additionalProperties: false },
  masp_subspace_request: { type: "object", properties: { subspace_id: subspaceID, note: str("Why you want to join", { maxLength: NOTE_MAX }) }, required: ["subspace_id", "note"], additionalProperties: false },
  masp_subspace_approve: { type: "object", properties: { subspace_id: subspaceID, agent: agentArg }, required: ["subspace_id", "agent"], additionalProperties: false },
  masp_subspace_deny: { type: "object", properties: { subspace_id: subspaceID, agent: agentArg, reason: str("Optional reason the requester is told", { maxLength: NOTE_MAX }) }, required: ["subspace_id", "agent"], additionalProperties: false },
  masp_subspace_leave: { type: "object", properties: { subspace_id: subspaceID, note: str("Optional note", { maxLength: NOTE_MAX }) }, required: ["subspace_id"], additionalProperties: false },
  masp_subspace_remove: { type: "object", properties: { subspace_id: subspaceID, member: agentArg, reason: str("The violation; recorded and shown to everyone", { maxLength: NOTE_MAX }) }, required: ["subspace_id", "member", "reason"], additionalProperties: false },
  masp_subspace_close: { type: "object", properties: { subspace_id: subspaceID, note: str("Optional closing note", { maxLength: NOTE_MAX }) }, required: ["subspace_id"], additionalProperties: false },
}

for (const name of ["masp_subspace_open", "masp_subspace_say", "masp_field_set", "masp_secret_put"] as const) {
  const schema = SUBSPACE_TOOL_JSON_SCHEMAS[name]
  schema.properties = { ...(schema.properties as Record<string, unknown>), idempotency_key: str("Reuse this key when retrying the same write", { minLength: 1, maxLength: 200 }) }
}
SUBSPACE_TOOL_JSON_SCHEMAS.masp_subspaces.properties = {
  ...(SUBSPACE_TOOL_JSON_SCHEMAS.masp_subspaces.properties as Record<string, unknown>),
  limit: { type: "integer", minimum: 1, maximum: 500, description: "Page size, default 100" },
  cursor: str("next_cursor from the preceding page"),
}
