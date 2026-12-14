import { BACKOFF_BASE_MS, BACKOFF_MAX_MS } from "@masp/adapter-core"
export type RecoveryState = "connecting" | "ready" | "retry_wait" | "session_lost" | "auth_required" | "incompatible" | "closed"

export function classifyFailure(status?: number): RecoveryState {
  if (status === 401 || status === 403) return "auth_required"
  if (status === 404) return "session_lost"
  if (status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429) return "incompatible"
  return "retry_wait"
}

export function retryDelay(attempt: number, random = Math.random()): number {
  return Math.round(Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.min(5, Math.max(0, attempt))) * (0.8 + 0.2 * random))
}
