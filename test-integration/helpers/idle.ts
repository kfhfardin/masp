// LLD 13 fixtures (I62–I64): a MainSpace whose warm window and cache lifetime are shortened so an idle period lasts
// seconds, and a real OpenCode with the plugin against it. Test-only; nothing under src/ may import this.
//
// Timers: the cache lifetime is 60 s (warm until 30 s after the last request), the keep-alive margin 50 s, so each warm
// deadline is 10 s after the last request; with a 25 s window the plan is one keep-alive at 10 s and the close-out at 20 s
// (§5). The added-token budget is lifted to 100% because a test Agent has consumed little (the 1% case is unit-tested).
import { authHeaders, post, registerBody, startServer, waitFor, type RunningServer } from "./server.js"
import { makeHome, removeHome, startOpenCode, type ModelReply, type ModelUsage, type OpenCodeHome, type RunningOpenCode } from "./opencode.js"
import { reportUsage, usageSample } from "./usage.js"

export const LIFE_MS = 10_000

export function idleEnv(over: Record<string, string> = {}): Record<string, string> {
  return { MASP_CACHE_TTL_DEFAULT_S: "60", MASP_KEEPALIVE_MARGIN_S: "50", MASP_WARM_WINDOW_S: "25", MASP_IDLE_MIN_CONTEXT: "20000", MASP_ADDED_BUDGET_PCT: "100", MASP_OPT_COMPACT_FLOOR_SHARE: "0.1", ...over }
}

// A large context (62k) for every request, unless the body names an Agent listed as small (1k).
export const LARGE: ModelUsage = { prompt_tokens: 62_000, completion_tokens: 50, cached_tokens: 60_000 }
const SMALL: ModelUsage = { prompt_tokens: 1_000, completion_tokens: 50, cached_tokens: 0 }

export interface IdleRig {
  server: RunningServer
  oc: RunningOpenCode
  home: OpenCodeHome
  small: Set<string>
  session(title: string, parentID?: string): Promise<{ id: string; agentID: string }>
  // The session's tool calls run without a permission prompt (the fixture's model is scripted).
  allowTools(sessionID: string): Promise<void>
  // A user prompt; resolves once its model request has been sent.
  prompt(sessionID: string, text: string): Promise<void>
  requestsOf(agentID: string, ...texts: string[]): string[]
  events(agentID: string, type: "agent.kept_warm" | "agent.closed_out"): Promise<{ outcome: string; reason?: string }[]>
  messages(sessionID: string): Promise<{ type: string; status?: string }[]>
  stop(): Promise<void>
}

export async function startIdleRig(env: Record<string, string>): Promise<IdleRig> {
  const server = await startServer({ env })
  const home = makeHome()
  home.writePluginConfig(server.baseUrl)
  const oc = await startOpenCode(home)
  await oc.activateLocation(home.project)
  const small = new Set<string>()
  oc.setUsage(body => [...small].some(id => body.includes(id)) ? SMALL : LARGE)
  await seedReturns(server.baseUrl)
  const loc = `location[directory]=${encodeURIComponent(home.project)}`
  const agentOf = async (sessionID: string) => {
    const r = await fetch(`${server.baseUrl}/v1/agents?limit=200`, { headers: authHeaders(server.baseUrl) })
    return ((await r.json()) as { agents: { agent_id: string; host_session_id: string }[] }).agents.find(a => a.host_session_id === sessionID)?.agent_id
  }
  return {
    server, oc, home, small,
    async session(title, parentID) {
      const s = await oc.createSession(title, parentID, home.project)
      await waitFor(async () => Boolean(await agentOf(s.id)), 20_000, "registered " + title)
      return { id: s.id, agentID: (await agentOf(s.id))! }
    },
    async allowTools(sessionID) {
      const r = await fetch(`${oc.baseUrl}/api/session/${sessionID}`, { method: "PATCH", headers: oc.headers, body: JSON.stringify({ permissions: [{ action: "*", resource: "*", effect: "allow" }] }) })
      if (!r.ok) throw new Error(`session permission rules: ${r.status} ${await r.text()}`)
    },
    async prompt(sessionID, text) {
      const before = oc.modelRequests().filter(b => b.includes(text)).length
      const r = await fetch(`${oc.baseUrl}/api/session/${encodeURIComponent(sessionID)}/prompt?${loc}`, { method: "POST", headers: oc.headers, body: JSON.stringify({ text }) })
      if (!r.ok) throw new Error(`prompt: ${r.status} ${await r.text()}`)
      await waitFor(async () => oc.modelRequests().filter(b => b.includes(text)).length > before, 20_000, "model request for " + text)
    },
    // Primary requests only (they carry tools); OpenCode's title request does not.
    requestsOf: (agentID, ...texts) => oc.modelRequests().filter(b => b.includes(agentID) && b.includes("\"tools\"") && texts.every(t => b.includes(t))),
    async events(agentID, type) {
      const r = await fetch(`${server.baseUrl}/v1/events?limit=1000&type=${type}&subject_id=${agentID}`, { headers: authHeaders(server.baseUrl) })
      return ((await r.json()) as { events: { payload: { outcome: string; reason?: string } }[] }).events.map(e => e.payload)
    },
    async messages(sessionID) {
      const r = await fetch(`${oc.baseUrl}/api/session/${encodeURIComponent(sessionID)}/message?${loc}&limit=100`, { headers: oc.headers })
      return ((await r.json().catch(() => ({}))) as { data?: { type: string; status?: string }[] }).data ?? []
    },
    async stop() {
      await oc.stop()
      await server.stop()
      removeHome(home)
    },
  }
}

// §5.1: a keep-alive pays only when users come back inside the window often enough. A fresh MainSpace has no history, so
// another OpenCode Agent shows one pause that ended inside the window (two requests 15 s apart, between life and window).
async function seedReturns(base: string): Promise<void> {
  const id = "ses_idle_return_fixture"
  const agent = (await post(base, registerBody({ host_session_id: id, handle: "@opencode-retn" }))).json.agent_id as string
  const at = Date.now() - 60_000
  await reportUsage(base, agent, "opencode", [usageSample(at), usageSample(at + 15_000)])
}

export const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

// A checkpoint's save as a model on OpenCode 2.2.0 makes it: one Code Mode `execute` call to the self-space tool per field.
export function saveCall(fields: Record<string, string>): ModelReply {
  const code = Object.entries(fields).map(([name, value]) => `await tools.masp.masp_field_set(${JSON.stringify({ subspace_id: "self", name, type: "text", value })});`).join("\n")
  return { tools: [{ name: "execute", args: { code } }] }
}

// The `messages` array of an OpenAI chat request body.
export const messagesOf = (body: string) => (JSON.parse(body) as { messages: unknown[] }).messages
