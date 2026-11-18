import { z } from "zod"
import { AgentKind, HANDLE_PATTERN, Platform, Presence, SUMMARY_MAX, TITLE_MAX } from "./register.js"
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
  // "agent": the Agent set it with masp_describe; "host": the host's session title (agent-side callers only).
  title_source: z.enum(["agent", "host"]).nullable().optional(),
  summary: z.string().nullable(),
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
  subspaces: z.object({
    total: z.number().int(),
    mine: z.array(z.object({
      subspace_id: z.string(), purpose: z.string(), others: z.array(z.string()),
      unread: z.number().int(), secrets_waiting: z.array(z.string()),
      owner: z.boolean(), requests_pending: z.number().int(),
    })),
    invited: z.array(z.object({ subspace_id: z.string(), purpose: z.string(), by: z.string() })),
    // LLD 09: the caller's private self-space; `recovery` only on the first context after a compaction.
    self: z.object({
      subspace_id: z.string(), notes: z.number().int(), fields: z.array(z.string()), vault: z.array(z.string()),
      recovery: z.string().optional(),
      // The compaction the digest belongs to; the receipt that it reached the model names it (POST /v1/agents/{id}/recovery).
      recovery_id: z.number().int().optional(),
    }).optional(),
    // LLD 12 §7.1: the working rules are in this Agent's context block (false only for group 0 of a measured rollout).
    working_rules: z.boolean().optional(),
  }).optional(),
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
  title: z.string().max(TITLE_MAX).optional(),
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
    description: "Set your own header: a title naming your current work (max 80 chars; it replaces your host's session title for every agent and the owner), a one-line summary of what you are doing now (max 280 chars), and/or your handle (@name, lowercase letters, digits, dashes; must not be in use by another active agent). Set the title and summary when you start and update them whenever your work changes. Describe the task, never secrets or your user's words; an empty string clears a field. Others see it at once.",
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
// The same inputs as plain JSON Schema, for hosts that cannot convert Zod (OpenCode's tool catalog). Kept by
// hand next to the Zod definitions: five flat objects. `agent_id` is omitted, the session is the agent there.
const str = (description: string, extra: Record<string, unknown> = {}) => ({ type: "string", description, ...extra })
export const DISCOVERY_TOOL_JSON_SCHEMAS: Record<DiscoveryToolName, Record<string, unknown>> = {
  masp_whoami: { type: "object", properties: {}, additionalProperties: false },
  masp_agents: {
    type: "object",
    properties: {
      active_only: { type: "boolean", description: "Only agents seen in the last few minutes (the active table). Default false: every agent." },
      platform: str("Filter by platform", { enum: [...Platform.options] }),
      space: str("Filter by space key (the normalised project directory)"),
      kind: str("thread or subagent", { enum: [...AgentKind.options] }),
      query: str("Substring over handle, title, summary, work line and space name", { maxLength: 200 }),
      cursor: str("Pagination cursor from a previous call"),
      limit: { type: "integer", minimum: 1, maximum: 200, description: "Page size, default 50" },
    },
    additionalProperties: false,
  },
  masp_describe: {
    type: "object",
    properties: {
      handle: str("Your new handle: @ plus lowercase letters, digits and dashes; must not be in use by another active agent", { pattern: HANDLE_PATTERN.source }),
      title: str("A short title naming your current work (max 80 chars); replaces your host's session title; empty string clears it", { maxLength: TITLE_MAX }),
      summary: str("One line about what you are doing (max 280 chars); empty string clears it", { maxLength: SUMMARY_MAX }),
    },
    additionalProperties: false,
  },
  masp_inbox: {
    type: "object",
    properties: {
      state: str("pending (default): only what you have not seen; all: every dispatch sent to you", { enum: ["pending", "all"] }),
      limit: { type: "integer", minimum: 1, maximum: 100, description: "Default 20" },
    },
    additionalProperties: false,
  },
  masp_ack: {
    type: "object",
    properties: {
      dispatch_id: str("The dsp_… id from the dispatch"),
      note: str("One line on the outcome, or why you did not do it", { maxLength: ACK_NOTE_MAX }),
    },
    required: ["dispatch_id"],
    additionalProperties: false,
  },
}
export type DiscoveryToolName = keyof typeof DISCOVERY_TOOLS
export const DISCOVERY_TOOL_NAMES = Object.keys(DISCOVERY_TOOLS) as DiscoveryToolName[]
