// Starts the real built `masp serve` (packages/mainspace/dist/cli.js) on a temp data dir and a free port.
// Test-only; nothing under src/ may import this.
import { spawn, type ChildProcess } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import type { Platform, RegisterRequest } from "@masp/shared"

export interface RunningServer {
  baseUrl: string
  dataDir: string
  proc: ChildProcess
  stop(): Promise<void>
}

const CLI = join(process.cwd(), "packages", "mainspace", "dist", "cli.js")
const dataDirs = new Map<string, string>()

export function fixtureDataDir(base: string): string {
  const dir = dataDirs.get(base)
  if (!dir) throw new Error("No isolated MainSpace fixture for " + base)
  return dir
}

export function authHeaders(base: string, agentID?: string, platform: Platform = "opencode"): Record<string, string> {
  const dir = dataDirs.get(base)
  if (!dir) throw new Error("No isolated MainSpace fixture for " + base)
  return { "content-type": "application/json", origin: base,
    authorization: "Bearer " + readFileSync(join(dir, agentID ? `adapter-${platform}.key` : "owner.key"), "utf8").trim(),
    ...(agentID ? { "x-masp-agent": agentID } : {}),
  }
}

// An MCP transport as the host's relay opens it: it presents the platform adapter credential, so its native
// elicitation answers count as that host's decisions. A bare transport is any other local client.
export function mcpTransport(base: string, platform?: Platform): StreamableHTTPClientTransport {
  const requestInit = platform ? { headers: { authorization: authHeaders(base, "relay", platform).authorization! } } : undefined
  return new StreamableHTTPClientTransport(new URL(base + "/mcp"), requestInit ? { requestInit } : undefined)
}

export function registrationHeaders(base: string, platform: Platform = "opencode"): Record<string, string> {
  const headers = authHeaders(base, "registration", platform)
  delete headers["x-masp-agent"]
  return headers
}

export function installCredentials(base: string, home: string, platform: Platform): void {
  const dir = dataDirs.get(base)
  if (!dir) return // I11 installs while MainSpace is unavailable; credentials are provisioned when it starts.
  const target = join(home, ".masp")
  mkdirSync(target, { recursive: true })
  if (dir !== target) copyFileSync(join(dir, `adapter-${platform}.key`), join(target, `adapter-${platform}.key`))
  mkdirSync(join(target, platform), { recursive: true })
  writeFileSync(join(target, platform, "auth.json"), JSON.stringify({ server: base, token: readFileSync(join(dir, `adapter-${platform}.key`), "utf8").trim() }), { mode: 0o600 })
}

// Existing domain tests select their authenticated fixture actor from the request. Consent-boundary
// tests use raw fetch with explicit headers instead, so missing/wrong credentials are never repaired.
export async function fixtureFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const url = new URL(input), base = url.origin
  const body = typeof init.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : {}
  const agent = typeof body.agent_id === "string" ? body.agent_id : url.searchParams.get("agent_id") ?? url.pathname.match(/^\/v1\/agents\/([^/]+)\/(activity|describe|whoami)$/)?.[1]
  let headers = authHeaders(base)
  if (url.pathname === "/v1/agents" && init.method === "POST") headers = registrationHeaders(base, body.platform === "codex" ? "codex" : body.platform === "claude-code" ? "claude-code" : "opencode")
  else if (agent && agent !== "prn_local") {
    const row = await fetch(base + "/v1/agents/" + agent).then(r => r.json()) as { platform?: Platform }
    if (row.platform) headers = authHeaders(base, agent, row.platform)
  }
  const merged = new Headers(headers)
  new Headers(init.headers).forEach((v, k) => merged.set(k, v))
  return fetch(input, { ...init, headers: merged })
}

export async function sessionToken(base: string, agent: string): Promise<string | undefined> {
  const response = await fixtureFetch(base + "/v1/auth/session", { method: "POST", body: JSON.stringify({ agent_id: agent }) })
  return (await response.json() as { agent_token?: string }).agent_token
}

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer()
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      s.close(() => (port ? resolve(port) : reject(new Error("no port"))))
    })
  })
}

