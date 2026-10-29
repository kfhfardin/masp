import { AgentsOutput, Dispatch, DispatchListResponse, RegisterResponse, RosterEntry, type AgentsInput, type DeliveredVia, type RegisterRequest } from "@masp/shared"
import type { DeliveredOutcome, DispatchClient } from "./dispatch.js"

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

export class MainSpaceClient implements RegisterClient, ActivityClient, DescribeClient, DispatchClient {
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

  // Box 6 Part 1 (DispatchClient).
  async pending(opts: { platform?: string | undefined; agentID?: string | undefined; wait?: number | undefined; signal?: AbortSignal | undefined }): Promise<Dispatch[] | undefined> {
    const q = new URLSearchParams({ state: "pending" })
    if (opts.platform) q.set("platform", opts.platform)
    if (opts.agentID) q.set("agent_id", opts.agentID)
    if (opts.wait) q.set("wait", String(opts.wait))
    const timeout = AbortSignal.timeout((opts.wait ?? 0) * 1000 + this.timeoutMs)
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout
    try {
      const res = await this.fetchImpl(`${this.base}/v1/dispatches?${q}`, { signal })
      if (!res.ok) return undefined
      const parsed = DispatchListResponse.safeParse(await res.json())
      return parsed.success ? parsed.data.dispatches : undefined
    } catch {
      return undefined
    }
  }

  async delivered(dispatchID: string, agentID: string, via: DeliveredVia): Promise<DeliveredOutcome> {
    try {
      const res = await this.fetchImpl(`${this.base}/v1/dispatches/${encodeURIComponent(dispatchID)}/delivered`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agent_id: agentID, via }),
        signal: AbortSignal.timeout(this.timeoutMs),
      })
      const body = (await res.json().catch(() => null)) as { delivered_via?: string | null } | null
      if (res.status === 409) return { kind: "already", via: body?.delivered_via ?? null }
      if (!res.ok) return { kind: "error", status: res.status }
      const parsed = Dispatch.safeParse(body)
      return parsed.success ? { kind: "ok", value: parsed.data } : { kind: "error", status: res.status }
    } catch {
      return { kind: "error", status: 0 }
    }
  }

  async inbox(agentID: string, state: "pending" | "all" = "pending", limit = 20): Promise<Record<string, unknown> | { error: string }> {
    try {
      const q = new URLSearchParams({ limit: String(limit) })
      if (state === "pending") q.set("state", "pending")
      const res = await this.fetchImpl(`${this.base}/v1/agents/${encodeURIComponent(agentID)}/dispatches?${q}`, { signal: AbortSignal.timeout(this.timeoutMs) })
      const body = (await res.json().catch(() => null)) as { dispatches?: Dispatch[] } | null
      if (!res.ok || !body?.dispatches) return { error: `HTTP ${res.status}` }
      // Reading pending ones delivers them (tool.inbox), as the service's inbox() does over MCP.
      const out: Dispatch[] = []
      for (const d of body.dispatches) {
        if (d.state !== "pending") { out.push(d); continue }
        const r = await this.delivered(d.dispatch_id, agentID, "tool.inbox")
        out.push(r.kind === "ok" ? r.value : d)
      }
      return { dispatches: out, pending: 0 }
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) }
    }
  }

  async ack(dispatchID: string, agentID: string, note?: string): Promise<Record<string, unknown>> {
    try {
      const res = await this.fetchImpl(`${this.base}/v1/dispatches/${encodeURIComponent(dispatchID)}/ack`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(note === undefined ? { agent_id: agentID } : { agent_id: agentID, note }),
        signal: AbortSignal.timeout(this.timeoutMs),
      })
      const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
      return res.ok && body ? body : { error: (body as { error?: string } | null)?.error ?? `HTTP ${res.status}`, ...(body ?? {}) }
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
