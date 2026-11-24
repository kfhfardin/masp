import { oneLine } from "@masp/adapter-core"
import type { HeldMessages, Platform } from "@masp/shared"

// LLD 12 §9.6, amended by LLD 14 §13.8: the local notice that room messages are waiting for one of this machine's sessions and
// only a prompt there will deliver them (MainSpace lists only those). Metadata only: the handle, where the session is, a count and
// the context the next prompt re-reads, never room content (LLD 10 §10). It decides nothing; the user chooses whether to go there.
export interface HeldNotice { agent_id: string; title: string; body: string }
const REPEAT_MS = 30 * 60_000
const HOST: Record<Platform, string> = { opencode: "OpenCode", "claude-code": "Claude Code", codex: "Codex" }
const ENDED = "ended:"

// Which recipients to notify now: one notice per recipient per 30 minutes, and once only while the host has ended the session
// (a resumed session starts the normal notices again). Returns the notices and the updated memory. Pure.
export function planHeldNotices(held: HeldMessages["held"], shown: Readonly<Record<string, number>>, now: number, platform?: Platform): { notices: HeldNotice[]; shown: Record<string, number> } {
  const next: Record<string, number> = {}
  const endedNow = new Set(held.filter((h) => h.ended).map((h) => h.agent_id))
  for (const [key, at] of Object.entries(shown)) {
    if (key.startsWith(ENDED) ? endedNow.has(key.slice(ENDED.length)) : now - at < REPEAT_MS) next[key] = at
  }
  const notices: HeldNotice[] = []
  for (const h of held) {
    if (h.ended ? next[ENDED + h.agent_id] !== undefined : next[h.agent_id] !== undefined) continue
    next[h.agent_id] = now
    if (h.ended) next[ENDED + h.agent_id] = now
    const who = oneLine(h.agent_handle).slice(0, 60)
    const title = h.title ? ` · "${oneLine(h.title).slice(0, 60)}"` : ""
    const space = h.space ? ` in ${oneLine(h.space).slice(0, 60)}` : ""
    const where = platform ? `${HOST[platform]}${title}${space}` : `${title.slice(3)}${space}`.trim()
    const cold = h.cold_cost ? ` Its cache has expired, so the next prompt re-reads ${Math.round(h.cold_cost / 1000)}k tokens.` : ""
    notices.push({ agent_id: h.agent_id, title: "MASP room messages waiting", body: `${h.count} room message${h.count === 1 ? " is" : "s are"} waiting for ${who}${where ? ` (${where})` : ""}. Any prompt there delivers ${h.count === 1 ? "it" : "them"}.${cold}` })
  }
  return { notices, shown: next }
}
