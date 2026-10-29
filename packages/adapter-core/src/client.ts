import { AgentsOutput, RegisterResponse, RosterEntry, type AgentsInput, type RegisterRequest } from "@masp/shared"

export type RegisterOutcome =
  | { kind: "ok"; value: RegisterResponse }
  | { kind: "permanent"; status: 400; issues: unknown }
  | { kind: "retryable"; reason: string }

export interface RegisterClient {
  register(req: RegisterRequest): Promise<RegisterOutcome>
}

export interface ActivityClient {
  // Fire-and-forget: a missed activity report costs at most one active-window of staleness.
  activity(agentID: string, at: number, title?: string, workingOn?: string): Promise<boolean>
}

export interface DescribeClient {
  describe(agentID: string, patch: { handle?: string; summary?: string }): Promise<DescribeOutcome>
}

export type DescribeOutcome =
  | { kind: "ok"; value: RosterEntry }
  | { kind: "error"; status: number; body: unknown }

export class MainSpaceClient implements RegisterClient, ActivityClient, DescribeClient {
  constructor(
    private readonly base: string,
    private readonly timeoutMs: number,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async activity(agentID: string, at: number, title?: string, workingOn?: string): Promise<boolean> {
    try {
      const body: Record<string, unknown> = { at }
      if (title !== undefined) body.title = title
      if (workingOn !== undefined) body.working_on = workingOn
      const res = await this.fetchImpl(`${this.base}/v1/agents/${encodeURIComponent(agentID)}/activity`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      })
      return res.ok
    } catch {
      return false
    }
  }

  async describe(agentID: string, patch: { handle?: string; summary?: string }): Promise<DescribeOutcome> {
    try {
      const res = await this.fetchImpl(`${this.base}/v1/agents/${encodeURIComponent(agentID)}/describe`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(patch),
        signal: AbortSignal.timeout(this.timeoutMs),
      })
      const body: unknown = await res.json().catch(() => null)
      if (!res.ok) return { kind: "error", status: res.status, body }
      const parsed = RosterEntry.safeParse(body)
      return parsed.success ? { kind: "ok", value: parsed.data } : { kind: "error", status: res.status, body }
    } catch (e) {
      return { kind: "error", status: 0, body: { error: e instanceof Error ? e.message : String(e) } }
    }
  }

  // masp_agents over HTTP (GET /v1/directory), same shapes as the tool, for adapters that serve the tools in process.
  async agents(input: Partial<AgentsInput>): Promise<AgentsOutput | { error: string; body?: unknown }> {
    const q = new URLSearchParams()
    for (const [k, v] of Object.entries(input)) if (v !== undefined && v !== null && v !== "") q.set(k, String(v))
    try {
      const res = await this.fetchImpl(`${this.base}/v1/directory?${q}`, { signal: AbortSignal.timeout(this.timeoutMs) })
      const body: unknown = await res.json().catch(() => null)
      if (!res.ok) return { error: `HTTP ${res.status}`, body }
      const parsed = AgentsOutput.safeParse(body)
      return parsed.success ? parsed.data : { error: "unexpected response shape", body }
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) }
    }
  }

  async whoami(agentID: string): Promise<Record<string, unknown> | { error: string }> {
    try {
      const res = await this.fetchImpl(`${this.base}/v1/agents/${encodeURIComponent(agentID)}/whoami`, { signal: AbortSignal.timeout(this.timeoutMs) })
      const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
      return res.ok && body ? body : { error: `HTTP ${res.status}` }
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) }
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
