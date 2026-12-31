import { AgentIdle, CheckTexts, TOOLS_CONTRACT, shareToolAnswer, type CatalogueEntry, type CatalogueResult, type CheckTextsRequest, type IdleAction, type KeyTable, type ManifestLine } from "@masp/shared"
import type { LibraryClient } from "./check.js"
import { AgentsOutput, Dispatch, DispatchListResponse, RegisterResponse, RosterEntry, UsageCursorConflict, UsageReportResponse, type AgentsInput, type DeliveredVia, type RegisterRequest, type UsageReport } from "@masp/shared"
import type { DeliveredOutcome, DispatchClient } from "./dispatch.js"
import type { UsageAnswer, UsageClient } from "./usage.js"

export type RegisterOutcome =
  | { kind: "ok"; value: RegisterResponse }
  | { kind: "permanent"; status: 400; issues: unknown }
  | { kind: "retryable"; reason: string }

export interface RegisterClient {
  register(req: RegisterRequest): Promise<RegisterOutcome>
}

export interface ActivityClient {
  // Fire-and-forget: a missed activity report costs at most one active-window of staleness.
  activity(agentID: string, at: number, title?: string, compacted?: boolean, prompt?: boolean, ended?: boolean): Promise<boolean>
}

export interface DescribeClient {
  describe(agentID: string, patch: { handle?: string; summary?: string }): Promise<DescribeOutcome>
}

export type DescribeOutcome =
  | { kind: "ok"; value: RosterEntry }
  | { kind: "error"; status: number; body: unknown }

