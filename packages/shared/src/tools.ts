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
    // LLD 15 §6.5: the common tools this Agent has (at most ten names, the most used in its space), for a session given the
    // three tools. Absent: the session has the older tool list, and its block says nothing about common tools.
    common_tools: z.object({ names: z.array(z.string()), more: z.number().int(), categories: z.number().int() }).optional(),
    // LLD 16 §7.9, §12: this MainSpace has the Port and the board; the block then names the board once and says what a
    // reply via port is. Fixed per MainSpace, so the block never changes for it.
    ports: z.boolean().optional(),
    // LLD 16 §19: this Agent's mark for what MASP hands into a running turn. Present when hand-ins are on; the block then
    // says what a hand-in looks like. Fixed per Agent, so the block never changes for it.
    midturn_mark: z.string().optional(),
    // LLD 17 §6.3 and §8.4: what a new context is told of the registry of rules and skills, for a session whose
    // masp_tool_find takes `task`: the rules that apply to everything (within the start budget) with how many more there
    // are, the top of the skill tree, and at most eight skill lines. Read when a context starts, never refreshed in it.
    registry: z.object({
      rules: z.array(z.object({ path: z.string(), title: z.string(), text: z.string() })),
      more_rules: z.number().int(),
      skills: z.number().int(),
      ideas: z.array(z.string()),
      more_ideas: z.number().int(),
      lines: z.array(z.object({ path: z.string(), line: z.string() })),
      more_lines: z.number().int(),
      resume: z.array(z.object({ path: z.string(), line: z.string() })).optional(),
    }).optional(),
  }).optional(),
})
export type RosterView = z.infer<typeof RosterView>

export const WhoamiInput = z.object({ agent_id: z.string().min(1) })
export const WhoamiOutput = RosterEntry.extend({ created_at: z.number().int(), origin: z.enum(["live", "backfill"]) })

export const AGENTS_PAGE = 20
export const AgentsInput = z.object({
  agent_id: z.string().min(1).optional(),
  active_only: z.boolean().default(false),
  platform: Platform.optional(),
  space: z.string().optional(),
  kind: AgentKind.optional(),
  query: z.string().max(200).optional(),
  cursor: z.string().optional(),
  limit: z.number().int().min(1).max(200).default(AGENTS_PAGE),
})
export type AgentsInput = z.infer<typeof AgentsInput>
// A masp_agents row: the roster entry without the full directory path (the space names it) and the absolute last_seen
// (seen_ago_s says it). Every byte of a tool result stays in the conversation and is read back on every later request.
export const DirectoryEntry = RosterEntry.omit({ directory: true, last_seen: true })
export type DirectoryEntry = z.infer<typeof DirectoryEntry>
export const AgentsOutput = z.object({
  agents: z.array(DirectoryEntry),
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
    description: "Other agents in this MainSpace, newest activity first, paginated; active_only: true lists only those seen in the last few minutes. Filters: platform, space, kind, query (handle, title, summary, space). Pass your agent_id so you are marked as self.",
    input: AgentsInput,
    output: AgentsOutput,
  },
  masp_describe: {
    description: "Set your own header, which other agents and the owner see at once: a title naming your current task (it replaces your host's session title), a one-line summary of what you are doing, and/or your handle. Set them when a task starts and when it changes. Describe the work, never secrets or your user's words; an empty string clears a field.",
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
      active_only: { type: "boolean", description: "Only agents seen in the last few minutes" },
      platform: { type: "string", enum: [...Platform.options] },
      space: str("Space key"),
      kind: { type: "string", enum: [...AgentKind.options] },
      query: str("Text in handle, title, summary or space", { maxLength: 200 }),
      cursor: str("next_cursor of the previous page"),
      limit: { type: "integer", minimum: 1, maximum: 200, description: `Page size, default ${AGENTS_PAGE}` },
    },
    additionalProperties: false,
  },
  masp_describe: {
    type: "object",
    properties: {
      handle: str("@name, not in use by another active agent", { pattern: HANDLE_PATTERN.source }),
      title: str("A few words naming your current task", { maxLength: TITLE_MAX }),
      summary: str("One line on what you are doing", { maxLength: SUMMARY_MAX }),
    },
    additionalProperties: false,
  },
  masp_inbox: {
    type: "object",
    properties: {
      state: str("pending (default): unseen only; all: every dispatch", { enum: ["pending", "all"] }),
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
