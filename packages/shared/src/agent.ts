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
})
export type AgentPublic = z.infer<typeof AgentPublic>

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