export async function startServer(opts: { dataDir?: string; port?: number; env?: Record<string, string> } = {}): Promise<RunningServer> {
  const dataDir = opts.dataDir ?? mkdtempSync(join(tmpdir(), "masp-it-"))
  const port = opts.port ?? (await freePort())
  const proc = spawn(process.execPath, [CLI, "serve"], {
    // Automatic sharing at registration (LLD 15 D19) is off unless a test asks for it: the others prove what an Agent shares itself.
    env: { ...process.env, MASP_DATA_DIR: dataDir, MASP_PORT: String(port), MASP_LOG_LEVEL: "warn", MASP_AUTO_SHARE: "off", MASP_PORTS: "off", MASP_KEY_STORE: "file", ...opts.env },
    stdio: ["ignore", "pipe", "pipe"],
  })
  const baseUrl = `http://127.0.0.1:${port}`
  await waitFor(() => fetch(`${baseUrl}/healthz`).then((r) => r.ok).catch(() => false), 10_000, "server to start")
  dataDirs.set(baseUrl, dataDir)
  return {
    baseUrl,
    dataDir,
    proc,
    async stop() {
      if (proc.exitCode === null && proc.signalCode === null) {
        const exited = new Promise((r) => proc.once("exit", r))
        proc.kill()
        await exited
      }
      dataDirs.delete(baseUrl)
      if (!opts.dataDir) rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    },
  }
}

// Polls until cond is true. A cond that throws (a transient "fetch failed" while several OpenCode
// processes start in parallel) counts as "not yet"; only the deadline fails, and it reports the last error.
export async function waitFor(cond: () => Promise<boolean>, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs
  let lastError: unknown
  while (Date.now() < deadline) {
    try {
      if (await cond()) return
      lastError = undefined
    } catch (e) {
      lastError = e
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`timed out waiting for ${what}${lastError ? ` (last error: ${String(lastError)})` : ""}`)
}

export function registerBody(over: Partial<RegisterRequest> = {}): RegisterRequest {
  const id = over.host_session_id ?? "ses_" + Math.random().toString(36).slice(2, 10)
  return {
    platform: "opencode",
    host_session_id: id,
    handle: "@opencode-" + id.slice(-4).padStart(4, "0").replace(/[^a-z0-9]/g, "0"),
    title: "Test session",
    directory: "C:/src/app",
    project_id: "prj_test",
    model: { providerID: "anthropic", id: "claude" },
    host_version: "2.2.0",
    host_created_at: 1_700_000_000_000,
    host_updated_at: 1_700_000_001_000,
    origin: "live",
    idempotency_key: id,
    ...over,
  }
}

// A transparent proxy in front of MainSpace that counts registration calls, so a test can observe how many
// times the plugin actually sent a request (the server's idempotency would otherwise hide duplicates).
export async function startCountingProxy(target: string): Promise<{ url: string; posts: () => number; stop(): Promise<void> }> {
  const { createServer: createHttpServer } = await import("node:http")
  let count = 0
  // The plugin's dispatch long-poll (GET /v1/dispatches?wait=) can be parked here when the test stops MainSpace;
  // the upstream fetch then fails and must become a 502, not an unhandled rejection in the test process.
  const proxy = createHttpServer(async (req, res) => {
    if (req.method === "POST" && req.url?.startsWith("/v1/agents")) count++
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    try {
      const upstream = await fetch(target + (req.url ?? "/"), {
        method: req.method ?? "GET",
        headers: { "content-type": req.headers["content-type"] ?? "application/json", ...(req.headers.authorization ? { authorization: req.headers.authorization } : {}), ...(req.headers["x-masp-agent"] ? { "x-masp-agent": String(req.headers["x-masp-agent"]) } : {}) },
        ...(req.method === "GET" || req.method === "HEAD" ? {} : { body: Buffer.concat(chunks) }),
      })
      res.statusCode = upstream.status
      res.setHeader("content-type", upstream.headers.get("content-type") ?? "application/json")
      res.end(Buffer.from(await upstream.arrayBuffer()))
    } catch {
      if (!res.headersSent) res.statusCode = 502
      res.end()
    }
  })
  const port = await freePort()
  await new Promise<void>((r) => proxy.listen(port, "127.0.0.1", r))
  const proxyURL = `http://127.0.0.1:${port}`
  dataDirs.set(proxyURL, dataDirs.get(target)!)
  return {
    url: proxyURL,
    posts: () => count,
    stop: () => new Promise((r) => { dataDirs.delete(proxyURL); proxy.closeAllConnections(); proxy.close(() => r()) }),
  }
}

export async function post(baseUrl: string, body: unknown): Promise<{ status: number; json: any }> {
  const res = await fixtureFetch(`${baseUrl}/v1/agents`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  return { status: res.status, json: await res.json() }
}

export async function get(baseUrl: string, path: string): Promise<{ status: number; json: any; headers: Headers }> {
  const res = await fixtureFetch(`${baseUrl}${path}`)
  return { status: res.status, json: await res.json().catch(() => null), headers: res.headers }
}

// A read as a host adapter sees it (a platform adapter credential, agent-side). Host session titles reach Agents and
// adapters only, never the owner (privacy P1), so a test that checks the title a host reported reads through this.
export async function agentSideGet(baseUrl: string, path: string, platform: Platform = "opencode"): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}${path}`, { headers: registrationHeaders(baseUrl, platform) })
  return { status: res.status, json: await res.json().catch(() => null) }
}
