import { oneLine } from "@masp/adapter-core"
import type { UsageWarning } from "@masp/shared"

// LLD 11 §8: the local notice for a usage warning, like an invitation's (LLD 10 §10). For the human only; metadata and numbers.
export interface UsageNotice { warning_id: string; title: string; body: string }
const SHOWN_WITHIN_MS = 30 * 60_000

export const tokens = (n: number): string => n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(Math.round(n))

export function usageNotice(w: UsageWarning): UsageNotice {
  const who = oneLine(w.agent_handle).slice(0, 60)
  const d = w.detail, num = (k: string) => Number(d[k] ?? 0)
  const body = w.rule === "consumption_acceleration"
    ? `${who} is consuming faster: ${tokens(num("latest"))} ${d.measure === "output" ? "output" : "uncached input"} tokens in the last 10 minutes, about ${tokens(num("average"))} per 10 minutes before.`
    : w.rule === "context_growth"
      ? `${who}'s context grew ${tokens(num("growth"))} tokens over ${num("requests")} requests, now ${tokens(num("to"))}.`
      : `${who}'s prompt cache stopped working: ${num("misses")} requests sent their prompt uncached (${tokens(num("context"))} tokens).`
  return { warning_id: w.warning_id, title: "MASP usage warning", body: `${body} Open its Usage page in MainSpace.` }
}

// Which unnotified warnings to show now. A warning older than 30 minutes (one waiting from before the worker ran) is marked
// without a notice, so starting the worker never shows a pile of stale ones.
export function planUsageNotices(warnings: readonly UsageWarning[], now: number): { notices: UsageNotice[]; quiet: string[] } {
  const fresh = warnings.filter(w => w.notified_at === null && now - w.created_at <= SHOWN_WITHIN_MS)
  const stale = warnings.filter(w => w.notified_at === null && now - w.created_at > SHOWN_WITHIN_MS)
  return { notices: fresh.map(usageNotice), quiet: stale.map(w => w.warning_id) }
}
