import { cacheHitOf, type Dispatch, type DispatchMode, type UsageConditionGroup, type UsageConditions, type UsageGroup, type UsageRows, DATA_FILES, DEFAULT_HOST, DEFAULT_SERVER, maspDataDir } from "@masp/shared"
import { readFileSync } from "node:fs"
import { join } from "node:path"

// `masp send`, `masp dispatches` (LLD 06 §5.7) and `masp usage` (LLD 11): the Principal's command-line face, over the same HTTP the
// dashboard uses. Nothing here touches the database.

interface AgentLite { agent_id: string; handle: string; presence: string; platform: string; summary: string | null; last_seen: number }

export async function json<T>(url: string, init?: RequestInit, timeoutMs = 10_000): Promise<{ status: number; body: T }> {
  const headers = new Headers(init?.headers)
  const origin = new URL(url).origin
  const configured = new URL(process.env.MASP_SERVER ?? (process.env.MASP_PORT ? `http://${DEFAULT_HOST}:${process.env.MASP_PORT}` : DEFAULT_SERVER)).origin
  if (origin === configured) {
    try { headers.set("authorization", "Bearer " + readFileSync(join(maspDataDir(), DATA_FILES.ownerKey), "utf8").trim()); headers.set("origin", origin) } catch { /* server returns authentication required */ }
  }
  const res = await fetch(url, { ...init, headers, signal: AbortSignal.timeout(timeoutMs) })
  return { status: res.status, body: (await res.json().catch(() => null)) as T }
}

// A handle resolves to the one active agent using it, else the one agent in the directory that ever did; two or
// more inactive holders is an error that lists them, so the owner can pass an id.
export async function resolveTarget(server: string, target: string): Promise<{ agent: AgentLite } | { error: string }> {
  if (target.startsWith("agt_")) {
    const r = await json<AgentLite & { error?: string }>(`${server}/v1/agents/${encodeURIComponent(target)}`)
    return r.status === 200 ? { agent: r.body } : { error: `no agent ${target}` }
  }
  const handle = target.startsWith("@") ? target : "@" + target
  const active = await json<{ agents: AgentLite[] }>(`${server}/v1/agents?active_only=1&limit=200`)
  const live = (active.body?.agents ?? []).filter((a) => a.handle === handle)
  if (live.length === 1) return { agent: live[0]! }
  const all = await json<{ agents: AgentLite[] }>(`${server}/v1/agents?limit=200`)
  const holders = (all.body?.agents ?? []).filter((a) => a.handle === handle)
  if (holders.length === 1) return { agent: holders[0]! }
  if (holders.length === 0) return { error: `no agent has the handle ${handle}` }
  return { error: `${holders.length} agents have used ${handle}; pass an id:\n` + holders.map((a) => `  ${a.agent_id}  ${a.presence}  ${a.platform}  ${a.summary ?? ""}`).join("\n") }
}

export interface SendOptions {
  server: string
  target: string
  text: string
  mode: DispatchMode
  waitS: number
  out?: (line: string) => void
}

export async function send(o: SendOptions): Promise<number> {
  const say = o.out ?? console.log
  const resolved = await resolveTarget(o.server, o.target)
  if ("error" in resolved) {
    console.error(resolved.error)
    return 1
  }
  const r = await json<Dispatch & { error?: string }>(`${o.server}/v1/agents/${resolved.agent.agent_id}/dispatches`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: o.text, mode: o.mode }),
  })
  if (r.status !== 201 && r.status !== 200) {
    console.error(`send failed: HTTP ${r.status} ${r.body?.error ?? ""}`)
    return 1
  }
  const idle = resolved.agent.presence === "online" ? "" : " (not active now; it will get it when its session is next used)"
  say(`${r.body.dispatch_id} → ${resolved.agent.handle} (${resolved.agent.platform}) · ${r.body.state}${idle}`)
  if (o.waitS <= 0) return 0
  const deadline = Date.now() + o.waitS * 1000
  let last = r.body.state
  while (Date.now() < deadline) {
    await new Promise((res) => setTimeout(res, 1000))
    const d = await json<Dispatch>(`${o.server}/v1/dispatches/${r.body.dispatch_id}`)
    if (d.status !== 200) continue
    if (d.body.state !== last) {
      last = d.body.state
      say(d.body.state === "delivered" ? `delivered via ${d.body.delivered_via}` : `acknowledged${d.body.ack_note ? ": " + d.body.ack_note : ""}`)
    }
    if (last === "acknowledged") return 0
  }
  say(`still ${last} after ${o.waitS} s`)
  return 0
}

