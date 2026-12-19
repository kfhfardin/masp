import { z } from "zod"

// Box 6 Part 1 (LLD 06): one message from MainSpace to one Agent, with a lifecycle derived from timestamps.

export const DISPATCH_TEXT_MAX = 4000
export const ACK_NOTE_MAX = 1000
// A model turn the user did not ask for costs a whole request and its output, so only what needs the Agent now starts one.
// Within one room, the first ROOM_WAKE_LIMIT messages in ROOM_WAKE_WINDOW_MS may wake their recipients; later ones wait for
// the recipient's next turn, which bounds agents answering each other without a user.
export const ROOM_WAKE_LIMIT = 6
export const ROOM_WAKE_WINDOW_MS = 10 * 60_000
// LLD 14 Part B (§13): a continuous room. The room field `mode` (owner only) is "attended" (default, the limits above) or
// "continuous": a message for a member gives it a turn at the first moment its host allows, inside these bounds.
export const ROOM_MODE_FIELD = "mode"
export const ROOM_MODES = ["attended", "continuous"] as const
export type RoomMode = typeof ROOM_MODES[number]
export const ROOM_UNATTENDED_TOKENS = 5_000_000          // per Agent per rolling 24 hours, in turns MASP started for room messages
export const ROOM_BUDGET_WINDOW_MS = 24 * 60 * 60_000
// LLD 14 §13.4 (owner, 2026-11-23): at the budget the user is warned and the room goes on; only at this multiple of it does MASP
// stop starting turns for that Agent's room messages, and warn again. Held messages reach the Agent at its next turn.
export const ROOM_HOLD_FACTOR = 2
// LLD 14 §13.4 (owner, 2026-11-24): the hourly pace. In any hour an Agent's continuous rooms may use at most 1/ROOM_HOUR_SHARE of
// the daily budget before their messages stop starting turns for it until the hour has passed (held as `wake_limit`), so a
// runaway room is stopped within the hour instead of running through the whole budget in a few hours.
export const ROOM_HOUR_SHARE = 8
export const ROOM_PACE_WINDOW_MS = 60 * 60_000
export const ROOM_QUIET_TURNS = 3                         // unattended turns in a row without progress pause the room
export const ROOM_SUBSTANCE_CHARS = 200                   // a message longer than this is progress; so is a field change or a secret
// LLD 14 §13.8 rule 3: a warm member's continuous-room messages are collected and wake it once, at its last warm moment
// (warm_until less this guard), on a message addressed to it alone, or when this many characters are waiting.
export const ROOM_COLLECT_CHARS = 20_000
export const ROOM_COLLECT_GUARD_MS = 30_000

// LLD 12 §7.2: an optimization notice is a `system` dispatch with no room whose ref starts with this; it never wakes.
export const OPT_NOTICE_REF = "opt_"
// LLD 15 §6.11: the one-line common-tool notice, a `system` dispatch with no room whose ref starts with this. It never wakes,
// and its text, written whole by MainSpace, reaches the model as it is.
export const TOOL_NOTICE_REF = "tools_"

// LLD 16 §7.8: the one notice a thread gets about its Port (digest, work order, an answer to its own question): a `system`
// dispatch with no room whose ref starts with this. Whether it wakes is the wake rule's decision (§7.6).
export const PORT_NOTICE_REF = "port_"

export const DispatchMode = z.enum(["queue", "steer"])
export type DispatchMode = z.infer<typeof DispatchMode>

export const DispatchState = z.enum(["pending", "delivered", "acknowledged"])
export type DispatchState = z.infer<typeof DispatchState>

// Which host channel put the dispatch in front of the model.
// Box 6 Part 2: what kind of dispatch; a `message` carries a subspace message (ref = msg_… id), an `invitation` or
// `request` a join flow (ref = inv_ / req_ id), `system` a subspace notice. Framed by kind on the adapter side.
export const DispatchKind = z.enum(["owner", "message", "invitation", "request", "system"])
export type DispatchKind = z.infer<typeof DispatchKind>

export const DeliveredVia = z.enum(["opencode.synthetic", "opencode.steer", "claude-code.context", "claude-code.stop", "codex.context", "codex.stop", "claude-code.rewake", "tool.inbox", "tool.ack", "tool.read", "tool.wait", "tool.approval", "port", "port.resume", "port.live", "port.midturn"])
export type DeliveredVia = z.infer<typeof DeliveredVia>

export const Dispatch = z.object({
  dispatch_id: z.string(),
  agent_id: z.string(),
  agent_handle: z.string(),
  sender: z.string(),
  sender_name: z.string(),
  text: z.string(),
  mode: DispatchMode,
  kind: DispatchKind.optional(),
  subspace_id: z.string().nullable().optional(),
  ref: z.string().nullable().optional(),
  subspace: z.object({
    purpose: z.string(), seq: z.number().int().nullable(),
    sender_handle: z.string(), sender_platform: z.string().nullable(), sender_space: z.string().nullable(), sender_via: z.string().optional(),
    members: z.array(z.string()), fields: z.array(z.object({ name: z.string(), value: z.unknown() })),
    secrets_waiting: z.array(z.string()),
  }).optional(),
  state: DispatchState,
  created_at: z.number().int(),
  delivered_at: z.number().int().nullable(),
  delivered_via: z.string().nullable(),
  acknowledged_at: z.number().int().nullable(),
  ack_note: z.string().nullable(),
  // false: deliver with the Agent's next turn, never start or continue a turn for it (room notices, field changes, messages
  // past the room's wake limit). Absent means it may wake.
  wake: z.boolean().optional(),
  // LLD 16 §7.1: the recipient's Port has this dispatch. A host leaves it alone, also where it would otherwise deliver at once.
  port: z.boolean().optional(),
  // LLD 14 §13: a message of a continuous room. MainSpace has already applied that room's rules to `wake`, so a host's own
  // fixed wake budget does not apply to it.
  continuous: z.boolean().optional(),
  // LLD 12 §9.2: on a room message, whether the recipient's cache is warm, when its usage is reported. Present means MainSpace
  // decided `wake` from the cache model, so an adapter's fixed idle rule no longer applies.
  cache: z.enum(["warm", "cold"]).optional(),
})
export type Dispatch = z.infer<typeof Dispatch>

export const CreateDispatchRequest = z.object({
  text: z.string().min(1).max(DISPATCH_TEXT_MAX),
  mode: DispatchMode.default("queue"),
  idempotency_key: z.string().min(1).max(200).optional(),
})
export type CreateDispatchRequest = z.infer<typeof CreateDispatchRequest>

export const DeliveredRequest = z.object({
  agent_id: z.string().min(1),
  via: DeliveredVia,
})
export type DeliveredRequest = z.infer<typeof DeliveredRequest>

export const AckRequest = z.object({
  agent_id: z.string().min(1),
  note: z.string().max(ACK_NOTE_MAX).optional(),
})
export type AckRequest = z.infer<typeof AckRequest>

export const DispatchListResponse = z.object({
  dispatches: z.array(Dispatch),
  next_cursor: z.string().nullable(),
  seq: z.number().int(),
})
export type DispatchListResponse = z.infer<typeof DispatchListResponse>

export function dispatchState(row: { delivered_at: number | null; acknowledged_at: number | null }): DispatchState {
  if (row.acknowledged_at !== null) return "acknowledged"
  if (row.delivered_at !== null) return "delivered"
  return "pending"
}
