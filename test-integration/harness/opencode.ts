// The OpenCode harness: drives a real OpenCode service (pinned @opencode/cli) with the plugin loaded by path.
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { parse } from "jsonc-parser"
import { findOpenCode, makeHome, removeHome, startOpenCode, type OpenCodeHome, type RunningOpenCode } from "../helpers/opencode.js"
import type { AdapterHarness, HostSession, Rig, Seed } from "./harness.js"
import { installCredentials } from "../helpers/server.js"
import { recordOutcome } from "../helpers/approval-outcome.js"

const CLI = join(process.cwd(), "packages", "mainspace", "dist", "cli.js")

class OpenCodeRig implements Rig {
  recordOutcome(base: string, agentID: string, id: string, decision: "approve_once" | "deny", collect = false): void {
    recordOutcome(base, agentID, id, decision, "opencode.permission", collect)
  }
  readonly home: string
  readonly projectA: string
  readonly projectB: string
  private oc: RunningOpenCode | undefined
  private readonly env: NodeJS.ProcessEnv

  constructor(private readonly h: OpenCodeHome) {
    this.home = h.home
    this.projectA = h.project
    this.projectB = h.project2
    this.env = { ...process.env, HOME: h.home, USERPROFILE: h.home, XDG_CONFIG_HOME: join(h.home, ".config"), MASP_DATA_DIR: join(h.home, ".masp") }
  }

  private async running(): Promise<RunningOpenCode> {
    if (!this.oc) this.oc = await startOpenCode(this.h)
    return this.oc
  }

  private async restart(): Promise<RunningOpenCode> {
    await this.oc?.stop()
    this.oc = undefined
    return this.running()
  }

  async seed(seeds: Seed[]): Promise<HostSession[]> {
    // Before install the config has no plugin, so these sessions are history, not live registrations.
    if (!existsSync(join(this.h.configDir, "opencode.jsonc"))) this.h.writeEmptyConfig()
    const oc = await this.running()
    const out: HostSession[] = []
    for (const s of seeds) {
      const directory = s.directory ?? this.projectA
      const created = await oc.createSession(s.title, s.parent?.id, directory)
      out.push({ id: created.id, directory })
      await new Promise((r) => setTimeout(r, 20)) // distinct time.created, so "oldest first" is observable
    }
    return out
  }

  async install(serverUrl: string, opts?: { activate?: string[] }): Promise<void> {
    installCredentials(serverUrl, this.home, "opencode")
    const setup = this.masp("setup", "--platform", "opencode", "--server", serverUrl, "--no-service", "--no-restart", "--no-open")
    if (setup.code !== 0) throw new Error(setup.out)
    const oc = await this.restart()
    for (const dir of [this.projectA, ...(opts?.activate ?? [])]) await oc.activateLocation(dir)
  }

  async openSession(title: string, directory = this.projectA): Promise<HostSession> {
    const oc = await this.running()
    const s = await oc.createSession(title, undefined, directory)
    return { id: s.id, directory }
  }

  async spawnSubagent(parent: HostSession, title: string): Promise<HostSession> {
    const oc = await this.running()
    const s = await oc.createSession(title, parent.id, parent.directory)
    return { id: s.id, directory: parent.directory }
  }

  // A prompt makes OpenCode assemble a model request (session.* events fire, the context hook runs) even with no
  // provider configured; the plugin reports it as activity. Leaves the title alone, so tests can assert on it.
  async act(s: HostSession): Promise<void> {
    await this.prompt(s, "ping")
  }

  async rename(s: HostSession, title: string): Promise<void> {
    await (await this.running()).renameSession(s.id, title, s.directory)
  }

  // A prompt makes OpenCode assemble a model request, which fires the plugin's context hook (D6 + the work line)
  // even when no provider is configured (spike S5). The assembled system prompt is not exposed over the API.
  async prompt(s: HostSession, text: string): Promise<string | undefined> {
    const oc = await this.running()
    const res = await fetch(`${oc.baseUrl}/api/session/${encodeURIComponent(s.id)}/prompt?location[directory]=${encodeURIComponent(s.directory)}`, {
      method: "POST",
      headers: oc.headers,
      body: JSON.stringify({ text }),
    })
    if (!res.ok) throw new Error(`prompt: ${res.status} ${await res.text()}`)
    await new Promise((r) => setTimeout(r, 1_500))   // the hook runs as the request is built
    return undefined
  }

  // The latest synthetic message the plugin put on the session (D8), through the service API.
  async lastModelInput(s: HostSession): Promise<string | undefined> {
    return (await this.modelInputs(s))[0]
  }

  async modelInputs(s: HostSession): Promise<string[]> {
    const oc = await this.running()
    const res = await fetch(`${oc.baseUrl}/api/session/${encodeURIComponent(s.id)}/message?location[directory]=${encodeURIComponent(s.directory)}&limit=20`, { headers: oc.headers })
    if (!res.ok) return []
    const body = (await res.json()) as { data?: { type: string; payload?: { text?: string }; text?: string; content?: { type: string; text?: string }[] }[] }
    const synthetic = (body.data ?? []).filter((m) => m.type === "synthetic")
    const text = (m: (typeof synthetic)[number]) => m.payload?.text ?? m.text ?? m.content?.find((c) => c.type === "text")?.text
    return synthetic.map(text).filter((t): t is string => t !== undefined)
  }

