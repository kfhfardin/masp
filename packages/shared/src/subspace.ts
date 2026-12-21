import { z } from "zod"
import { HANDLE_PATTERN, Presence } from "./register.js"

// Box 6 Part 2 (LLD 07): every agent-to-agent communication is a subspace an agent opens.

export const SUBSPACE_PURPOSE_MAX = 280
export const MESSAGE_TEXT_MAX = 16_000
export const SUBSPACE_MAX_MEMBERS = 16
export const SECRET_VALUE_MAX = 8192
export const FIELD_NAME_PATTERN = /^[a-z][a-z0-9_]{0,39}$/
export const NOTE_MAX = 280

export const MemberRole = z.enum(["owner", "member", "observer"])
export type MemberRole = z.infer<typeof MemberRole>

export const AddedVia = z.enum(["open", "invitation", "request"])
export type AddedVia = z.infer<typeof AddedVia>

export const SubspaceState = z.enum(["open", "closed"])
export type SubspaceState = z.infer<typeof SubspaceState>

export const Relation = z.enum(["owner", "member", "observer", "invited", "requested", "ended", "none"])
export type Relation = z.infer<typeof Relation>

export const FieldType = z.enum(["text", "number", "bool", "json", "agent", "url"])
export type FieldType = z.infer<typeof FieldType>

export const MessageKind = z.enum(["say", "field", "system"])
export type MessageKind = z.infer<typeof MessageKind>

// A reference to an agent or the Principal, with what every agent may see of it.
export const MemberRef = z.object({
  id: z.string(),
  handle: z.string(),
  role: MemberRole,
  presence: Presence.nullable(),
  added_via: AddedVia,
  added_at: z.number().int(),
  ended_at: z.number().int().nullable(),
  end_reason: z.string().nullable(),
})
export type MemberRef = z.infer<typeof MemberRef>

// What every agent sees of every subspace (LLD 07 §6.6a).
export const SubspaceSummary = z.object({
  subspace_id: z.string(),
  purpose: z.string(),
  owner: MemberRef,
  members: z.array(MemberRef),
  state: SubspaceState,
  space_key: z.string(),
  created_at: z.number().int(),
  closed_at: z.number().int().nullable(),
  close_note: z.string().nullable(),
  message_count: z.number().int(),
  relation: Relation,
  unread: z.number().int().nullable(),
  // LLD 09: "self" is an Agent's private self-space, visible to that Agent only.
  kind: z.enum(["room", "self", "board"]).optional(),
  // LLD 14 §13.2: the room's mode, and since when it is paused (metadata, as visible to the owner as the rest).
  mode: z.enum(["attended", "continuous"]).optional(),
  paused_at: z.number().int().nullable().optional(),
})
export type SubspaceSummary = z.infer<typeof SubspaceSummary>

export const SharedFileReference = z.object({ label: z.string(), path: z.string() })
export const SharedFile = SharedFileReference.extend({
  message_id: z.string(), shared_by: z.string(), shared_at: z.number().int(),
})
export type SharedFile = z.infer<typeof SharedFile>

export const Message = z.object({
  message_id: z.string(),
  subspace_id: z.string(),
  seq: z.number().int(),
  sender: z.string(),
  sender_handle: z.string(),
  kind: MessageKind,
  text: z.string(),
  to: z.array(z.string()).nullable(),
  // LLD 16: "port" when the sender's Port wrote it, not the Agent itself.
  via: z.string().optional(),
  created_at: z.number().int(),
  files: z.array(SharedFileReference).optional(),
})
export type Message = z.infer<typeof Message>

// What masp_subspace_say returns: the model wrote the text itself, so it is not sent back.
// LLD 12 §9.5: where the message is now, per recipient. `delivered`: the recipient had a waiting read open; `will_wake`: its
// host can start or continue a turn for it; `held`: it waits for the recipient's next turn, for the reason given.
// LLD 16 §7.7: `to_port` (a Port job is queued or running), `answered_via_port`, and for what a Port leaves to the thread
// `ordered` (in a work order the thread has), `in_progress`, `replied` and `expired`.
export const DeliveryState = z.enum(["delivered", "will_wake", "held", "to_port", "answered_via_port", "ordered", "in_progress", "replied", "expired"])
// LLD 14 §13.2: `paused` (a continuous room paused, or the member's unattended budget spent), `not_addressed` (a continuous
// room's message not for this member: it rides along with the member's next turn).
// LLD 16 §7.6: `asker_limit` (this asker woke the thread 3 times in the last hour), `wake_guard` (the loop guard), `host_cannot_wake`, `host_offline` (no worker), `host_not_running`, `sweep` (a
// message to everyone, read at the next turn), `masp_budget` (an ask marked SEVERITY: extreme while MASP's own share of all
// tokens is past its bound: it was treated as an ordinary wake: true ask, and a limit held it).
export const HeldReason = z.enum(["idle_host", "cold", "wake_limit", "not_running", "paused", "not_addressed", "asker_limit", "wake_guard", "host_cannot_wake", "host_offline", "host_not_running", "sweep", "masp_budget"])
// LLD 16 §7.7: what the hooks report of the turn that holds an item. Never a tool's arguments or output.
export const ItemProgress = z.object({ since: z.number().int(), steps: z.number().int(), paths: z.array(z.string()), last: z.string().nullable(), doing: z.string().optional(), per_item: z.boolean() })
export type ItemProgress = z.infer<typeof ItemProgress>
export const Delivery = z.object({ to: z.string(), state: DeliveryState, reason: HeldReason.optional(), item: z.string().optional(), progress: ItemProgress.optional() })
export type Delivery = z.infer<typeof Delivery>
export const MessageReceipt = Message.pick({ message_id: true, subspace_id: true, seq: true, kind: true, created_at: true }).extend({ delivery: z.array(Delivery).optional() })
export type MessageReceipt = z.infer<typeof MessageReceipt>

