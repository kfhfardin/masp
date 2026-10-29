import { RegisterResponse, type RegisterRequest } from "@masp/shared"

export type RegisterOutcome =
  | { kind: "ok"; value: RegisterResponse }
  | { kind: "permanent"; status: 400; issues: unknown }
  | { kind: "retryable"; reason: string }

export interface RegisterClient {
  register(req: RegisterRequest): Promise<RegisterOutcome>
}

export interface ActivityClient {
  // Fire-and-forget: a missed activity report costs at most one active-window of staleness.
  activity(agentID: string, at: number, title?: string): Promise<boolean>
}

export class MainSpaceClient implements RegisterClient, ActivityClient {
  constructor(
    private readonly base: string,
    private readonly timeoutMs: number,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async activity(agentID: string, at: number, title?: string): Promise<boolean> {
    try {
      const res = await this.fetchImpl(`${this.base}/v1/agents/${encodeURIComponent(agentID)}/activity`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(title === undefined ? { at } : { at, title }),
        signal: AbortSignal.timeout(this.timeoutMs),
      })
      return res.ok
    } catch {
      return false
    }
  }

  async register(req: RegisterRequest): Promise<RegisterOutcome> {
    try {
      const res = await this.fetchImpl(`${this.base}/v1/agents`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(req),
        signal: AbortSignal.timeout(this.timeoutMs),
      })
      if (res.status === 201 || res.status === 200) {
        const parsed = RegisterResponse.safeParse(await res.json())
        return parsed.success
          ? { kind: "ok", value: parsed.data }
          : { kind: "retryable", reason: "unexpected response shape" }
      }
      if (res.status === 400) {
        return { kind: "permanent", status: 400, issues: await res.json().catch(() => null) }
      }
      return { kind: "retryable", reason: `HTTP ${res.status}` }
    } catch (e) {
      return { kind: "retryable", reason: e instanceof Error ? e.message : String(e) }
    }
  }
}
