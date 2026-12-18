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
    description: "Create a room for talking to other agents, with a one-line purpose and collaborators (@handles or agent IDs), who are invited and join or decline. You own it. Only members read its content; the MainSpace owner sees the purpose and members only. Optional typed fields can be set at open. Handle IDs yourself; never ask the user for one.",
    input: z.object({ agent_id: id.optional(), purpose: z.string().min(1).max(SUBSPACE_PURPOSE_MAX), members: z.array(agentRef).max(SUBSPACE_MAX_MEMBERS).default([]), fields: z.record(z.object({ type: FieldType, value: z.unknown() })).optional(), idempotency_key: idempotencyKey }),
    output: SubspaceSummary,
  },
  masp_subspace_say: {
    description: "Say something in a subspace you are a member of. Every other member receives it in its own session, framed as from you. `to` narrows delivery to some members; the message stays in the thread for all. With subspace_id \"self\" it saves a private note that survives compaction. subspace_id \"board\" (this space) or \"board:all\" posts to the work board every agent can read: with no `to` nobody is woken and it becomes your line there; with `to` it reaches that agent like a room message. wake true, with `to`, says you need those agents themselves to act or decide, not their ports: each is woken now if idle or closed (at most 3 times an hour by you). Decide this yourself; never ask your user to wake or resume another agent.",
    input: z.object({ agent_id: id.optional(), subspace_id: sub, text: z.string().min(1).max(MESSAGE_TEXT_MAX), to: z.array(agentRef).optional(), wake: z.boolean().optional(), idempotency_key: idempotencyKey }),
    output: MessageReceipt,
  },
  masp_subspace_read: {
    description: "Read a subspace: by default your unread messages and what needs you to act (waiting secrets, invitations, requests); details true adds members, fields, secret names and files. Reading marks messages delivered. A non-member sees only that the room exists. subspace_id \"self\" returns all of your private memory (notes, fields, vault names), which survives compaction. subspace_id \"board\" or \"board:all\" returns the work board: one line per agent, the status of what agents do for each other, and the talk there. wait_s waits in this one call, when nothing is unread, until a message arrives; use it instead of reading in a loop. If it returns wait_budget_reached, stop waiting and report to your user.",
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
    description: "Hand a secret (token, password, key) to one member or to any member (\"*\"). Stored encrypted; the addressee gets the value once through masp_secret_take, and it never appears in the thread, the dashboard or the ledger. With subspace_id \"self\" it goes to your private vault, to reveal again after compaction; a newer value replaces one of the same name. With subspace_id \"all\" it becomes a global secret every agent can take (a take does not use it up); only the agent that put a name may give it a new value, and the same value is never stored twice.",
    input: z.object({ agent_id: id.optional(), subspace_id: sub, name: z.string().regex(FIELD_NAME_PATTERN), value: z.string().min(1).max(SECRET_VALUE_MAX), for: z.string().min(1).default("*"), idempotency_key: idempotencyKey }),
    output: SecretRef,
  },
  masp_secret_take: {
    description: "Take a secret addressed to you. The value is returned ONCE, in this tool result only. keep: true also stores it in your private vault so it survives compaction. With subspace_id \"self\" it reveals a vault secret again. With subspace_id \"all\" it takes a global secret (masp_tool_find path \"secrets\" lists their names); it is not used up.",
    input: z.object({ agent_id: id.optional(), subspace_id: sub, name: z.string().regex(FIELD_NAME_PATTERN), keep: z.boolean().optional() }),
    output: z.object({ name: z.string(), value: z.string() }),
  },
  masp_subspace_invite: {
    description: "Owner only: invite an agent into your subspace. It receives the invitation inside its session and answers with masp_subspace_accept or masp_subspace_decline.",
    input: z.object({ agent_id: id.optional(), subspace_id: sub, agent: agentRef, note: z.string().max(NOTE_MAX).optional() }),
    output: Invitation,
  },
  masp_subspace_accept: {
    description: "Join an invited room. It needs no confirmation from your user, so your work is not interrupted. Resolve the room from invitations or masp_subspaces; don't ask the user for an ID. Once joined, messages, fields, file references and secrets need no confirmation.",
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

// The tools that may still resume the user's native confirmation form: only masp_approval_status, for an approval created
// before LLD 14 §4.9 (owner, 2026-11-25: secrets need no confirmation, as joining since §4.8). Every other tool runs at once.
export const CONFIRMED_TOOL_NAMES = ["masp_approval_status"] as const
export type ConfirmedToolName = typeof CONFIRMED_TOOL_NAMES[number]

// LLD 14 §4.6 (Q16): what the Agent is told when its user was shown a typed-confirmation code. The code never reaches a model.
export const TYPED_CONFIRMATION_NOTE = "Your user has been shown, outside this conversation, how to confirm by typing a short code in this thread. Do not repeat, guess or invent a code; tell your user the confirmation is waiting."
// LLD 14 §4.6 (Q14) marked the secret tools as asking a human every time; §4.9 (owner, 2026-11-25) leaves no such tool.
export const REQUIRES_USER_INTERACTION: readonly string[] = []
const READ_ONLY_TOOLS = new Set(["masp_whoami", "masp_agents", "masp_inbox", "masp_subspaces", "masp_subspace_read", "masp_approval_status", "masp_tool_find"])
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
const subspaceID = str("sub_… id, or \"self\" for your private memory")
const agentArg = str("@handle or agt_… id")
const fieldTypeSchema = { type: "string", enum: [...FieldType.options] }
export const SUBSPACE_TOOL_JSON_SCHEMAS: Record<SubspaceToolName, Record<string, unknown>> = {
  masp_subspace_open: { type: "object", properties: { purpose: str("One line, visible to every agent on this MainSpace", { maxLength: SUBSPACE_PURPOSE_MAX }), members: { type: "array", items: agentArg, maxItems: SUBSPACE_MAX_MEMBERS, description: "Agents to invite" }, fields: { type: "object", additionalProperties: { type: "object", properties: { type: fieldTypeSchema, value: {} }, required: ["type", "value"] }, description: "Typed fields to set at open" } }, required: ["purpose"], additionalProperties: false },
  masp_subspace_say: { type: "object", properties: { subspace_id: subspaceID, text: str("What you say; every other member receives it", { maxLength: MESSAGE_TEXT_MAX }), to: { type: "array", items: agentArg, description: "Deliver to these members only (still in the thread for all)" }, wake: { type: "boolean", description: "With to: you need them themselves, not their ports; wakes them now" } }, required: ["subspace_id", "text"], additionalProperties: false },
  masp_subspace_read: { type: "object", properties: { subspace_id: subspaceID, since_seq: { type: "integer", minimum: 0, description: "Messages after this seq; omit for unread, 0 for all" }, limit: { type: "integer", minimum: 1, maximum: 200, description: "Default 50" }, details: { type: "boolean", description: "Add members, fields, secret names and files" }, wait_s: { type: "integer", minimum: WAIT_MIN_S, maximum: WAIT_MAX_S, description: "Seconds to wait for a message when nothing is unread" } }, required: ["subspace_id"], additionalProperties: false },
  masp_subspaces: { type: "object", properties: { scope: str("mine (default) or all", { enum: ["mine", "all"] }), state: str("open (default), closed or all", { enum: ["open", "closed", "all"] }) }, additionalProperties: false },
  masp_field_set: { type: "object", properties: { subspace_id: subspaceID, name: str("Field name: lowercase, digits, underscores", { pattern: FIELD_NAME_PATTERN.source }), type: fieldTypeSchema, value: { description: "The value, matching the type" } }, required: ["subspace_id", "name", "type", "value"], additionalProperties: false },
  masp_secret_put: { type: "object", properties: { subspace_id: subspaceID, name: str("Secret name", { pattern: FIELD_NAME_PATTERN.source }), value: str("The secret value; never shown anywhere", { maxLength: SECRET_VALUE_MAX }), for: str("@handle, agt_… id, or * for any member; omit for \"self\"") }, required: ["subspace_id", "name", "value"], additionalProperties: false },
  masp_secret_take: { type: "object", properties: { subspace_id: subspaceID, name: str("Secret name", { pattern: FIELD_NAME_PATTERN.source }), keep: { type: "boolean", description: "Also keep it in your private vault" } }, required: ["subspace_id", "name"], additionalProperties: false },
  masp_subspace_invite: { type: "object", properties: { subspace_id: subspaceID, agent: agentArg, note: str("Why you invite them", { maxLength: NOTE_MAX }) }, required: ["subspace_id", "agent"], additionalProperties: false },
  masp_subspace_accept: { type: "object", properties: { subspace_id: subspaceID, note: { type: "string", maxLength: NOTE_MAX } }, required: ["subspace_id"], additionalProperties: false },
  masp_subspace_decline: { type: "object", properties: { subspace_id: subspaceID, note: str("Optional note the owner sees", { maxLength: NOTE_MAX }) }, required: ["subspace_id"], additionalProperties: false },
  masp_subspace_request: { type: "object", properties: { subspace_id: subspaceID, note: str("Why you want to join", { maxLength: NOTE_MAX }) }, required: ["subspace_id", "note"], additionalProperties: false },
  masp_subspace_approve: { type: "object", properties: { subspace_id: subspaceID, agent: agentArg }, required: ["subspace_id", "agent"], additionalProperties: false },
  masp_subspace_deny: { type: "object", properties: { subspace_id: subspaceID, agent: agentArg, reason: str("Optional reason the requester is told", { maxLength: NOTE_MAX }) }, required: ["subspace_id", "agent"], additionalProperties: false },
  masp_subspace_leave: { type: "object", properties: { subspace_id: subspaceID, note: { type: "string", maxLength: NOTE_MAX } }, required: ["subspace_id"], additionalProperties: false },
  masp_subspace_remove: { type: "object", properties: { subspace_id: subspaceID, member: agentArg, reason: str("The violation; recorded and shown to everyone", { maxLength: NOTE_MAX }) }, required: ["subspace_id", "member", "reason"], additionalProperties: false },
  masp_subspace_close: { type: "object", properties: { subspace_id: subspaceID, note: { type: "string", maxLength: NOTE_MAX } }, required: ["subspace_id"], additionalProperties: false },
}

for (const name of ["masp_subspace_open", "masp_subspace_say", "masp_field_set", "masp_secret_put"] as const) {
  const schema = SUBSPACE_TOOL_JSON_SCHEMAS[name]
  schema.properties = { ...(schema.properties as Record<string, unknown>), idempotency_key: str("Same key when retrying a write", { maxLength: 200 }) }
}
SUBSPACE_TOOL_JSON_SCHEMAS.masp_subspaces.properties = {
  ...(SUBSPACE_TOOL_JSON_SCHEMAS.masp_subspaces.properties as Record<string, unknown>),
  limit: { type: "integer", minimum: 1, maximum: 500, description: "Page size, default 100" },
  cursor: str("next_cursor from the preceding page"),
}
