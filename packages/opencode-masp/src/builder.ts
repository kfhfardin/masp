import { createHash } from "node:crypto"
import type { Origin, RegisterRequest } from "@masp/shared"
import type { SessionInfo } from "./types.js"

export class RegistrationBuilder {
  constructor(private readonly hostVersion: string) {}

  build(s: SessionInfo, origin: Origin): RegisterRequest {
    const req: RegisterRequest = {
      platform: "opencode",
      host_session_id: s.id,
      handle: this.handleFor(s.id),
      directory: s.location.directory,
      host_version: this.hostVersion,
      host_created_at: Math.trunc(s.time.created),
      host_updated_at: Math.trunc(s.time.updated),
      origin,
      idempotency_key: s.id,
    }
    if (s.parentID) req.host_parent_session_id = s.parentID
    if (s.title !== undefined) req.title = s.title.slice(0, 256)
    if (s.projectID) req.project_id = s.projectID
    if (s.model) req.model = { providerID: s.model.providerID, id: s.model.id }
    return req
  }

  handleFor(sessionID: string): string {
    return "@opencode-" + createHash("sha256").update(sessionID).digest("hex").slice(-4)
  }
}
