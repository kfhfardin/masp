import { COMPACTION_SUMMARY_TOKENS } from "@masp/shared"
import { MESSAGE_TOKENS } from "./defaults.js"
import type { AgentIdle } from "@masp/shared"

// LLD 13 §5: what happens when work in a session stops. Pure and identical for every host: the OpenCode plugin runs the
// steps it returns; Claude Code and Codex, which MASP cannot start a turn in, use it only to time their notices (§7).

export type IdleStep = { at: number; action: "keepalive" | "closeout"; tokens: number }
export type IdlePlan = { steps: IdleStep[]; skipped: { action: "keepalive" | "closeout"; reason: string }[] } | { steps: []; ineligible: string }

export type IdleInput = {
  ended_at: number                       // when the Agent's last request finished
  outcome: "ok" | "error" | "aborted"    // how its last turn ended
  masp_turn: boolean                     // the last turn was one MASP caused (a keep-alive or a close-out)
  idle: AgentIdle
}

// The fixed wording of both turns (§6.1, §6.2). Every host that runs them uses these.
export const KEEPALIVE_TEXT = "[MASP keep-alive] Your user has stepped away. This message only keeps this session's cache warm. Do nothing and reply with the single word: ok"
export const CLOSEOUT_TEXT = "[MASP close-out] Your user has stepped away and this session will be compacted so the next run starts small. Save your current task, state and next step to your private memory now (subspace \"self\": fields task, state, next; decisions as notes). Do not start new work. Reply with the single word: saved"
// The marks that let an adapter recognize the requests of those turns in the host's own record (§8).
export const KEEPALIVE_MARK = "[MASP keep-alive]"
export const CLOSEOUT_MARK = "[MASP close-out]"
export const CHECKPOINT_MARK = "[MASP checkpoint]"

// §7.2: the instructions given to the host's own compaction (Claude Code and Codex `PreCompact`). They add a few hundred
// characters to a compaction that is happening anyway, and cost nothing else (§7.4).
export const KEEP_INSTRUCTIONS = "MASP: this session is a MASP Agent. Keep verbatim in the summary: its current task, the state it has reached, its next step, any decisions still open, and the ids of the MASP rooms (subspaces) it is working in. Its own saved copy is in its MASP private memory (subspace \"self\": fields task, state, next), which it reads again after this compaction."

// §7.2 Claude Code step 5: the one line shown to the user (never to the model) when a large session resumes cold.
export function coldResumeLine(contextTokens: number): string {
  return `MASP: this session is ${Math.round(contextTokens / 1000)}k tokens and its prompt cache has expired, so the next request rewrites all of it. If you do not need the detail, run /compact first.`
}

const MIN_OWN_PAUSES = 10          // §5.1: below this, the host-wide share of returns is used
const SUMMARY = COMPACTION_SUMMARY_TOKENS // the size of a compaction's summary, as MainSpace assumes it (LLD 12 §8.1)

// §5.2: everything MASP adds stays within `pct`% of what the Agent has consumed, MASP's own requests included.
export function withinBudget(consumed: number, added: number, tokens: number, pct: number): boolean {
  return added + tokens <= (pct / 100) * (consumed + tokens)
}

// §5.1: how often the user came back inside the window, from the Agent's own pauses once it has enough of them.
export function returnShare(i: Pick<AgentIdle, "returns" | "late" | "host_returns" | "host_late">): number | null {
  const own = i.returns + i.late
  if (own >= MIN_OWN_PAUSES) return i.returns / own
  const host = i.host_returns + i.host_late
  return host > 0 ? i.host_returns / host : null
}

export function idlePlan(input: IdleInput): IdlePlan {
  const { idle } = input, s = idle.settings, C = idle.context
  // §5.1 "Not eligible" (A5).
  if (idle.subagent) return { steps: [], ineligible: "subagent" }
  if (input.masp_turn || idle.last_kind === "keepalive" || idle.last_kind === "closeout" || idle.last_kind === "checkpoint") return { steps: [], ineligible: "masp_turn" }
  if (idle.last_kind === "compaction") return { steps: [], ineligible: "compacted" }
  if (input.outcome !== "ok") return { steps: [], ineligible: "last_turn_failed" }
  if (C < s.min_context) return { steps: [], ineligible: "small_context" }
  if (!s.keepalive && !s.closeout) return { steps: [], ineligible: "off" }
  if (!idle.weights) return { steps: [], ineligible: "no_weights" }
  // A1b: nothing lands on a cold cache. The cache model must hold the last request as warm.
  const life = (idle.cache.ttl_s - s.margin_s) * 1000
  if (life <= 0 || idle.cache.warm_until === null || idle.cache.warm_until < input.ended_at) return { steps: [], ineligible: "cold" }

  const { read: r, write: w, output: o } = idle.weights
  const windowEnd = input.ended_at + s.window_s * 1000
  const p = returnShare(idle)
  const keepalivePays = p !== null && p * (w - r) * C > r * C
  const closeoutPays = C >= idle.floor && (w - r) * (C - SUMMARY) > 2 * r * C + o * SUMMARY
  const steps: IdleStep[] = [], skipped: { action: "keepalive" | "closeout"; reason: string }[] = []
  let added = idle.added, consumed = idle.consumed, last = input.ended_at
  const fits = (tokens: number) => withinBudget(consumed, added, tokens, s.budget_pct)

  // Each warm deadline either renews the cache (a keep-alive, while the window is still open beyond the next deadline) or is
  // the close-out moment: the last warm moment inside the window, or after it when the cache outlasts the window (Q4).
  // A keep-alive that does not pay or does not fit ends the renewing: the close-out, if any, takes that deadline instead.
  for (let guard = 0; guard < 32; guard++) {
    // The first deadline is also held to MainSpace's own warm_until: the host may report the turn's end well after the
    // request that last refreshed the cache started (a long final generation), and a step after warm_until lands cold.
    const deadline = guard === 0 ? Math.min(last + life, idle.cache.warm_until!) : last + life
    if (s.keepalive && deadline + life < windowEnd) {
      const tokens = C + MESSAGE_TOKENS
      const reason = !keepalivePays ? "no_saving" : !fits(tokens) ? "budget" : null
      if (reason === null) {
        steps.push({ at: deadline, action: "keepalive", tokens })
        added += tokens; consumed += tokens; last = deadline
        continue
      }
      skipped.push({ action: "keepalive", reason })
    }
    if (!s.closeout) break
    // A close-out is the checkpoint turn and the host's compaction: two cached reads of the context and the summary.
    const tokens = 2 * C + MESSAGE_TOKENS + SUMMARY
    // Not held to the added-token budget (owner decision, 2026-11-19): a close-out that passes its own cost check saves more
    // than it costs, and the budget kept it out of exactly the sessions where it pays most, young and growing fast. One such
    // session went from 210k to 460k across a 70-minute pause with every close-out skipped for the budget, while a 460k
    // keep-alive fitted. Keep-alives and checkpoints stay under the budget; a close-out's tokens still count as added.
    if (!closeoutPays) skipped.push({ action: "closeout", reason: C < idle.floor ? "under_floor" : "no_saving" })
    else steps.push({ at: deadline, action: "closeout", tokens })
    break
  }
  return { steps, skipped }
}
