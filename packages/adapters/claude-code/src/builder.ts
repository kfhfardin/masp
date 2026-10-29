import type { Origin, RegisterRequest } from "@masp/shared"
import { handleFor } from "@masp/adapter-core"
import type { SessionStartInput, SubagentInput, TranscriptSummary } from "./types.js"

const PLATFORM = "claude-code"

export class ClaudeRequestBuilder {
  constructor(private readonly hostVersion: string) {}

  // SessionStart, or any event for a session not yet known (one that was open when the hook was installed).
  fromSession(input: { session_id: string; cwd: string; model?: string | undefined; session_title?: string | undefined }, at: { createdAt: number; updatedAt: number }, title?: string): RegisterRequest {
    const req = this.base(input.session_id, input.cwd, at, "live")
    const t = title ?? input.session_title
    if (t) req.title = t.slice(0, 256)
    if (input.model) req.model = { providerID: "anthropic", id: input.model }
    return req
  }

  fromSessionStart(input: SessionStartInput, createdAt: number): RegisterRequest {
    return this.fromSession(input, { createdAt, updatedAt: createdAt })
  }

  // A subagent is its own Agent; the session that spawned it is the parent. Its title is the agent type.
  fromSubagent(input: SubagentInput, at: number): RegisterRequest {
    const req = this.base(input.agent_id, input.cwd, { createdAt: at, updatedAt: at }, "live")
    req.host_parent_session_id = input.session_id
    if (input.agent_type) req.title = input.agent_type.slice(0, 256)
    return req
  }

  fromTranscript(s: TranscriptSummary): RegisterRequest {
    const req = this.base(s.id, s.directory, { createdAt: s.createdAt, updatedAt: s.updatedAt }, "backfill", s.version)
    if (s.parentID) req.host_parent_session_id = s.parentID
    if (s.title) req.title = s.title.slice(0, 256)
    if (s.model) req.model = { providerID: "anthropic", id: s.model }
    return req
  }

  private base(id: string, directory: string, at: { createdAt: number; updatedAt: number }, origin: Origin, version?: string): RegisterRequest {
    return {
      platform: PLATFORM,
      host_session_id: id,
      handle: handleFor(PLATFORM, id),
      directory: directory.slice(0, 1024),
      host_version: version ?? this.hostVersion,
      host_created_at: Math.trunc(at.createdAt),
      host_updated_at: Math.trunc(at.updatedAt),
      origin,
      idempotency_key: id,
    }
  }
}