  async finishTurn(): Promise<undefined> {
    return undefined
  }

  async modelContext(_s: HostSession, agentID: string): Promise<string | undefined> {
    return [...(await this.running()).modelRequests()].reverse().find(text => text.includes(agentID))
  }

  // The real in-process tool handler, bound to the session, through the plugin's RPC.
  async callTool(s: HostSession, name: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const oc = await this.running()
    const res = await fetch(`${oc.baseUrl}/api/rpc/masp/tool?location[directory]=${encodeURIComponent(s.directory)}`, {
      method: "POST",
      headers: oc.headers,
      body: JSON.stringify({ input: { sessionID: s.id, name, input } }),
    })
    const body = (await res.json().catch(() => ({}))) as { data?: { output?: Record<string, unknown> } & Record<string, unknown>; output?: Record<string, unknown> }
    if (!res.ok) throw new Error(`rpc masp.tool: ${res.status} ${JSON.stringify(body).slice(0, 200)}`)
    return (body.data?.output ?? body.output ?? body.data ?? body) as Record<string, unknown>
  }

  async allowAllTools(s: HostSession): Promise<void> {
    const oc = await this.running()
    const res = await fetch(`${oc.baseUrl}/api/session/${s.id}`, { method: "PATCH", headers: oc.headers, body: JSON.stringify({ permissions: [{ action: "*", resource: "*", effect: "allow" }] }) })
    if (!res.ok) throw new Error(`session permission rules: ${res.status} ${await res.text()}`)
  }

  async consentPrompts(s: HostSession): Promise<{ id: string; text: string }[]> {
    const oc = await this.running()
    const res = await fetch(`${oc.baseUrl}/api/session/${s.id}/permission`, { headers: oc.headers })
    if (!res.ok) throw new Error(`permission list: ${res.status} ${await res.text()}`)
    const body = await res.json() as { data: { id: string; action: string; resources: string[]; metadata?: unknown }[] }
    return body.data.filter(p => p.action === "masp.consent").map(p => ({ id: p.id, text: JSON.stringify(p) }))
  }

  async replyConsent(s: HostSession, id: string, decision: "approve" | "deny"): Promise<void> {
    const oc = await this.running()
    const res = await fetch(`${oc.baseUrl}/api/session/${s.id}/permission/${id}/reply`, { method: "POST", headers: oc.headers, body: JSON.stringify({ decision: decision === "approve" ? "once" : "reject" }) })
    if (!res.ok) throw new Error(`permission reply: ${res.status} ${await res.text()}`)
  }

  seedForeignConfig(): void {
    writeFileSync(join(this.h.configDir, "opencode.jsonc"), `{
  "$schema": "https://opencode.ai/config.json",
  // keep me
  "mcp": { "servers": { "other": { "type": "remote", "url": "https://example.invalid/mcp", }, }, },
}
`)
  }

  configText(): string {
    return readFileSync(join(this.h.configDir, "opencode.jsonc"), "utf8")
  }

  ourEntries(): number {
    const cfg = parse(this.configText(), [], { allowTrailingComma: true }) as { plugins?: (string | { package: string })[] }
    return (cfg.plugins ?? []).filter((p) => /[\\/]\.masp[\\/]opencode\/?$/.test((typeof p === "string" ? p : p.package).replace(/\\/g, "/"))).length
  }

  masp(...args: string[]): { code: number; out: string } {
    try {
      return { code: 0, out: execFileSync(process.execPath, [CLI, ...args], { env: this.env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) }
    } catch (e) {
      const err = e as { status: number; stdout: string }
      return { code: err.status, out: err.stdout }
    }
  }

  adapterFilesPresent(): boolean {
    return existsSync(join(this.home, ".masp", "opencode", "index.js")) && existsSync(join(this.home, ".masp", "opencode", "package.json"))
  }

  toolsConfigured(): boolean {
    return this.adapterFilesPresent()   // the tools live inside the plugin
  }

  async adapterActive(): Promise<boolean> {
    const oc = await this.restart()
    await oc.activateLocation(this.projectA)
    const masp = (await oc.pluginState(this.projectA)).data.find((p) => p.id === "masp") as
      | { source: { type: string; path: string }; state: { status: string } }
      | undefined
    return (
      masp?.source.type === "local" &&
      masp.source.path.replace(/\\/g, "/").toLowerCase() === join(this.home, ".masp", "opencode").replace(/\\/g, "/").toLowerCase() &&
      masp.state.status === "active"
    )
  }

  async close(): Promise<void> {
    await this.oc?.stop()
    removeHome(this.h)
  }

  async pauseDelivery(): Promise<void> {
    await this.oc?.stop()
    this.oc = undefined
  }
}

export const opencode: AdapterHarness = {
  platform: "opencode",
  available: () => Boolean(findOpenCode()),
  open: async () => new OpenCodeRig(makeHome()),
}
