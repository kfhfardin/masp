import { MESSAGE_TOKENS } from "./defaults.js"
import type { AgentIdle, IdleAction } from "@masp/shared"
import { CHECKPOINT_MARK, withinBudget } from "./idle.js"
import type { Json } from "./store.js"

// LLD 13 §7.2 (Claude Code step 4, Codex step 3): the `Stop` checkpoint. When a turn ends with the context close to the host's
// own compaction, the `Stop` hook continues the turn once so the Agent saves its place before the host compacts. Identical on
// both hosts: each adapter only reads the context from its host's record and maps `block` onto its `Stop` answer. No machine-wide
// host setting is changed (owner decision, 2026-11-18): the host compacts when it always does, and the save is already there.

export const CHECKPOINT_TEXT = `${CHECKPOINT_MARK} This session is close to being compacted. Save your current task, state and next step to your private memory now (subspace "self": fields task, state, next; decisions as notes). Do not start new work. Reply with the single word: saved`
// Close to the host's own compaction: Codex was observed compacting at about 95% of the window, Claude Code near the top.
// One turn can add several percent, so the checkpoint comes a little earlier.
export const CHECKPOINT_SHARE = 0.85
// The self-space counts as current when task, state and next were all set this recently: then no checkpoint is needed.
export const CURRENT_MS = 10 * 60_000
// LLD 14 §7: the host's record is stale when its newest request is this much older than the Stop it answers (one Claude Code
// transcript stopped receiving message records past 50 MB). Its context then says nothing about this turn.
export const STALE_RECORD_MS = 10 * 60_000
const SAVED_FIELDS = ["task", "state", "next"]

export interface CheckpointClient {
  idle(agentID: string): Promise<AgentIdle | undefined>
  idleAction(agentID: string, action: IdleAction): Promise<boolean>
  subspaceCall(name: string, input: Record<string, unknown>, agentID: string): Promise<unknown>
}

export interface CheckpointInput {
  agentID: string
  active: boolean                                          // this Stop is itself the result of a block
  meta: Record<string, Json> | undefined                   // the Agent record's extras: `checkpoint` (pending since), `checkpointed`
  context: () => { context: number; window?: number | undefined; at?: number | undefined } | undefined   // the newest request in the host's record
  now: number
  // The share of the window above which the host compacts after this turn, where the host is set to (Codex post-turn
  // compaction): the checkpoint then comes at that share, just before the compaction. Otherwise CHECKPOINT_SHARE.
  share?: number | undefined
}
// `block`: continue the turn with this text. `meta`: the Agent record's new extras, when they changed.
export type CheckpointResult = { block?: string; meta?: Record<string, Json> }

// Task, state and next were all written to the Agent's self-space at or after `since` (A4: a checkpoint is checked, not trusted).
export async function savedSince(client: Pick<CheckpointClient, "subspaceCall">, agentID: string, since: number): Promise<boolean> {
  try {
    const out = await client.subspaceCall("masp_subspace_read", { subspace_id: "self" }, agentID) as { fields?: { name?: unknown; set_at?: unknown }[] }
    // The same machine's clock on both sides; a little slack for the request in flight.
    return SAVED_FIELDS.every(n => (out.fields ?? []).some(f => f.name === n && typeof f.set_at === "number" && f.set_at >= since - 5_000))
  } catch { return false }
}

// The rule, without the self-space read: eligible, close to the compaction, and within the added-token budget (§5.2).
export function checkpointDue(context: number, window: number, idle: AgentIdle, share = CHECKPOINT_SHARE): { due: true; tokens: number } | { due: false; reason: string } {
  if (!idle.settings.checkpoint) return { due: false, reason: "off" }
  if (idle.subagent) return { due: false, reason: "subagent" }
  if (window <= 0 || context < share * window) return { due: false, reason: "far" }
  // The continuation message, the Agent's self-space calls and its reply: about two cached reads of the context.
  const tokens = 2 * context + MESSAGE_TOKENS
  if (!withinBudget(idle.consumed, idle.added, tokens, idle.settings.budget_pct)) return { due: false, reason: "budget" }
  return { due: true, tokens }
}

// What one `Stop` does about the checkpoint. At most one per compaction: `checkpointed` stays until the host compacts, and the
// adapter clears it then (`afterCompaction`).
export async function checkpointStep(client: CheckpointClient, input: CheckpointInput): Promise<CheckpointResult> {
  const meta = input.meta ?? {}
  const pending = typeof meta.checkpoint === "number" ? meta.checkpoint : undefined
  const settled = (outcome: IdleAction["outcome"], reason?: string): CheckpointResult => {
    void client.idleAction(input.agentID, { action: "checkpoint", outcome, ...(reason ? { reason } : {}) }).catch(() => {})
    const { checkpoint: _pending, ...rest } = meta
    return { meta: { ...rest, checkpointed: true } }
  }
  // The Stop after the continuation: did the Agent save? Any other Stop with one pending means the turn was cut short.
  if (pending !== undefined) {
    if (!input.active) return settled("aborted", "interrupted")
    return await savedSince(client, input.agentID, pending) ? settled("done") : settled("failed", "not_saved")
  }
  if (input.active || meta.checkpointed === true) return {}
  const seen = input.context()
  if (!seen) return {}
  if (seen.at !== undefined && input.now - seen.at > STALE_RECORD_MS) return settled("skipped", "stale_record")
  const idle = await client.idle(input.agentID)
  if (!idle) return {}
  const share = input.share !== undefined && input.share > 0 && input.share < CHECKPOINT_SHARE ? input.share : CHECKPOINT_SHARE
  const due = checkpointDue(seen.context, seen.window ?? idle.window, idle, share)
  if (!due.due) return due.reason === "budget" ? settled("skipped", "budget") : {}
  // Already saved recently: nothing to add. Checked again at the next Stop, since the Agent keeps working.
  if (await savedSince(client, input.agentID, input.now - CURRENT_MS)) return {}
  return { block: CHECKPOINT_TEXT, meta: { ...meta, checkpoint: input.now } }
}

// After the host compacted: the next compaction may have its own checkpoint.
export function afterCompaction(meta: Record<string, Json> | undefined): Record<string, Json> {
  const { checkpoint: _pending, checkpointed: _done, ...rest } = meta ?? {}
  return rest
}
