import { z } from "zod"
import { AgentKind, ModelRef, Origin, Platform, Presence } from "./register.js"

// What GET /v1/agents and GET /v1/agents/{id} return. Never includes the key or its hash.
export const AgentPublic = z.object({
  agent_id: z.string(),
  principal_id: z.string(),
  platform: Platform,
  kind: AgentKind,
  parent_agent_id: z.string().nullable(),
  host_session_id: z.string(),
  host_parent_session_id: z.string().nullable(),
  handle: z.string(),
  title: z.string().nullable(),
  // "agent": set by the Agent with masp_describe; "host": the host's session title (agent-side callers only).
  title_source: z.enum(["agent", "host"]).nullable().optional(),
  directory: z.string(),
  project_id: z.string().nullable(),
  model: ModelRef.nullable(),
  host_version: z.string(),
  origin: Origin,
  presence: Presence,
  created_at: z.number().int(),
  host_created_at: z.number().int(),
  host_updated_at: z.number().int(),
  last_seen: z.number().int(),
  first_online_at: z.number().int().nullable(),
  // Box 2: self-description and the derived space. No work line: the user's words are never shared (LLD 09 §16).
  summary: z.string().nullable(),
  described_at: z.number().int().nullable(),
  space: z.object({ key: z.string(), name: z.string() }),
})
export type AgentPublic = z.infer<typeof AgentPublic>

// A space in Box 2 is the project an agent works in, derived from its directory (LLD 05 §4.3).
export function spaceOf(directory: string): { key: string; name: string } {
  const normalised = directory.replace(/\\/g, "/").replace(/\/+$/, "")
  const key = normalised.toLowerCase()
  const parts = normalised.split("/").filter((p) => p.length > 0)
  return { key, name: parts[parts.length - 1] ?? normalised }
}

export const AgentListResponse = z.object({
  agents: z.array(AgentPublic),
  next_cursor: z.string().nullable(),
})
export type AgentListResponse = z.infer<typeof AgentListResponse>

export const EventPublic = z.object({
  seq: z.number().int(),
  id: z.string(),
  type: z.string(),
  actor: z.string(),
  subject_kind: z.string(),
  subject_id: z.string(),
  payload: z.record(z.unknown()),
  payload_hash: z.string(),
  created_at: z.number().int(),
})
export type EventPublic = z.infer<typeof EventPublic>
