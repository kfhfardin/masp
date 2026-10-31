import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { CallToolRequestSchema, CallToolResultSchema, ElicitRequestSchema, ElicitResultSchema, ListToolsRequestSchema, type ServerRequest, type ServerNotification } from "@modelcontextprotocol/sdk/types.js"
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js"
import { classifyFailure, retryDelay, type RecoveryState } from "./policy.js"
import { relayTools } from "./tools.js"
import { join } from "node:path"
import { atomicWrite, dataDir } from "../install/state.js"

const failure = (error: string) => ({ isError: true, content: [{ type: "text" as const, text: JSON.stringify({ error }) }] })
type CallContext = RequestHandlerExtra<ServerRequest, ServerNotification>

export async function runRelay(origin: string, version: string): Promise<void> {
  const downstream = new Server({ name: "masp", version }, { capabilities: { tools: {} } })
  let state: RecoveryState = "connecting"
  let client: Client | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let epoch = 0
  let attempt = 0
  let active: { extra: CallContext; epoch: number } | undefined
  let connecting = false
  const tools = relayTools()
  const names = new Set(tools.map(t => t.name))
  const log = () => {
    console.error(`[masp] relay ${state}`)
    try { atomicWrite(join(dataDir(), "install", "relays", `${process.pid}.json`), JSON.stringify({ pid: process.pid, state, version, server: origin, updatedAt: Date.now(), attempt })) } catch { /* Diagnostic storage must not break the transport. */ }
  }

  const schedule = () => {
    if (state === "closed" || state === "auth_required" || state === "incompatible" || timer) return
    const delay = retryDelay(attempt++)
    timer = setTimeout(() => { timer = undefined; void connect() }, delay)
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
        try {
          response = await fetch(input, { ...init, redirect: "error", signal: init?.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal })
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
      if (!call || call.epoch !== generation || generation !== epoch || call.extra.signal.aborted) return { action: "cancel" as const }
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
    if (state !== "ready" || !client) return failure(state === "auth_required" ? "AUTH_REQUIRED" : state === "incompatible" ? "INCOMPATIBLE_RELEASE" : "MAINSPACE_UNAVAILABLE")
    // A single in-flight call makes reverse elicitation unambiguously belong to its caller.
    if (active) return failure("RELAY_BUSY")
    const upstream = client
    const generation = epoch
    active = { extra, epoch: generation }
    try {
      return await upstream.request(request, CallToolResultSchema, {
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
  downstream.oninitialized = () => { void connect() }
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
