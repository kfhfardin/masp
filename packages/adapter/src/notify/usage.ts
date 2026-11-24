import { oneLine } from "@masp/adapter-core"
import type { UsageWarning } from "@masp/shared"

// LLD 11 §8: the local notice for a usage warning, like an invitation's (LLD 10 §10). For the human only; metadata and numbers.
export interface UsageNotice { warning_id: string; title: string; body: string }
const SHOWN_WITHIN_MS = 30 * 60_000

export const tokens = (n: number): string => n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(Math.round(n))

export function usageNotice(w: UsageWarning): UsageNotice {
  const who = oneLine(w.agent_handle).slice(0, 60)
  const d = w.detail, num = (k: string) => Number(d[k] ?? 0)
  // LLD 14 §13.4: the Agent that owns the held room, and the room (metadata the owner already sees).
  const owner = () => d.owner_handle ? `${oneLine(String(d.owner_handle)).slice(0, 120)}, which owns that room` : "the Agent that owns the room"
  const room = () => d.purpose ? ` in the room "${oneLine(String(d.purpose)).slice(0, 80)}"` : ""
  const bodies: Record<UsageWarning["rule"], () => string> = {
    consumption_acceleration: () => `${who} is consuming faster: ${tokens(num("latest"))} ${d.measure === "output" ? "output" : "uncached input"} tokens in the last 10 minutes, about ${tokens(num("average"))} per 10 minutes before.`,
    context_growth: () => `${who}'s context grew ${tokens(num("growth"))} tokens over ${num("requests")} requests, now ${tokens(num("to"))}.`,
    cache_miss: () => `${who}'s prompt cache stopped working: ${num("misses")} requests sent their prompt uncached (${tokens(num("context"))} tokens).`,
    // LLD 12 §6. model_switch and cold_resume are records for the report; the worker is never given them.
    large_context: () => `${who}'s conversation is ${tokens(num("context"))} tokens, past its compaction floor of ${tokens(num("floor"))}; every step re-reads all of it.`,
    small_steps: () => `${who} is taking many small steps: ${num("requests")} requests each re-read its ${tokens(num("context"))}-token conversation, ${num("ratio")} tokens read for each new one.`,
    fan_out: () => `${num("subagents")} subagents of ${who} read ${tokens(num("input"))} tokens in the last 10 minutes.`,
    model_switch: () => `${who} changed model; the first request rewrote ${tokens(num("rewritten"))} tokens.`,
    cold_resume: () => `${who} resumed with a cold cache; the request rewrote ${tokens(num("rewritten"))} tokens.`,
    cache_expiring: () => `${who}'s prompt cache (${tokens(num("context"))} tokens) expires in about ${Math.max(1, Math.round(num("expires_in_s") / 60))} minutes. If you are done with it for now, ask it to save its state and compact.`,
    // LLD 13 §7.2: nothing compacted a large conversation before a long stop; the user decides.
    long_stop: () => `${who} has been idle for ${Math.max(1, Math.round(num("idle_s") / 60))} minutes with a ${tokens(num("context"))}-token conversation. If you are done with it for now, ask it to save its state and compact; otherwise its next request may re-read all of it uncached.`,
    partial_cache: () => `${who}'s model (${oneLine(String(d.model ?? "unknown")).slice(0, 60)}) is sending about ${tokens(num("uncached"))} tokens uncached on every request.`,
    // LLD 14 §13.4: a continuous room's turns.
    room_budget: () => `${who} has used ${tokens(num("tokens"))} tokens in continuous-room turns in the last 24 hours, its budget of ${tokens(num("budget"))}${room()}. The room goes on; at ${tokens(num("hold_at"))} MASP stops starting its turns for room messages.`,
    room_budget_held: () => `${who} has used ${tokens(num("tokens"))} tokens in continuous-room turns in the last 24 hours, twice its budget${room()}. Its room messages no longer start turns; they reach it at the next turn you start. To let the room continue, type approved in the thread of ${owner()}.`,
    output_heavy: () => `${who} is writing ${tokens(num("output_per_request"))} tokens per request beyond its reasoning, over twice its usual ${tokens(num("usual"))}.`,
  }
  return { warning_id: w.warning_id, title: "MASP usage warning", body: `${bodies[w.rule]()} Open its Usage page in MainSpace.` }
}

// Which unnotified warnings to show now. A warning older than 30 minutes (one waiting from before the worker ran) is marked
// without a notice, so starting the worker never shows a pile of stale ones.
export function planUsageNotices(warnings: readonly UsageWarning[], now: number): { notices: UsageNotice[]; quiet: string[] } {
  const fresh = warnings.filter(w => w.notified_at === null && now - w.created_at <= SHOWN_WITHIN_MS)
  const stale = warnings.filter(w => w.notified_at === null && now - w.created_at > SHOWN_WITHIN_MS)
  return { notices: fresh.map(usageNotice), quiet: stale.map(w => w.warning_id) }
}
