import { oneLine } from "@masp/adapter-core"
import type { HeldMessages, Platform } from "@masp/shared"

// LLD 12 §9.6, amended by LLD 14 §13.8 and by the owner (2026-12-26): the local notice that room messages are waiting for this
// machine's sessions and only a prompt there will deliver them (MainSpace lists only those, and none a Port has). One notice for
// every host together, at most once per 30 minutes. Metadata only: the handles, where the sessions are, counts and the context
// the next prompt re-reads, never room content (LLD 10 §10). It decides nothing; the user chooses whether to go there.
export interface HeldNotice { title: string; body: string }
export type HeldEntry = HeldMessages["held"][number] & { platform: Platform }
const REPEAT_MS = 30 * 60_000
const HOST: Record<Platform, string> = { opencode: "OpenCode", "claude-code": "Claude Code", codex: "Codex" }
const ENDED = "ended:"
const LAST = "@last"
const NAMED = 3

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
function where(h: HeldEntry): string {
  const title = h.title ? ` · "${oneLine(h.title).slice(0, 60)}"` : ""
  const space = h.space ? ` in ${oneLine(h.space).slice(0, 60)}` : ""
  return `${HOST[h.platform]}${title}${space}`
}

// Whether to notify now, and the updated memory. A recipient is due once per 30 minutes, and once only while the host has ended
// the session (a resumed session is due again); the notice itself is shown at most once per 30 minutes, unless a session has
// just ended (LLD 14 §13.8: then it says at once where to go), and names every due recipient, the first three by name. Pure.
export function planHeldNotices(held: readonly HeldEntry[], shown: Readonly<Record<string, number>>, now: number): { notices: HeldNotice[]; shown: Record<string, number> } {
  const next: Record<string, number> = {}
  const endedNow = new Set(held.filter((h) => h.ended).map((h) => h.agent_id))
  for (const [key, at] of Object.entries(shown)) {
    if (key.startsWith(ENDED) ? endedNow.has(key.slice(ENDED.length)) : now - at < REPEAT_MS) next[key] = at
  }
  const due = held.filter((h) => (h.ended ? next[ENDED + h.agent_id] : next[h.agent_id]) === undefined)
  if (!due.length || (next[LAST] !== undefined && !due.some((h) => h.ended))) return { notices: [], shown: next }
  next[LAST] = now
  for (const h of due) { next[h.agent_id] = now; if (h.ended) next[ENDED + h.agent_id] = now }
  const title = "MASP room messages waiting"
  if (due.length === 1) {
    const h = due[0]!
    const cold = h.cold_cost ? ` Its cache has expired, so the next prompt re-reads ${Math.round(h.cold_cost / 1000)}k tokens.` : ""
    return { notices: [{ title, body: `${plural(h.count, "room message is", "room messages are")} waiting for ${oneLine(h.agent_handle).slice(0, 60)} (${where(h)}). Any prompt there delivers ${h.count === 1 ? "it" : "them"}.${cold}` }], shown: next }
  }
  const total = due.reduce((n, h) => n + h.count, 0)
  const named = due.slice(0, NAMED).map((h) => `${oneLine(h.agent_handle).slice(0, 60)} (${HOST[h.platform]})`)
  const rest = due.length - named.length
  const list = rest ? `${named.join(", ")} and ${rest} more` : `${named.slice(0, -1).join(", ")} and ${named.at(-1)}`
  return { notices: [{ title, body: `${plural(total, "room message is", "room messages are")} waiting for ${due.length} agents: ${list}. A prompt in each session delivers its messages.` }], shown: next }
}
