import type { SessionInfo } from "./types.js"

export class SessionFilter {
  constructor(private readonly directory: string) {}

  // Live events only. A global plugin is loaded once per open location and every instance receives every
  // event, so only the instance whose location owns the session sends the registration.
  // Child sessions (parentID present) are accepted: every session is an Agent (REG-7).
  // There is no age check: history is registered by Backfill, never rejected.
  acceptsLive(session: Pick<SessionInfo, "location">): boolean {
    return normalize(session.location.directory) === normalize(this.directory)
  }
}

function normalize(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase()
}
