import { oneLine } from "@masp/adapter-core"
import type { HeldMessages } from "@masp/shared"

// LLD 12 §9.6: the local notice that room messages are waiting for one of this machine's sessions. Metadata only: the handle and
// a count, never room content (LLD 10 §10). It decides nothing; the user chooses whether to go to that session.
export interface HeldNotice { agent_id: string; title: string; body: string }
const REPEAT_MS = 30 * 60_000

// Which recipients to notify now: one notice per recipient per 30 minutes. Returns the notices and the updated memory. Pure.
export function planHeldNotices(held: HeldMessages["held"], shown: Readonly<Record<string, number>>, now: number): { notices: HeldNotice[]; shown: Record<string, number> } {
  const next: Record<string, number> = {}
  for (const [id, at] of Object.entries(shown)) if (now - at < REPEAT_MS) next[id] = at
  const notices: HeldNotice[] = []
  for (const h of held) {
    if (next[h.agent_id] !== undefined) continue
    next[h.agent_id] = now
    const who = oneLine(h.agent_handle).slice(0, 60)
    notices.push({ agent_id: h.agent_id, title: "MASP room messages waiting", body: `${h.count} room message${h.count === 1 ? " is" : "s are"} waiting for ${who}. They reach it with its next turn.` })
  }
  return { notices, shown: next }
}
