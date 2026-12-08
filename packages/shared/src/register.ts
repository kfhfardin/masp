import { z } from "zod"

// Adding a platform is one value here, one prefix below, and one adapter. The server never branches on it.
export const Platform = z.enum(["opencode", "claude-code", "codex"])
export type Platform = z.infer<typeof Platform>
export const PLATFORMS = Platform.options

// Handle = "@" + prefix + "-" + four hex chars of sha256(host_session_id). Display only.
export const HANDLE_PREFIX: Record<Platform, string> = { opencode: "opencode", "claude-code": "claude", codex: "codex" }

export const Origin = z.enum(["live", "backfill"])
export type Origin = z.infer<typeof Origin>

export const AgentKind = z.enum(["thread", "subagent"])
export type AgentKind = z.infer<typeof AgentKind>

export const Presence = z.enum(["online", "offline"])
export type Presence = z.infer<typeof Presence>

export const ModelRef = z.object({
  providerID: z.string().min(1),
  id: z.string().min(1),
})
export type ModelRef = z.infer<typeof ModelRef>

export const HANDLE_PATTERN = /^@[a-z0-9][a-z0-9-]{2,31}$/

export const RegisterRequest = z.object({
  platform: Platform,
  host_session_id: z.string().min(1).max(128),
  host_parent_session_id: z.string().min(1).max(128).optional(),
  handle: z.string().regex(HANDLE_PATTERN),
  title: z.string().max(256).optional(),
  directory: z.string().min(1).max(1024),
  project_id: z.string().max(128).optional(),
  model: ModelRef.optional(),
  host_version: z.string().min(1).max(64),
  host_created_at: z.number().int().nonnegative(),
  host_updated_at: z.number().int().nonnegative(),
  origin: Origin,
  idempotency_key: z.string().min(1).max(128),
  // LLD 15 §6.1: the version of the tool list the adapter gives this session (TOOLS_CONTRACT); absent from older adapters.
  tools_contract: z.number().int().min(1).max(1000).optional(),
})
export type RegisterRequest = z.infer<typeof RegisterRequest>

export const RegisterCreated = z.object({
  agent_id: z.string().startsWith("agt_"),
  agent_key: z.string().startsWith("mk_"),
  kind: AgentKind,
  parent_agent_id: z.string().startsWith("agt_").nullable(),
  created: z.literal(true),
})
export type RegisterCreated = z.infer<typeof RegisterCreated>

export const RegisterExisting = z.object({
  agent_id: z.string().startsWith("agt_"),
  kind: AgentKind,
  parent_agent_id: z.string().startsWith("agt_").nullable(),
  created: z.literal(false),
})
export type RegisterExisting = z.infer<typeof RegisterExisting>

export const RegisterResponse = z.union([RegisterCreated, RegisterExisting])
export type RegisterResponse = z.infer<typeof RegisterResponse>

// POST /v1/agents/{id}/activity: the session did something at `at`; `title` carries the host's current title
// when it was just set or changed (OpenCode names a session after its first exchange).
export const ActivityRequest = z.object({
  at: z.number().int().nonnegative().optional(),
  title: z.string().max(256).optional(),
  // LLD 09: the host just compacted this session's context.
  compacted: z.boolean().optional(),
  // LLD 12 §9.4: this activity is a new prompt from the user; it resets the Agent's unattended waiting bound.
  prompt: z.boolean().optional(),
  // LLD 14 §13.8: the host ended this session (SessionEnd); its held-message notice is then shown once, until it is active again.
  ended: z.boolean().optional(),
})
export type ActivityRequest = z.infer<typeof ActivityRequest>

export const SUMMARY_MAX = 280
export const TITLE_MAX = 80

// POST /v1/agents/{id}/describe: what an agent says about itself. The title is the Agent's own header for its current
// work (it replaces the host's session title everywhere it is shown); the summary is one line on what it is doing now.
// An empty string clears either.
export const DescribeRequest = z.object({
  handle: z.string().regex(HANDLE_PATTERN).optional(),
  title: z.string().max(TITLE_MAX).optional(),
  summary: z.string().max(SUMMARY_MAX).optional(),
})
export type DescribeRequest = z.infer<typeof DescribeRequest>