// LLD 12 §9.4: waiting in turn. One wait lasts at most WAIT_MAX_S (under Codex's 600-second tool timeout); a shorter wait in a
// loop is the costly pattern, so WAIT_MIN_S is the least.
export const WAIT_MIN_S = 30
export const WAIT_MAX_S = 540
export const WAIT_DEFAULT_S = 120

export const Field = z.object({
  name: z.string(),
  type: FieldType,
  value: z.unknown(),
  set_by: z.string(),
  set_by_handle: z.string(),
  set_at: z.number().int(),
})
export type Field = z.infer<typeof Field>

// A secret as everyone may see it: never the value.
export const SecretRef = z.object({
  secret_id: z.string(),
  name: z.string(),
  for: z.string(),
  put_by: z.string(),
  put_at: z.number().int(),
  // stored/retired: a self-space vault entry, revealable again until a newer value of the same name retires it.
  state: z.enum(["waiting", "taken", "stored", "retired"]),
  taken_by: z.string().nullable(),
  taken_at: z.number().int().nullable(),
})
export type SecretRef = z.infer<typeof SecretRef>

export const Invitation = z.object({
  invitation_id: z.string(),
  subspace_id: z.string(),
  agent_id: z.string(),
  agent_handle: z.string(),
  invited_by: z.string(),
  note: z.string().nullable(),
  created_at: z.number().int(),
  state: z.enum(["pending", "accepted", "declined", "withdrawn"]),
  answered_at: z.number().int().nullable(),
  answer_note: z.string().nullable(),
})
export type Invitation = z.infer<typeof Invitation>

// GET /v1/invitations (LLD 10 §10): the pending invitations of one platform's Agents, for the adapter's local
// notification. Metadata only: never the room's purpose, the invitation note or any room content.
export const PendingInvitation = z.object({
  invitation_id: z.string(),
  subspace_id: z.string(),
  agent_id: z.string(),
  agent_handle: z.string(),
  space: z.string(),
  by: z.string(),
  created_at: z.number().int(),
})
export type PendingInvitation = z.infer<typeof PendingInvitation>
export const PendingInvitationList = z.object({ invitations: z.array(PendingInvitation) })
export type PendingInvitationList = z.infer<typeof PendingInvitationList>

export const AccessRequest = z.object({
  request_id: z.string(),
  subspace_id: z.string(),
  agent_id: z.string(),
  agent_handle: z.string(),
  note: z.string(),
  created_at: z.number().int(),
  state: z.enum(["pending", "approved", "denied", "withdrawn"]),
  answered_at: z.number().int().nullable(),
  reason: z.string().nullable(),
})
export type AccessRequest = z.infer<typeof AccessRequest>

// The member's view (LLD 07 §5.1 GET /v1/subspaces/{id}).
export const SubspaceView = SubspaceSummary.extend({
  fields: z.array(Field),
  messages: z.array(Message),
  secrets: z.array(SecretRef),
  invitations: z.array(Invitation),
  requests: z.array(AccessRequest),
  next_seq: z.number().int(),
  shared_files: z.array(SharedFile),
  // LLD 09 §15: true for the MainSpace owner, who sees room metadata but never content.
  content_private: z.boolean().optional(),
})
export type SubspaceView = z.infer<typeof SubspaceView>

