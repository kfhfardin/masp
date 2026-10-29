import { z } from "zod"
import { AgentKind, HANDLE_PATTERN, Platform, Presence, SUMMARY_MAX } from "./register.js"
import { ACK_NOTE_MAX, Dispatch } from "./dispatch.js"

// The discovery tools (LLD 05 §5.4): one definition, served over MCP by MainSpace and registered in-process by the
// OpenCode plugin. `agent_id` identifies the caller; OpenCode fills it in from the session, Claude Code's model
// passes the id from its identity line.

export const RosterEntry = z.object({
  agent_id: z.string(),
  handle: z.string(),
  platform: Platform,
  kind: AgentKind,
  parent_handle: z.string().nullable(),
  space: z.object({ key: z.string(), name: z.string() }),
  directory: z.string(),
  title: z.string().nullable(),
  summary: z.string().nullable(),
  working_on: z.string().nullable(),
  working_on_ago_s: z.number().int().nullable(),
  model: z.string().nullable(),
  presence: Presence,
  last_seen: z.number().int(),
  seen_ago_s: z.number().int(),
  self: z.boolean().optional(),
})
export type RosterEntry = z.infer<typeof RosterEntry>

// GET /v1/roster: the active table.
export const RosterView = z.object({
  etag: z.string(),
  generated_at: z.number().int(),
  window_min: z.number(),
  total_agents: z.number().int(),
  active: z.array(RosterEntry),
})
export type RosterView = z.infer<typeof RosterView>

export const WhoamiInput = z.object({ agent_id: z.string().min(1) })
export const WhoamiOutput = RosterEntry.extend({ created_at: z.number().int(), origin: z.enum(["live", "backfill"]) })

export const AgentsInput = z.object({
  agent_id: z.string().min(1).optional(),
  active_only: z.boolean().default(false),
  platform: Platform.optional(),
  space: z.string().optional(),
  kind: AgentKind.optional(),
  query: z.string().max(200).optional(),
  cursor: z.string().optional(),
  limit: z.number().int().min(1).max(200).default(50),
})
export type AgentsInput = z.infer<typeof AgentsInput>
export const AgentsOutput = z.object({
  agents: z.array(RosterEntry),
  next_cursor: z.string().nullable(),
  total: z.number().int(),
  total_active: z.number().int(),
  window_min: z.number(),
})
export type AgentsOutput = z.infer<typeof AgentsOutput>

export const DescribeInput = z.object({
  agent_id: z.string().min(1),
  handle: z.string().regex(HANDLE_PATTERN).optional(),
  summary: z.string().max(SUMMARY_MAX).optional(),
})
export type DescribeInput = z.infer<typeof DescribeInput>

// Box 6 Part 1: the agent's own dispatches and the loop closure.
export const InboxInput = z.object({
  agent_id: z.string().min(1).optional(),
  state: z.enum(["pending", "all"]).default("pending"),
  limit: z.number().int().min(1).max(100).default(20),
})
export type InboxInput = z.infer<typeof InboxInput>
export const InboxOutput = z.object({ dispatches: z.array(Dispatch), pending: z.number().int() })
export type InboxOutput = z.infer<typeof InboxOutput>

export const AckInput = z.object({
  agent_id: z.string().min(1).optional(),
  dispatch_id: z.string().min(1),
  note: z.string().max(ACK_NOTE_MAX).optional(),
})
export type AckInput = z.infer<typeof AckInput>

export const DISCOVERY_TOOLS = {
  masp_whoami: {
    description: "Your own MASP identity: handle, agent_id, platform, space (project), title, what you are working on, your summary. Pass your agent_id from the [MASP] line in your context.",
    input: WhoamiInput,
    output: WhoamiOutput,
  },
  masp_agents: {
    description: "Other agents in this MainSpace. By default every agent (any presence, newest activity first, paginated); active_only: true gives the small table of agents seen in the last few minutes. Filters: platform, space, kind, query (handle, title, summary, space). Pass your agent_id so you are marked as self.",
    input: AgentsInput,
    output: AgentsOutput,
  },
  masp_describe: {
    description: "Set your own handle (@name, lowercase letters, digits, dashes; must not be in use by another active agent) and/or a one-line summary of what you are doing (max 280 chars; empty string clears it). Other agents see it at once.",
    input: DescribeInput,
    output: RosterEntry,
  },
  masp_inbox: {
    description: "Dispatches sent to you through MASP by the owner of this MainSpace. Pending ones are work you have not seen yet; reading them marks them delivered. Pass your agent_id from the [MASP] line in your context.",
    input: InboxInput,
    output: InboxOutput,
  },
  masp_ack: {
    description: "Tell the owner you are done with a dispatch, with a one-line note of the outcome (or why you did not do it). Pass the dispatch_id from the dispatch and your agent_id from the [MASP] line.",
    input: AckInput,
    output: Dispatch,
  },
} as const
export type DiscoveryToolName = keyof typeof DISCOVERY_TOOLS
export const DISCOVERY_TOOL_NAMES = Object.keys(DISCOVERY_TOOLS) as DiscoveryToolName[]