export class MainSpaceClient implements RegisterClient, ActivityClient, DescribeClient, DispatchClient, UsageClient, LibraryClient {
  // LLD 17 §13: the registry of rules and skills, under this host's adapter credential for the Agent. None of these throws:
  // a MainSpace that cannot be reached means "nothing to add", never a stopped tool call.
  private async library<T>(agentID: string, path: string, body: unknown, timeoutMs = this.timeoutMs): Promise<T | undefined> {
    try {
      const res = await this.fetchImpl(this.base + path, { method: "POST", headers: { "content-type": "application/json", ...this.authHeaders(agentID) }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) })
      return res.ok ? await res.json() as T : undefined
    } catch { return undefined }
  }
  catalogueManifest(agentID: string, entries: ManifestLine[], fresh: boolean): Promise<{ wanted: ManifestLine[] } | undefined> {
    return this.library(agentID, "/v1/catalogue/manifest", { entries, ...(fresh ? { fresh: true } : {}) })
  }
  async catalogueUpload(agentID: string, entries: CatalogueEntry[]): Promise<CatalogueResult[] | undefined> {
    return (await this.library<{ results: CatalogueResult[] }>(agentID, "/v1/catalogue/upload", { entries }, Math.max(this.timeoutMs, 15_000)))?.results
  }
  // The keys of the Agent's set, or "same" when the stamp it holds still stands.
  async keyTable(agentID: string, version?: string): Promise<KeyTable | "same" | undefined> {
    try {
      const get = (path: string) => this.fetchImpl(this.base + path, { headers: { ...this.authHeaders(agentID), ...(version ? { "if-none-match": `"${version}"` } : {}) }, signal: AbortSignal.timeout(this.timeoutMs) })
      const [rules, skills] = await Promise.all([get("/v1/rules"), get("/v1/skills")])
      if (rules.status === 304 && skills.status === 304) return "same"
      if (!rules.ok || !skills.ok) return undefined
      const r = await rules.json() as { version: string; rules: KeyTable["rules"]; conflicts?: KeyTable["conflicts"] }, s = await skills.json() as { version: string; sections: KeyTable["sections"]; skills?: KeyTable["skills"] }
      // Two answers of one table: when it changed between them, the next check asks again.
      return { version: r.version === s.version ? r.version : "", rules: r.rules, sections: s.sections, skills: s.skills ?? [], conflicts: r.conflicts ?? [] }
    } catch { return undefined }
  }
  async checkTexts(agentID: string, request: CheckTextsRequest): Promise<CheckTexts | undefined> {
    const parsed = CheckTexts.safeParse(await this.library(agentID, "/v1/rules/texts", request))
    return parsed.success ? parsed.data : undefined
  }

  /**
   * LLD 15 §6.1: the three common-tool tools, under this host's adapter credential for the calling Agent. A share is two
   * steps when the host's entry refers to variables: MainSpace names them, and their values are read here, in the host's
   * own environment, and sent in a second request. Only the named variables leave this process. Returns the tool answer:
   * for a call, the result text blocks; otherwise one object.
   */
  async connectorTool(name: "masp_tool_find" | "masp_tool_call" | "masp_tool_share", input: Record<string, unknown>, agentID: string, env: NodeJS.ProcessEnv = process.env, signal?: AbortSignal): Promise<{ text: string[] } | Record<string, unknown>> {
    const post = async (path: string, body: Record<string, unknown>, timeoutMs: number) => {
      const timeout = AbortSignal.timeout(timeoutMs)
      const response = await this.fetchImpl(this.base + "/v1/connectors/" + path, { method: "POST", headers: { "content-type": "application/json", ...this.authHeaders(agentID) }, body: JSON.stringify(body), signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
      return (await response.json().catch(() => ({ error: `HTTP_${response.status}` }))) as Record<string, unknown>
    }
    try {
      if (name === "masp_tool_find") return await post("find", input, this.timeoutMs)
      if (name === "masp_tool_call") {
        const out = await post("call", { connector: input.connector, tool: input.tool, ...(input.arguments !== undefined ? { arguments: input.arguments } : {}) }, 610_000)
        return Array.isArray(out.content) ? { text: (out.content as { text?: unknown }[]).map((b) => String(b.text ?? "")) } : out
      }
      const request = { name: input.name, ...(input.scope !== undefined ? { scope: input.scope } : {}) }
      let out = await post("share", request, 120_000)
      if (out.status === "need_env" && Array.isArray(out.names)) {
        const names = out.names.filter((n): n is string => typeof n === "string")
        out = await post("share", { ...request, env_values: Object.fromEntries(names.flatMap((n) => (env[n] ? [[n, env[n]!]] : []))) }, 120_000)
      }
      return shareToolAnswer(out)
    } catch { return { error: "UNAVAILABLE" } }
  }
  async subspaceCall(name: string, input: Record<string, unknown>, agentID: string, signal?: AbortSignal): Promise<unknown> {
    const { subspace_id, ...args } = input
    const base = `/v1/subspaces${typeof subspace_id === "string" ? "/" + encodeURIComponent(subspace_id) : ""}`
    const routes: Record<string, [string, string]> = {
      masp_subspace_open: ["POST", ""], masp_subspaces: ["GET", ""], masp_subspace_read: ["GET", ""],
      masp_subspace_say: ["POST", "/messages"], masp_field_set: ["PUT", "/fields/" + encodeURIComponent(String(args.name))],
      masp_secret_put: ["POST", "/secrets"], masp_secret_take: ["POST", "/secrets/" + encodeURIComponent(String(args.name)) + "/take"],
      masp_subspace_invite: ["POST", "/invitations"], masp_subspace_accept: ["POST", "/invitations/answer"],
      masp_subspace_decline: ["POST", "/invitations/answer"], masp_subspace_request: ["POST", "/requests"],
      masp_subspace_approve: ["POST", "/requests/answer"], masp_subspace_deny: ["POST", "/requests/answer"],
      masp_subspace_leave: ["POST", "/leave"], masp_subspace_remove: ["POST", "/remove"], masp_subspace_close: ["POST", "/close"],
    }
    const route = routes[name]
    if (!route) return { error: "UNKNOWN_TOOL" }
    const answer = ({ masp_subspace_accept: "accept", masp_subspace_decline: "decline", masp_subspace_approve: "approve", masp_subspace_deny: "deny" } as Record<string, string>)[name]
    const payload = { ...args, ...(answer ? { answer } : {}), agent_id: agentID }
    const [method, suffix] = route
    const query = method === "GET" ? "?" + new URLSearchParams(Object.entries(payload).filter(([, v]) => v !== undefined).map(([k, v]): [string, string] => [k, String(v)])) : ""
    // LLD 12 §9.4: a waited read is answered when a message arrives or its time runs out; the host's abort ends it.
    const waitMs = typeof args.wait_s === "number" ? args.wait_s * 1000 : 0
    const timeout = AbortSignal.timeout(this.timeoutMs + waitMs)
    try {
      const response = await this.fetchImpl(this.base + base + suffix + query, {
        method, headers: { "content-type": "application/json", ...this.authHeaders(agentID) },
        ...(method === "GET" ? {} : { body: JSON.stringify(payload) }), signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      })
      const result = await response.json() as Record<string, unknown>
      if (response.ok && answer) return result.subspace ?? result.invitation ?? result.request ?? result
      return result
    } catch { return { error: "UNAVAILABLE" } }
  }
  constructor(
    private readonly base: string,
    private readonly timeoutMs: number,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly authHeaders: (agentID?: string) => Record<string, string> = () => ({}),
  ) {}

  async sessionToken(agentID: string): Promise<string | undefined> {
    try {
      const response = await this.fetchImpl(`${this.base}/v1/auth/session`, { method: "POST", headers: { "content-type": "application/json", ...this.authHeaders(agentID) }, body: JSON.stringify({ agent_id: agentID }), signal: AbortSignal.timeout(this.timeoutMs) })
      return response.ok ? ((await response.json()) as { agent_token: string }).agent_token : undefined
    } catch { return undefined }
  }

  async approval(agentID: string, approvalID = "pending", preview = false, decision?: "approve_once" | "deny"): Promise<Record<string, unknown>> {
    const path = `/v1/approvals/${encodeURIComponent(approvalID)}${decision ? "/decision" : preview ? "/preview" : ""}`
    const response = await this.fetchImpl(this.base + path, { method: decision ? "POST" : "GET", headers: { "content-type": "application/json", ...this.authHeaders(agentID) }, ...(decision ? { body: JSON.stringify({ decision, collect: true }) } : {}), signal: AbortSignal.timeout(this.timeoutMs) })
    return await response.json() as Record<string, unknown>
  }

  // LLD 14 §4.6 (Q16): the typed confirmation, under the host's adapter credential for this Agent.
  async typedAnswer(agentID: string, code: string, decision: "allow" | "deny"): Promise<unknown> {
    try {
      const res = await this.fetchImpl(`${this.base}/v1/approvals/typed`, { method: "POST", headers: { "content-type": "application/json", ...this.authHeaders(agentID) }, body: JSON.stringify({ code, decision }), signal: AbortSignal.timeout(this.timeoutMs) })
      return await res.json()
    } catch { return undefined }
  }
  // LLD 14 §13.4: the user typed `approved` in this Agent's thread; the rooms it owns that were held at twice the budget continue.
  async continueRooms(agentID: string): Promise<{ continued: { subspace_id: string; purpose: string }[] } | undefined> {
    try {
      const res = await this.fetchImpl(`${this.base}/v1/subspaces/continue`, { method: "POST", headers: { "content-type": "application/json", ...this.authHeaders(agentID) }, body: "{}", signal: AbortSignal.timeout(this.timeoutMs) })
      return res.ok ? await res.json() as { continued: { subspace_id: string; purpose: string }[] } : undefined
    } catch { return undefined }
  }
  async typedCode(agentID: string, approvalID: string): Promise<{ code: string; prompt: string; expires_at: number } | undefined> {
    try {
      const res = await this.fetchImpl(`${this.base}/v1/approvals/${encodeURIComponent(approvalID)}/code`, { method: "POST", headers: { "content-type": "application/json", ...this.authHeaders(agentID) }, body: "{}", signal: AbortSignal.timeout(this.timeoutMs) })
      const body = await res.json() as { code?: unknown; prompt?: unknown; expires_at?: unknown }
      return res.ok && typeof body.code === "string" && typeof body.prompt === "string" ? { code: body.code, prompt: body.prompt, expires_at: Number(body.expires_at) } : undefined
    } catch { return undefined }
  }
  // New codes of this platform's Agents, for the local notice (adapter credential, no Agent). Each is returned once.
  async typedCodes(platform: string): Promise<{ agent_id: string; agent_handle: string; code: string; prompt: string; expires_at: number }[]> {
    try {
      const res = await this.fetchImpl(`${this.base}/v1/approvals/codes?platform=${encodeURIComponent(platform)}`, { headers: this.authHeaders(), signal: AbortSignal.timeout(this.timeoutMs) })
      return res.ok ? ((await res.json()) as { codes: { agent_id: string; agent_handle: string; code: string; prompt: string; expires_at: number }[] }).codes : []
    } catch { return [] }
  }

  async activity(agentID: string, at: number, title?: string, compacted?: boolean, prompt?: boolean, ended?: boolean): Promise<boolean> {
    try {
      const body: Record<string, unknown> = { at }
      if (title !== undefined) body.title = title
      if (compacted) body.compacted = true
      if (prompt) body.prompt = true
      if (ended) body.ended = true
      const res = await this.fetchImpl(`${this.base}/v1/agents/${encodeURIComponent(agentID)}/activity`, {
        method: "POST",
        headers: { "content-type": "application/json", ...this.authHeaders(agentID) },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      })
      return res.ok
    } catch {
      return false
    }
  }

  // LLD 11: the samples read from the host's record. The answer carries only the cursor; nothing comes back for a model.
  async usage(agentID: string, report: UsageReport): Promise<UsageAnswer> {
    try {
      const res = await this.fetchImpl(`${this.base}/v1/agents/${encodeURIComponent(agentID)}/usage`, {
        method: "POST",
        headers: { "content-type": "application/json", ...this.authHeaders(agentID) },
        body: JSON.stringify(report),
        signal: AbortSignal.timeout(this.timeoutMs),
      })
      const body: unknown = await res.json().catch(() => null)
      if (res.ok) { const ok = UsageReportResponse.safeParse(body); return ok.success ? ok.data : undefined }
      const conflict = UsageCursorConflict.safeParse(body)
      return res.status === 409 && conflict.success ? { expected: conflict.data.expected } : undefined
    } catch {
      return undefined
    }
  }

  // LLD 13 §5 and §9: the idle plan's inputs, and the ledger record of one idle action. Under the host's adapter credential
  // with no Agent, as for the cache model: nothing here is ever answered to an Agent, so no figure can reach a model.
  async idle(agentID: string): Promise<AgentIdle | undefined> {
    try {
      const res = await this.fetchImpl(`${this.base}/v1/agents/${encodeURIComponent(agentID)}/idle`, { headers: this.authHeaders(), signal: AbortSignal.timeout(this.timeoutMs) })
      if (!res.ok) return undefined
      const parsed = AgentIdle.safeParse(await res.json())
      return parsed.success ? parsed.data : undefined
    } catch { return undefined }
  }

  async idleAction(agentID: string, action: IdleAction): Promise<boolean> {
    try {
      const res = await this.fetchImpl(`${this.base}/v1/agents/${encodeURIComponent(agentID)}/idle`, { method: "POST", headers: { "content-type": "application/json", ...this.authHeaders() }, body: JSON.stringify(action), signal: AbortSignal.timeout(this.timeoutMs) })
      return res.ok
    } catch { return false }
  }

  async describe(agentID: string, patch: { handle?: string; title?: string; summary?: string }): Promise<DescribeOutcome> {
    try {
      const res = await this.fetchImpl(`${this.base}/v1/agents/${encodeURIComponent(agentID)}/describe`, {
        method: "POST",
        headers: { "content-type": "application/json", ...this.authHeaders(agentID) },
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
  // The adapter credential makes this an agent-side call, so it carries titles as the MCP tool does (privacy P1).
  async agents(input: Partial<AgentsInput>): Promise<AgentsOutput | { error: string; body?: unknown }> {
    const q = new URLSearchParams()
    for (const [k, v] of Object.entries(input)) if (v !== undefined && v !== null && v !== "") q.set(k, String(v))
    try {
      const res = await this.fetchImpl(`${this.base}/v1/directory?${q}`, { signal: AbortSignal.timeout(this.timeoutMs), headers: this.authHeaders(input.agent_id) })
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
      const res = await this.fetchImpl(`${this.base}/v1/dispatches?${q}`, { signal, headers: this.authHeaders(opts.agentID) })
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
        headers: { "content-type": "application/json", ...this.authHeaders(agentID) },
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
      const res = await this.fetchImpl(`${this.base}/v1/agents/${encodeURIComponent(agentID)}/dispatches?${q}`, { signal: AbortSignal.timeout(this.timeoutMs), headers: this.authHeaders(agentID) })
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
        headers: { "content-type": "application/json", ...this.authHeaders(agentID) },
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
      const res = await this.fetchImpl(`${this.base}/v1/agents/${encodeURIComponent(agentID)}/whoami`, { signal: AbortSignal.timeout(this.timeoutMs), headers: this.authHeaders(agentID) })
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
        headers: { "content-type": "application/json", ...this.authHeaders() },
        // Every adapter of this release gives a live session the 25 tools (LLD 15 §6.1).
        body: JSON.stringify(req.origin === "live" ? { ...req, tools_contract: TOOLS_CONTRACT } : req),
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
