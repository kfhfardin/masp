// Starts an isolated OpenCode service (own HOME, config, and database) with an optional plugin config.
// Test-only; nothing under src/ may import this. Skips cleanly when no OpenCode CLI is available.
import { spawn, type ChildProcess } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { freePort, waitFor } from "./server.js"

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
  configDir: string
  writePluginConfig(maspServer: string): void
}

// One isolated home can be reused across several service starts (I10 seeds, stops, reconfigures, restarts).
export function makeHome(): OpenCodeHome {
  const home = mkdtempSync(join(tmpdir(), "masp-oc-"))
  const project = join(home, "proj")
  const configDir = join(home, ".config", "opencode")
  mkdirSync(project, { recursive: true })
  mkdirSync(configDir, { recursive: true })
  writeFileSync(join(project, "README.md"), "integration test project\n")
  return {
    home,
    project,
    configDir,
    writePluginConfig(maspServer) {
      const pluginDir = join(process.cwd(), "packages", "opencode-masp").replace(/\\/g, "/")
      writeFileSync(
        join(configDir, "opencode.jsonc"),
        JSON.stringify({ plugins: [{ package: pluginDir, options: { server: maspServer } }] }, null, 2),
      )
    },
  }
}

export interface RunningOpenCode {
  baseUrl: string
  headers: Record<string, string>
  proc: ChildProcess
  createSession(title: string, parentID?: string): Promise<{ id: string; time: { created: number } }>
  listSessions(): Promise<{ id: string }[]>
  activateLocation(): Promise<void>
  pluginState(): Promise<{ data: { id: string; source: unknown; state: unknown }[] }>
  stop(): Promise<void>
  logText(): string
}

export async function startOpenCode(homeDir: OpenCodeHome): Promise<RunningOpenCode> {
  const bin = findOpenCode()
  if (!bin) throw new Error("OpenCode CLI not found; set OPENCODE_BIN")
  const port = await freePort()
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
      OPENCODE_PASSWORD: PASSWORD,
    },
    stdio: ["ignore", "pipe", "pipe"],
  })
  const baseUrl = `http://127.0.0.1:${port}`
  const headers = {
    authorization: "Basic " + Buffer.from(`opencode:${PASSWORD}`).toString("base64"),
    "content-type": "application/json",
  }
  await waitFor(() => fetch(`${baseUrl}/api/info`, { headers }).then((r) => r.ok).catch(() => false), 30_000, "opencode to start")
  const loc = `location[directory]=${encodeURIComponent(homeDir.project)}`

  return {
    baseUrl,
    headers,
    proc,
    async createSession(title, parentID) {
      const res = await fetch(`${baseUrl}/api/session`, {
        method: "POST",
        headers,
        body: JSON.stringify({ location: { directory: homeDir.project }, title, ...(parentID ? { parentID } : {}) }),
      })
      if (!res.ok) throw new Error(`create session: ${res.status} ${await res.text()}`)
      return ((await res.json()) as { data: { id: string; time: { created: number } } }).data
    },
    async listSessions() {
      const res = await fetch(`${baseUrl}/api/session?${loc}&limit=100`, { headers })
      const body = (await res.json()) as { data: { id: string }[] }
      return body.data
    },
    // Loads the location's plugin runtime. Creating a session over the API does not do this by itself.
    async activateLocation() {
      await waitFor(async () => {
        const res = await fetch(`${baseUrl}/api/plugin?${loc}`, { headers })
        if (!res.ok) return false
        const body = (await res.json()) as { data: { id: string; state?: { status?: string } }[] }
        const masp = body.data.find((p) => p.id === "masp")
        return masp?.state?.status === "active"
      }, 60_000, "the masp plugin to become active")
    },
    async pluginState() {
      const res = await fetch(`${baseUrl}/api/plugin?${loc}`, { headers })
      return (await res.json()) as { data: { id: string; source: unknown; state: unknown }[] }
    },
    async stop() {
      const exited = new Promise((r) => proc.once("exit", r))
      if (process.platform === "win32" && proc.pid) {
        // The .cmd shim spawns the real process; kill the whole tree or the database stays locked.
        await new Promise((r) => spawn("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { stdio: "ignore" }).once("exit", r))
      } else {
        proc.kill()
      }
      await exited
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
  rmSync(h.home, { recursive: true, force: true })
}
