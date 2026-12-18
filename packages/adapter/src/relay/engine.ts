import { DATA_FILES } from "@masp/shared"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { CallToolResultSchema, ElicitRequestSchema, type Tool } from "@modelcontextprotocol/sdk/types.js"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { dist, loadCatalog } from "../catalog.js"
import { atomicWrite, dataDir } from "../install/state.js"
import { classifyFailure, retryDelay, type RecoveryState } from "./policy.js"
import { relayTools } from "./tools.js"

// LLD 15 §6.4: these never put a form to the human, so they need not be the single call that owns reverse elicitation.
const SIDE_CALLS = new Set(["masp_tool_find", "masp_tool_call", "masp_tool_share"])

/** The variable values a share's first answer names, from the host's environment the relay runs in. Nothing else. */
export function namedValues(result: ToolResult, env: NodeJS.ProcessEnv): Record<string, string> | undefined {
  const content = (result.content as { type?: string; text?: string }[] | undefined)?.[0]
  if (result.isError || content?.type !== "text" || !content.text) return undefined
  let parsed: { status?: unknown; names?: unknown }
  try { parsed = JSON.parse(content.text) as typeof parsed } catch { return undefined }
  if (parsed.status !== "need_env" || !Array.isArray(parsed.names)) return undefined
  return Object.fromEntries(parsed.names.flatMap((n) => (typeof n === "string" && env[n] ? [[n, env[n]!]] : [])))
}

// The contract between the relay shell (which owns the host's stdio connection for the life of the process) and the engine
// (everything that belongs to one release: the tool catalog, the upstream connection, the Codex binding). The shell only
// speaks plain data to an engine, so it can load a newer release's engine without restarting the host's connection.
export const RELAY_ENGINE_API = 1

export interface CallContext {
  signal: AbortSignal
  // Puts a native confirmation form to the human through the host call that is in flight.
  elicit(request: unknown, signal: AbortSignal): Promise<unknown>
  // Forwards upstream progress to the host call that is in flight.
  progress(progress: Record<string, unknown>): void
}
export interface ToolCall { name: string; arguments?: Record<string, unknown> | undefined; _meta?: Record<string, unknown> | undefined }
export type ToolResult = Record<string, unknown>

export interface RelayEngine {
  readonly api: typeof RELAY_ENGINE_API
  readonly version: string
  readonly root: string
  tools(): Tool[]
  state(): RecoveryState
  busy(): boolean
  start(canElicit: boolean): void
  call(request: ToolCall, ctx: CallContext): Promise<ToolResult>
  stop(): Promise<void>
}

// A retry hint tells the Agent what to do next; without it a transient outage reads as lost data.
const HINTS: Record<string, string> = {
  OUTCOME_UNKNOWN: "The connection dropped during this call, so it may have run. Reads and field or note saves are safe to repeat; for a message or a secret, check first.",
  MAINSPACE_UNAVAILABLE: "MainSpace is reconnecting. Retry in about 30 seconds.",
}
const failure = (error: string): ToolResult => ({ isError: true, content: [{ type: "text" as const, text: JSON.stringify(HINTS[error] ? { error, hint: HINTS[error] } : { error }) }] })

// The adapter credential installed for this origin. It authenticates the relay's transport so MainSpace can tell this
// host's relay from any other MCP client; it never appears in a tool input or result.
// LLD 16 §7.2: in a Port session the worker hands the relay the Port's own key in a file. Read once: the worker removes
// the file when the session ends. MainSpace then takes every call as the Port's thread, marked `via: "port"`.
const PORT_KEY: string | undefined = (() => {
  const file = process.env.MASP_PORT_KEY_FILE
  if (!file) return undefined
  try { return readFileSync(file, "utf8").trim() || undefined } catch { return undefined }
})()
function adapterAuthorization(platform: "claude-code" | "codex", origin: string): string | undefined {
  if (PORT_KEY) return `Bearer ${PORT_KEY}`
  try {
    const config = JSON.parse(readFileSync(join(dataDir(), platform, DATA_FILES.auth), "utf8")) as { server?: string; token?: string }
    return config.token && config.server && new URL(config.server).origin === new URL(origin).origin ? `Bearer ${config.token}` : undefined
  } catch { return undefined }
}

