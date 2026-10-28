import { RegisterResponse, type RegisterRequest } from "@masp/shared"

export type RegisterOutcome =
  | { kind: "ok"; value: RegisterResponse }
  | { kind: "permanent"; status: 400; issues: unknown }
  | { kind: "retryable"; reason: string }

export interface RegisterClient {
  register(req: RegisterRequest): Promise<RegisterOutcome>
}

export class MainSpaceClient implements RegisterClient {
  constructor(
    private readonly base: string,
    private readonly timeoutMs: number,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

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
