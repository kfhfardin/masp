import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { CallToolRequestSchema, CallToolResultSchema, ElicitRequestSchema, ElicitResultSchema, ListToolsRequestSchema, type ServerRequest, type ServerNotification } from "@modelcontextprotocol/sdk/types.js"
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js"
import { classifyFailure, retryDelay, type RecoveryState } from "./policy.js"
import { relayTools } from "./tools.js"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { atomicWrite, dataDir } from "../install/state.js"

const failure = (error: string) => ({ isError: true, content: [{ type: "text" as const, text: JSON.stringify({ error }) }] })
type CallContext = RequestHandlerExtra<ServerRequest, ServerNotification>

// The adapter credential installed for this origin. It authenticates the relay's transport so MainSpace can tell this
// host's relay from any other MCP client; it never appears in a tool input or result.
function adapterAuthorization(platform: "claude-code" | "codex", origin: string): string | undefined {
  try {
    const config = JSON.parse(readFileSync(join(dataDir(), platform, "auth.json"), "utf8")) as { server?: string; token?: string }
    return config.token && config.server && new URL(config.server).origin === new URL(origin).origin ? `Bearer ${config.token}` : undefined
  } catch { return undefined }
}

export async function runRelay(origin: string, version: string, bind?: (meta: unknown, input: Record<string, unknown>) => Promise<Record<string, unknown>>): Promise<void> {
  const platform = bind ? "codex" : "claude-code"
  const downstream = new Server({ name: "masp", version }, { capabilities: { tools: {} } })
  let state: RecoveryState = "connecting"
  let client: Client | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let epoch = 0
  let attempt = 0
  let active: { extra: CallContext; epoch: number; humanForm: boolean } | undefined
  let connecting = false
  let connectionTask: Promise<void> | undefined
  const tools = relayTools(Boolean(bind))
  const names = new Set(tools.map(t => t.name))
  const log = () => {
    console.error(`[masp] relay ${state}`)
    try { atomicWrite(join(dataDir(), "install", "relays", `${process.pid}.json`), JSON.stringify({ pid: process.pid, state, version, server: origin, updatedAt: Date.now(), attempt })) } catch { /* Diagnostic storage must not break the transport. */ }
  }

  const schedule = () => {
    if (state === "closed" || state === "auth_required" || state === "incompatible" || timer) return
    const delay = retryDelay(attempt++)
    timer = setTimeout(() => { timer = undefined; connectionTask = connect() }, delay)
  }
  const disconnect = (next: RecoveryState) => {
    if (state === "closed") return
    state = next
    epoch++
    const old = client
    client = undefined
    void old?.close().catch(() => {})
    log()
    schedule()
  }
  const connect = async () => {
    if (connecting || state === "closed") return
    connecting = true
    const generation = ++epoch
    state = "connecting"
    let httpStatus: number | undefined
    const caps = downstream.getClientCapabilities()
    const canElicit = caps?.elicitation !== undefined && (caps.elicitation.form !== undefined || Object.keys(caps.elicitation).length === 0)
    const candidate = new Client({ name: "masp-adapter", version }, { capabilities: canElicit ? { elicitation: { form: {} } } : {} })
    const transport = new StreamableHTTPClientTransport(new URL("/mcp", origin), {
      reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 1000, maxReconnectionDelay: 1000, reconnectionDelayGrowFactor: 1 },
      fetch: async (input, init) => {
        const controller = new AbortController()
        const timeout = setTimeout(() => controller.abort(), 15_000)
        let response: Response
        const headers = new Headers(init?.headers)
        const authorization = adapterAuthorization(platform, origin)
        if (authorization) headers.set("authorization", authorization)
        try {
          response = await fetch(input, { ...init, headers, redirect: "error", signal: init?.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal })
        } finally { clearTimeout(timeout) }
        if (!response.ok) {
          httpStatus = response.status
          if (client === candidate) disconnect(classifyFailure(response.status))
        }
        return response
      },
    })
    if (canElicit) candidate.setRequestHandler(ElicitRequestSchema, async (request, extra) => {
      const call = active
      if (!call || !call.humanForm || call.epoch !== generation || generation !== epoch || call.extra.signal.aborted) return { action: "cancel" as const }
      return call.extra.sendRequest(request, ElicitResultSchema, { signal: AbortSignal.any([call.extra.signal, extra.signal]), timeout: 600_000 })
    })
    candidate.onclose = () => { if (client === candidate) disconnect("retry_wait") }
    candidate.onerror = () => { if (client === candidate) disconnect("retry_wait") }
    try {
      await candidate.connect(transport, { timeout: 15_000 })
      if (candidate.getServerVersion()?.version !== version) throw new Error("VERSION_MISMATCH")
      const listed = await candidate.listTools({}, { timeout: 15_000 })
      if (listed.tools.length !== names.size || listed.tools.some(t => !names.has(t.name))) throw new Error("CATALOG_MISMATCH")
      if (generation !== epoch) { await candidate.close(); return }
      client = candidate
      state = "ready"
      attempt = 0
      log()
    } catch (error) {
      await candidate.close().catch(() => {})
      if (generation === epoch) disconnect(error instanceof Error && /_MISMATCH$/.test(error.message) ? "incompatible" : classifyFailure(httpStatus))
    } finally { connecting = false }
  }

  downstream.setRequestHandler(ListToolsRequestSchema, () => ({ tools }))
  downstream.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    if (!names.has(request.params.name)) return failure("UNKNOWN_TOOL")
    if (bind && state === "connecting") await connectionTask
    if (extra.signal.aborted) return failure("REQUEST_CANCELLED")
    if (state !== "ready" || !client) return failure(state === "auth_required" ? "AUTH_REQUIRED" : state === "incompatible" ? "INCOMPATIBLE_RELEASE" : "MAINSPACE_UNAVAILABLE")
    // A single in-flight call makes reverse elicitation unambiguously belong to its caller.
    if (active) return failure("RELAY_BUSY")
    const upstream = client
    const generation = epoch
    const turnMeta = request.params._meta?.["x-codex-turn-metadata"] as Record<string, unknown> | undefined
    active = { extra, epoch: generation, humanForm: !bind || turnMeta?.auto_review_enabled === false }
    let outgoing = request
    if (bind) {
      try { outgoing = { ...request, params: { ...request.params, arguments: await bind(request.params._meta, request.params.arguments ?? {}) } } }
      catch (error) {
        active = undefined
        return failure(error instanceof Error && /^(CODEX_|AUTH_REQUIRED)/.test(error.message) ? error.message : "CODEX_IDENTITY_UNSUPPORTED")
      }
    }
    try {
      return await upstream.request(outgoing, CallToolResultSchema, {
        signal: extra.signal, timeout: 600_000,
        onprogress: progress => {
          if (extra._meta?.progressToken !== undefined) void extra.sendNotification({ method: "notifications/progress", params: { ...progress, progressToken: extra._meta.progressToken } }).catch(() => {})
        },
      })
    } catch {
      if (generation === epoch) disconnect("retry_wait")
      return failure("OUTCOME_UNKNOWN")
    } finally { active = undefined }
  })
  downstream.oninitialized = () => { connectionTask = connect() }
  downstream.onclose = () => {
    state = "closed"
    log()
    epoch++
    if (timer) clearTimeout(timer)
    void client?.close().catch(() => {})
  }
  await downstream.connect(new StdioServerTransport())
  process.stdin.once("end", () => { void downstream.close() })
}