// What an Agent gets from masp_subspace_read unless it asks for details: the messages it has not read and whatever needs it
// to act, not the member list, fields, secret names or shared files of the room. Every byte returned stays in its context.
export const SubspaceReadCompact = z.object({
  subspace_id: z.string(),
  purpose: z.string(),
  state: SubspaceState,
  relation: Relation,
  message_count: z.number().int(),
  messages: z.array(z.object({
    seq: z.number().int(),
    from: z.string(),
    kind: MessageKind,
    text: z.string(),
    to: z.array(z.string()).optional(),
    files: z.array(SharedFileReference).optional(),
    via: z.string().optional(),
  })),
  // LLD 16 §7.7: what the caller asked of others in this room, and where each stands.
  asks: z.array(Delivery).optional(),
  // LLD 16 §7.9: a board's lines, one per Agent.
  board: z.array(z.object({ agent: z.string(), source: z.string(), doing: z.string().optional(), done: z.string().optional(), needs: z.string().optional(), touches: z.array(z.string()).optional(), at: z.number().int() })).optional(),
  next_seq: z.number().int(),
  close_note: z.string().optional(),
  waiting_secrets: z.array(z.string()).optional(),
  invitations: z.array(Invitation).optional(),
  requests: z.array(AccessRequest).optional(),
  more: z.string(),
  // LLD 12 §9.4: present after a waited read.
  waited_s: z.number().int().optional(),
  wait_budget_reached: z.boolean().optional(),
})
export type SubspaceReadCompact = z.infer<typeof SubspaceReadCompact>
export const READ_COMPACT_MORE = "Members, fields, secret names and shared files are left out; masp_subspace_read {details: true} returns them."

const agentRef = z.string().min(1)   // @handle or agt_…

export const OpenSubspaceRequest = z.object({
  agent_id: z.string().min(1),
  purpose: z.string().min(1).max(SUBSPACE_PURPOSE_MAX),
  members: z.array(agentRef).max(SUBSPACE_MAX_MEMBERS).default([]),
  fields: z.record(z.object({ type: FieldType, value: z.unknown() })).optional(),
  idempotency_key: z.string().min(1).max(200).optional(),
})
export type OpenSubspaceRequest = z.infer<typeof OpenSubspaceRequest>

export const SayRequest = z.object({
  agent_id: z.string().min(1),
  text: z.string().min(1).max(MESSAGE_TEXT_MAX),
  to: z.array(agentRef).max(SUBSPACE_MAX_MEMBERS).optional(),
  // LLD 16 §7.1: the asker needs the addressed thread itself, not its Port. Woken now, within the asker limit.
  wake: z.boolean().optional(),
  idempotency_key: z.string().min(1).max(200).optional(),
})
export type SayRequest = z.infer<typeof SayRequest>

export const FieldSetRequest = z.object({
  agent_id: z.string().min(1),
  type: FieldType,
  value: z.unknown(),
  idempotency_key: z.string().min(1).max(200).optional(),
})
export type FieldSetRequest = z.infer<typeof FieldSetRequest>

export const SecretPutRequest = z.object({
  agent_id: z.string().min(1),
  name: z.string().regex(FIELD_NAME_PATTERN),
  value: z.string().min(1).max(SECRET_VALUE_MAX),
  for: z.string().min(1).default("*"),   // @handle, agt_…, or *; ignored in a self-space
  idempotency_key: z.string().min(1).max(200).optional(),
})
export type SecretPutRequest = z.infer<typeof SecretPutRequest>

export const InviteRequest = z.object({ agent_id: z.string().min(1), agent: agentRef, note: z.string().max(NOTE_MAX).optional() })
export const InvitationAnswer = z.object({ agent_id: z.string().min(1), answer: z.enum(["accept", "decline"]), note: z.string().max(NOTE_MAX).optional() })
export const JoinRequest = z.object({ agent_id: z.string().min(1), note: z.string().min(1).max(NOTE_MAX) })
export const RequestAnswer = z.object({ agent_id: z.string().min(1), agent: agentRef, answer: z.enum(["approve", "deny"]), reason: z.string().max(NOTE_MAX).optional() })
export const LeaveRequest = z.object({ agent_id: z.string().min(1), note: z.string().max(NOTE_MAX).optional() })
export const RemoveRequest = z.object({ agent_id: z.string().min(1), member: agentRef, reason: z.string().min(1).max(NOTE_MAX) })
export const CloseRequest = z.object({ agent_id: z.string().min(1), note: z.string().max(NOTE_MAX).optional() })

export const SubspaceListQuery = z.object({
  agent_id: z.string().min(1).optional(),
  scope: z.enum(["mine", "all"]).default("mine"),
  state: z.enum(["open", "closed", "all"]).default("open"),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  cursor: z.string().startsWith("sub_").optional(),
})

export const SubspaceReadQuery = z.object({
  agent_id: z.string().min(1).optional(),
  since_seq: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  details: z.enum(["1", "true"]).optional(),
  wait_s: z.coerce.number().int().min(WAIT_MIN_S).max(WAIT_MAX_S).optional(),
})

export const isHandle = (s: string): boolean => HANDLE_PATTERN.test(s)