type Bind = (meta: unknown, input: Record<string, unknown>) => Promise<Record<string, unknown>>

export async function createEngine(opts: { origin: string }): Promise<RelayEngine> {
  const { origin } = opts
  const version = loadCatalog().version
  const bind: Bind | undefined = !PORT_KEY && process.env.MASP_RELAY_PLATFORM === "codex"
    ? (await import(pathToFileURL(join(dist, "adapters/codex/binding.js")).href) as { bindCall: Bind }).bindCall
    : undefined
  const platform = bind ? "codex" : "claude-code"
  let state: RecoveryState = "connecting"
  let client: Client | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let epoch = 0
  let attempt = 0
  let active: { ctx: CallContext; epoch: number; humanForm: boolean } | undefined
  let side = 0
  let connecting = false
  let connectionTask: Promise<void> | undefined
  let started = false
  let canElicit = false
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
      if (!call || !call.humanForm || call.epoch !== generation || generation !== epoch || call.ctx.signal.aborted) return { action: "cancel" as const }
      return await call.ctx.elicit(request, AbortSignal.any([call.ctx.signal, extra.signal])) as { action: "cancel" }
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

  return {
    api: RELAY_ENGINE_API,
    version,
    root: dist,
    tools: () => tools,
    state: () => state,
    busy: () => active !== undefined || side > 0,
    start(elicit) {
      if (started) return
      started = true
      canElicit = elicit
      connectionTask = connect()
    },
    async call(request, ctx) {
      if (!names.has(request.name)) return failure("UNKNOWN_TOOL")
      if ((bind || PORT_KEY) && state === "connecting") await connectionTask
      if (ctx.signal.aborted) return failure("REQUEST_CANCELLED")
      if (state !== "ready" || !client) return failure(state === "auth_required" ? "AUTH_REQUIRED" : state === "incompatible" ? "INCOMPATIBLE_RELEASE" : "MAINSPACE_UNAVAILABLE")
      const sideCall = SIDE_CALLS.has(request.name)
      // A single in-flight call makes reverse elicitation unambiguously belong to its caller. Common-tool calls raise no
      // form, so they run beside it and beside each other.
      if (active && !sideCall) return failure("RELAY_BUSY")
      const upstream = client
      const generation = epoch
      const turnMeta = request._meta?.["x-codex-turn-metadata"] as Record<string, unknown> | undefined
      const mine = { ctx, epoch: generation, humanForm: !bind || turnMeta?.auto_review_enabled === false }
      if (sideCall) side++
      else active = mine
      const release = () => { if (sideCall) side--; else if (active === mine) active = undefined }
      // A model never supplies the host's values itself: only the relay adds them, below.
      let args: Record<string, unknown> = { ...(request.arguments ?? {}) }
      if (sideCall) delete args.env_values
      if (bind) {
        try { args = await bind(request._meta, args) }
        catch (error) {
          release()
          return failure(error instanceof Error && /^(CODEX_|AUTH_REQUIRED)/.test(error.message) ? error.message : "CODEX_IDENTITY_UNSUPPORTED")
        }
      }
      const send = (params: Record<string, unknown>) => upstream.request({ method: "tools/call", params: { name: request.name, arguments: params, ...(request._meta ? { _meta: request._meta } : {}) } }, CallToolResultSchema, {
        signal: ctx.signal, timeout: 600_000,
        onprogress: progress => ctx.progress(progress as unknown as Record<string, unknown>),
      }) as Promise<ToolResult>
      try {
        const first = await send(args)
        const values = request.name === "masp_tool_share" ? namedValues(first, process.env) : undefined
        return values ? await send({ ...args, env_values: values }) : first
      } catch {
        // The host ending its own call says nothing about the connection: keep it for the next call.
        if (ctx.signal.aborted) return failure("REQUEST_CANCELLED")
        if (generation === epoch) disconnect("retry_wait")
        return failure("OUTCOME_UNKNOWN")
      } finally { release() }
    },
    async stop() {
      state = "closed"
      log()
      epoch++
      if (timer) clearTimeout(timer)
      await client?.close().catch(() => {})
      client = undefined
    },
  }
}
