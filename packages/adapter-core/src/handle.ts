import { createHash } from "node:crypto"
import { HANDLE_PREFIX, type Platform } from "@masp/shared"

// "@<prefix>-" + the last four hex chars of sha256(host_session_id). Display only; agent_id is the identity.
export function handleFor(platform: Platform, hostSessionID: string): string {
  return `@${HANDLE_PREFIX[platform]}-` + createHash("sha256").update(hostSessionID).digest("hex").slice(-4)
}
