// LLD 12 fixtures: usage samples reported for an Agent the way its host's adapter reports them, from whatever cursor MainSpace
// holds (the adapter may have reported for the session already). Test-only; nothing under src/ may import this.
import type { Platform, UsageSample } from "@masp/shared"
import { authHeaders } from "./server.js"

export async function reportUsage(base: string, agentID: string, platform: Platform, samples: UsageSample[]): Promise<void> {
  let cursor = 0
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await fetch(`${base}/v1/agents/${agentID}/usage`, { method: "POST", headers: authHeaders(base, agentID, platform), body: JSON.stringify({ cursor, next: cursor + 1_000_000, samples }) })
    if (r.ok) return
    const body = await r.json() as { error?: string; expected?: number }
    if (r.status !== 409 || body.expected === undefined) throw new Error(`usage report ${r.status} ${JSON.stringify(body)}`)
    cursor = body.expected
  }
  throw new Error("usage report: cursor kept moving")
}

export const usageSample = (at: number, over: Partial<UsageSample> = {}): UsageSample =>
  ({ at, provider: "fixture", model: "fixture-model", input: 10, cache_write: 200, cache_read: 1_000, output: 100, reasoning: 0, kind: "turn", ...over })
