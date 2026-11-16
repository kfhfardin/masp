// Starts an isolated OpenCode service (own HOME, config, and database) with an optional plugin config.
// Test-only; nothing under src/ may import this. Skips cleanly when no OpenCode CLI is available.
import { spawn, type ChildProcess } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createServer as httpServer } from "node:http"
import { parse } from "jsonc-parser"
import { freePort, waitFor, installCredentials } from "./server.js"

const PASSWORD = "masp-it"

// Prefers the pinned @opencode/cli dev dependency (same version as the @opencode/plugin SDK the plugin is
// built against), then an explicit OPENCODE_BIN, then a desktop-bundled CLI.
export function findOpenCode(): string | undefined {
  const bin = join(process.cwd(), "node_modules", ".bin", process.platform === "win32" ? "opencode.cmd" : "opencode")
  const candidates = [
    bin,
    process.env.OPENCODE_BIN,
    join(process.env.LOCALAPPDATA ?? "", "Programs", "@opencodedesktop", "resources", "opencode-cli.exe"),
  ]
  return candidates.find((c) => c && existsSync(c))
}

export interface OpenCodeHome {
  home: string
  project: string
  project2: string
  configDir: string
  writePluginConfig(maspServer: string): void
  writeEmptyConfig(): void
}

// One isolated home can be reused across several service starts (I10 seeds, stops, reconfigures, restarts).
export function makeHome(): OpenCodeHome {
  const home = mkdtempSync(join(tmpdir(), "masp-oc-"))
  const project = join(home, "proj")
  const project2 = join(home, "proj2")
  const configDir = join(home, ".config", "opencode")
  for (const p of [project, project2]) {
    mkdirSync(p, { recursive: true })
    writeFileSync(join(p, "README.md"), "integration test project\n")
  }
  mkdirSync(configDir, { recursive: true })
  const configFile = join(configDir, "opencode.jsonc")
  return {
    home,
    project,
    project2,
    configDir,
    writePluginConfig(maspServer) {
      installCredentials(maspServer, home, "opencode")
      const pluginDir = join(process.cwd(), "packages", "adapters", "opencode").replace(/\\/g, "/")
      writeFileSync(configFile, JSON.stringify({ plugins: [{ package: pluginDir, options: { server: maspServer } }] }, null, 2))
    },
    writeEmptyConfig() {
      writeFileSync(configFile, JSON.stringify({ plugins: [] }, null, 2))
    },
  }
}

export interface RunningOpenCode {
  baseUrl: string
  headers: Record<string, string>
  proc: ChildProcess
  createSession(title: string, parentID?: string, directory?: string): Promise<{ id: string; time: { created: number } }>
  renameSession(id: string, title: string, directory?: string): Promise<void>
  listSessions(directory?: string): Promise<{ id: string }[]>
  activateLocation(directory?: string): Promise<void>
  waitForPluginGone(directory?: string): Promise<void>
  pluginState(directory?: string): Promise<{ data: { id: string; source: unknown; state: unknown }[] }>
  stop(): Promise<void>
  logText(): string
  modelRequests(): readonly string[]
  holdModel(text: string): () => void
  // LLD 11: the usage the loopback model reports from now on (OpenAI chat completions: cached tokens inside prompt_tokens).
  setUsage(usage: { prompt_tokens: number; completion_tokens: number; cached_tokens: number } | undefined): void
}

