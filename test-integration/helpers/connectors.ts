// Fixtures for the connector catalog (LLD 15): a home directory holding each host's own MCP configuration, as MainSpace
// reads it, and requests as an Agent's adapter or the owner sends them. Test-only; nothing under src/ may import this.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Platform } from "@masp/shared"
import { authHeaders, registerBody, registrationHeaders } from "./server.js"

export const FAKE_CONNECTOR = join(process.cwd(), "test-integration", "helpers", "fake-connector.mjs")

export type HostHome = { home: string; env: Record<string, string>; claude(servers: Record<string, unknown>): void; codex(toml: string): void; log: string; started(): { argv: string[]; cwd: string; env: Record<string, string> }[] }

/** A home with no host configuration yet. `env` points a spawned MainSpace at it on every operating system. */
export function hostHome(): HostHome {
  const home = mkdtempSync(join(tmpdir(), "masp-hosts-"))
  mkdirSync(join(home, ".codex"), { recursive: true })
  const log = join(home, "connector.log")
  return {
    home, log,
    env: { HOME: home, USERPROFILE: home, CODEX_HOME: "" },
    claude: (servers) => writeFileSync(join(home, ".claude.json"), JSON.stringify({ mcpServers: servers })),
    codex: (toml) => writeFileSync(join(home, ".codex", "config.toml"), toml),
    started: () => { try { return readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as { argv: string[]; cwd: string; env: Record<string, string> }) } catch { return [] } },
  }
}

/** A Claude Code entry that runs the fake connector with these tools and further arguments. */
export const fakeEntry = (log: string, tools: string[], more: { args?: string[]; env?: Record<string, string> } = {}) => ({ command: process.execPath, args: [FAKE_CONNECTOR, `--tools=${tools.join(",")}`, `--log=${log}`, ...(more.args ?? [])], env: more.env ?? {} })

export async function registerAgent(base: string, platform: Platform, name: string, directory: string): Promise<string> {
  const r = await fetch(base + "/v1/agents", { method: "POST", headers: registrationHeaders(base, platform), body: JSON.stringify({ ...registerBody({ platform, host_session_id: name, handle: "@" + name }), directory, host_created_at: Date.now(), host_updated_at: Date.now() }) })
  if (!r.ok) throw new Error(`register ${name}: HTTP ${r.status} ${await r.text()}`)
  return ((await r.json()) as { agent_id: string }).agent_id
}

type Answer = { status: number; body: Record<string, unknown> }
const answer = async (r: Response): Promise<Answer> => ({ status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, unknown> })

/** A share as the Agent's own host adapter sends it: the adapter credential and the Agent's bound identity. */
export const shareAs = async (base: string, agentID: string, platform: Platform, body: Record<string, unknown>): Promise<Answer> =>
  answer(await fetch(base + "/v1/connectors/share", { method: "POST", headers: authHeaders(base, agentID, platform), body: JSON.stringify(body) }))

/** A request with the owner's credential. */
export const asOwner = async (base: string, path: string, body?: unknown, method = body === undefined ? "GET" : "POST"): Promise<Answer> =>
  answer(await fetch(base + path, { method, headers: authHeaders(base), ...(body === undefined ? {} : { body: JSON.stringify(body) }) }))