export async function listDispatches(o: { server: string; pending: boolean; agent?: string | undefined; limit: number; out?: (line: string) => void }): Promise<number> {
  const say = o.out ?? console.log
  const q = new URLSearchParams({ limit: String(o.limit) })
  if (o.pending) q.set("state", "pending")
  if (o.agent) {
    const resolved = await resolveTarget(o.server, o.agent)
    if ("error" in resolved) { console.error(resolved.error); return 1 }
    q.set("agent_id", resolved.agent.agent_id)
  }
  const r = await json<{ dispatches: Dispatch[] }>(`${o.server}/v1/dispatches?${q}`)
  if (r.status !== 200) { console.error(`HTTP ${r.status}`); return 1 }
  if (r.body.dispatches.length === 0) { say(o.pending ? "no pending dispatches" : "no dispatches"); return 0 }
  for (const d of r.body.dispatches) {
    const when = new Date(d.created_at).toISOString().replace("T", " ").slice(0, 16)
    const tail = d.state === "acknowledged" ? (d.ack_note ? ` · ${d.ack_note}` : "") : d.state === "delivered" ? ` · via ${d.delivered_via}` : ""
    say(`${d.dispatch_id}  ${when}  ${d.agent_handle.padEnd(16)}  ${d.state.padEnd(12)}  ${d.text.replace(/\s+/g, " ").slice(0, 60)}${tail}`)
  }
  return 0
}

// `masp usage` (LLD 11): tokens per Agent, model, space or platform over a period, from what the adapters reported.
export async function listUsage(o: { server: string; since: string; by: UsageGroup; agent?: string | undefined; json: boolean; out?: (line: string) => void }): Promise<number> {
  const say = o.out ?? console.log
  const m = /^(\d+)(m|h|d)$/.exec(o.since)
  if (!m) { console.error("--since takes a number with m, h or d, for example 24h"); return 2 }
  const ms = Number(m[1]) * (m[2] === "m" ? 60_000 : m[2] === "h" ? 3_600_000 : 86_400_000)
  const q = new URLSearchParams({ group: o.by, from: String(Date.now() - ms) })
  if (o.agent) {
    const resolved = await resolveTarget(o.server, o.agent)
    if ("error" in resolved) { console.error(resolved.error); return 1 }
    q.set("root", resolved.agent.agent_id)
  }
  const r = await json<UsageRows>(`${o.server}/v1/usage?${q}`)
  if (r.status !== 200) { console.error(`HTTP ${r.status}`); return 1 }
  if (o.json) { say(JSON.stringify(r.body, null, 2)); return 0 }
  if (r.body.rows.length === 0) { say("no usage reported in this period"); return 0 }
  const n = (v: number) => v.toLocaleString("en-US")
  const hit = (t: Parameters<typeof cacheHitOf>[0]) => { const h = cacheHitOf(t); return h === null ? "-" : Math.round(h * 100) + "%" }
  say(["".padEnd(28), "requests".padStart(9), "uncached".padStart(13), "cache write".padStart(13), "cache read".padStart(14), "output".padStart(12), "cache hit".padStart(10)].join(" "))
  for (const row of [...r.body.rows, { ...r.body.totals, key: "", label: "total" }]) {
    say([row.label.slice(0, 28).padEnd(28), n(row.requests).padStart(9), n(row.input).padStart(13), n(row.cache_write).padStart(13), n(row.cache_read).padStart(14), n(row.output).padStart(12), hit(row).padStart(10)].join(" "))
  }
  return 0
}

// `masp usage conditions` (LLD 12 §12.3): what each condition counted, side by side and never added into one total, then
// the per-model figures. Tokens only.
export async function listConditions(o: { server: string; since: string; by: UsageConditionGroup; json: boolean; out?: (line: string) => void }): Promise<number> {
  const say = o.out ?? console.log
  if (!["1h", "6h", "24h", "7d", "all"].includes(o.since)) { console.error("--since takes 1h, 6h, 24h, 7d or all"); return 2 }
  const r = await json<UsageConditions>(`${o.server}/v1/usage/conditions?${new URLSearchParams({ period: o.since, group: o.by })}`)
  if (r.status !== 200) { console.error(`HTTP ${r.status}`); return 1 }
  if (o.json) { say(JSON.stringify(r.body, null, 2)); return 0 }
  const n = (v: number) => v.toLocaleString("en-US")
  if (r.body.rows.length === 0) say("no condition counted in this period")
  else {
    say(["".padEnd(28), "condition".padEnd(14), "requests".padStart(9), "tokens".padStart(14)].join(" "))
    for (const row of r.body.rows) say([row.label.slice(0, 28).padEnd(28), row.condition.padEnd(14), n(row.requests).padStart(9), n(row.tokens).padStart(14)].join(" "))
  }
  if (r.body.models.length === 0) return 0
  say("")
  say(["model".padEnd(28), "host".padEnd(12), "requests".padStart(9), "avg context".padStart(12), "output/req".padStart(11), "reasoning".padStart(10)].join(" "))
  for (const m of r.body.models) {
    const share = m.reasoning_share === null ? "-" : Math.round(m.reasoning_share * 100) + "%"
    say([m.model.slice(0, 28).padEnd(28), m.platform.padEnd(12), n(m.requests).padStart(9), n(m.average_context).padStart(12), n(m.output_per_request).padStart(11), share.padStart(10)].join(" "))
  }
  return 0
}