export async function startOpenCode(homeDir: OpenCodeHome, extraEnv: NodeJS.ProcessEnv = {}): Promise<RunningOpenCode> {
  const bin = findOpenCode()
  if (!bin) throw new Error("OpenCode CLI not found; set OPENCODE_BIN")
  const port = await freePort()
  // Keep model traffic local and deterministic. A real/free default model can consume invitations and
  // issue tool calls before the test does; isolation of HOME alone does not disable hosted free models.
  const requests: string[] = []
  const holds = new Map<string, { wait: Promise<void>; release: () => void }>()
  let usage: { prompt_tokens: number; completion_tokens: number; cached_tokens: number } | undefined
  const model = httpServer(async (req, res) => {
    const parts: Buffer[] = []
    for await (const part of req) parts.push(Buffer.from(part))
    const body = Buffer.concat(parts).toString("utf8")
    requests.push(body)
    for (const [text, hold] of holds) if (body.includes(text)) await hold.wait
    res.writeHead(200, { "content-type": "text/event-stream" })
    const chunk = (delta: object, finish_reason: string | null) => ({ id: "chatcmpl-test", object: "chat.completion.chunk", created: 0, model: "test", choices: [{ index: 0, delta, finish_reason }] })
    // A compaction request asks for OpenCode's summary template; answer with one of its headings so the real
    // compaction completes (I45). Every other request gets the plain deterministic reply.
    const content = body.includes("<template>") && body.includes("## Objective") ? ["## Objective", "Continue the fixture task.", "## Work State", "Compacted by the test."].join("\n") : "OK"
    const tail = usage ? `data: ${JSON.stringify({ id: "chatcmpl-test", object: "chat.completion.chunk", created: 0, model: "test", choices: [], usage: { prompt_tokens: usage.prompt_tokens, completion_tokens: usage.completion_tokens, total_tokens: usage.prompt_tokens + usage.completion_tokens, prompt_tokens_details: { cached_tokens: usage.cached_tokens } } })}\n\n` : ""
    res.end(`data: ${JSON.stringify(chunk({ role: "assistant", content }, null))}\n\ndata: ${JSON.stringify(chunk({}, "stop"))}\n\n${tail}data: [DONE]\n\n`)
  })
  await new Promise<void>(resolve => model.listen(0, "127.0.0.1", resolve))
  const address = model.address()
  if (!address || typeof address === "string") throw new Error("mock model did not bind")
  const configPath = join(homeDir.configDir, "opencode.jsonc")
  const config = existsSync(configPath) ? parse(readFileSync(configPath, "utf8")) as Record<string, unknown> : {}
  writeFileSync(configPath, JSON.stringify({ ...config, model: "masp-test/test", providers: { "masp-test": { name: "Local test model", package: "@opencode/ai/providers/openai-compatible", settings: { apiKey: "local-test-only", baseURL: `http://127.0.0.1:${address.port}/v1` }, models: { test: { name: "Local test", limit: { context: 128000, output: 1000 } } } } } }))
  const proc = spawn(bin, ["serve", "--hostname", "127.0.0.1", "--port", String(port)], {
    cwd: homeDir.project,
    shell: process.platform === "win32" && bin.endsWith(".cmd"),
    env: {
      ...process.env,
      HOME: homeDir.home,
      USERPROFILE: homeDir.home,
      XDG_CONFIG_HOME: join(homeDir.home, ".config"),
      XDG_DATA_HOME: join(homeDir.home, ".local", "share"),
      XDG_CACHE_HOME: join(homeDir.home, ".cache"),
      XDG_STATE_HOME: join(homeDir.home, ".local", "state"),
      MASP_DATA_DIR: join(homeDir.home, ".masp"),
      OPENCODE_PASSWORD: PASSWORD,
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  })
  const baseUrl = `http://127.0.0.1:${port}`
  const headers = {
    authorization: "Basic " + Buffer.from(`opencode:${PASSWORD}`).toString("base64"),
    "content-type": "application/json",
  }
  await waitFor(() => fetch(`${baseUrl}/api/info`, { headers }).then((r) => r.ok).catch(() => false), 30_000, "opencode to start")
  const loc = (directory: string) => `location[directory]=${encodeURIComponent(directory)}`
  const plugins = async (directory: string) => {
    const res = await fetch(`${baseUrl}/api/plugin?${loc(directory)}`, { headers })
    if (!res.ok) return undefined
    return (await res.json()) as { data: { id: string; source: unknown; state: { status?: string } }[] }
  }

  return {
    baseUrl,
    headers,
    modelRequests: () => requests,
    setUsage(next) { usage = next },
    holdModel(text) {
      let release!: () => void
      const wait = new Promise<void>(resolve => { release = resolve })
      holds.set(text, { wait, release })
      return () => { holds.delete(text); release() }
    },
    proc,
    async createSession(title, parentID, directory = homeDir.project) {
      const res = await fetch(`${baseUrl}/api/session`, {
        method: "POST",
        headers,
        body: JSON.stringify({ location: { directory }, title, ...(parentID ? { parentID } : {}) }),
      })
      if (!res.ok) throw new Error(`create session: ${res.status} ${await res.text()}`)
      return ((await res.json()) as { data: { id: string; time: { created: number } } }).data
    },
    // OpenCode emits session.renamed for this, the same event it emits when it names a session after its first exchange.
    async renameSession(id: string, title: string, directory = homeDir.project) {
      const res = await fetch(`${baseUrl}/api/session/${encodeURIComponent(id)}?${loc(directory)}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ title }),
      })
      if (!res.ok) throw new Error(`rename session: ${res.status} ${await res.text()}`)
    },
    async listSessions(directory = homeDir.project) {
      const res = await fetch(`${baseUrl}/api/session?${loc(directory)}&limit=100`, { headers })
      const body = (await res.json()) as { data: { id: string }[] }
      return body.data
    },
    // Loads the location's plugin runtime. Creating a session over the API does not do this by itself.
    async activateLocation(directory = homeDir.project) {
      await waitFor(async () => {
        const body = await plugins(directory)
        return body?.data.find((p) => p.id === "masp")?.state?.status === "active"
      }, 60_000, "the masp plugin to become active")
    },
    async waitForPluginGone(directory = homeDir.project) {
      await waitFor(async () => {
        const body = await plugins(directory)
        return body !== undefined && !body.data.some((p) => p.id === "masp" && p.state?.status === "active")
      }, 60_000, "the masp plugin to unload")
    },
    async pluginState(directory = homeDir.project) {
      return (await plugins(directory)) ?? { data: [] }
    },
    async stop() {
      for (const hold of holds.values()) hold.release()
      holds.clear()
      const alive = proc.exitCode === null && proc.signalCode === null
      const exited = alive ? new Promise((r) => proc.once("exit", r)) : Promise.resolve()
      if (alive && process.platform === "win32" && proc.pid) {
        // The .cmd shim spawns the real process; kill the whole tree or the database stays locked.
        await new Promise((r) => spawn("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { stdio: "ignore" }).once("exit", r))
      } else if (alive) {
        proc.kill()
      }
      await exited
      model.closeAllConnections()
      await new Promise<void>(resolve => model.close(() => resolve()))
      await new Promise((r) => setTimeout(r, 300))
    },
    logText(): string {
      const dir = join(homeDir.home, ".local", "share", "opencode", "log")
      if (!existsSync(dir)) return ""
      return readdirSync(dir)
        .filter((f) => f.endsWith(".log"))
        .map((f) => readFileSync(join(dir, f), "utf8"))
        .join("\n")
    },
  }
}

export function removeHome(h: OpenCodeHome): void {
  // Windows can release SQLite/WAL handles just after the service process exits.
  rmSync(h.home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}
