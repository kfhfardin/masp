import type { Dispatch } from "@masp/shared"
import { frameDispatches, DEFAULT_WAKE_BUDGET, WAKE_WINDOW_MS } from "@masp/adapter-core"

export { DEFAULT_WAKE_BUDGET, WAKE_WINDOW_MS } from "@masp/adapter-core"

export type StopDecision = { kind: "continue" } | { kind: "block"; reason: string; wakes: number[] }

// Pure (LLD 06 §8.2, §6.5). Blocking Stop makes Claude continue the turn with `reason` as its input: a model turn
// the user did not ask for. Bounded by the wake budget per session per window, and never when this Stop is
// itself the result of a block (`stop_hook_active`), whatever is pending.
export function stopDecision(pending: Dispatch[], wakes: number[], stopHookActive: boolean, now: number, budget = DEFAULT_WAKE_BUDGET): StopDecision {
  if (stopHookActive || pending.length === 0) return { kind: "continue" }
  const recent = wakes.filter((t) => now - t < WAKE_WINDOW_MS)
  // LLD 14 §13.4: a continuous room's messages are bounded by that room's own budget and pause, which MainSpace applied.
  const continuous = pending.filter((d) => d.wake !== false).every((d) => d.continuous === true)
  if (recent.length >= budget && !continuous) return { kind: "continue" }
  return { kind: "block", reason: frameDispatches(pending), wakes: [...recent, now] }
}
