import type { RosterView } from "@masp/shared"
import { DISPATCH_FRAME_PREFIX, excerpt, renderContext } from "@masp/adapter-core"
import type { MessageLike, SessionContextLike, SystemPartLike } from "./types.js"

export interface ContextDecision {
  // The system part to append, or undefined when this request should get none (not a primary request, no table).
  part?: SystemPartLike | undefined
  // The work line to report, or undefined when there is none or it is unchanged.
  workingOn?: string | undefined
}

// Pure: given one request's context, the agent's id, the current table and the last reported work line, decide
// what to inject and what to report (LLD 05 §7.1). Auxiliary requests (title, compaction) carry no tools; the
// table is only for the agent loop.
export function buildSystemPart(
  c: Pick<SessionContextLike, "messages" | "tools">,
  agentID: string,
  view: RosterView | undefined,
  lastWorkingOn: string | undefined,
  opts: { maxLines?: number | undefined; shareWork?: boolean | undefined } = {},
): ContextDecision {
  if (Object.keys(c.tools ?? {}).length === 0) return {}
  const out: ContextDecision = {}
  if (opts.shareWork !== false) {
    const w = excerpt(lastUserText(c.messages))
    if (w !== undefined && w !== lastWorkingOn) out.workingOn = w
  }
  if (view) out.part = { type: "text", text: renderContext(view, agentID, { maxLines: opts.maxLines }) }
  return out
}

// OpenCode folds harness material (loaded AGENTS.md "Instructions from: …" blocks, system reminders) into the
// user turn as text parts ahead of the user's own words, which are the last text part. Take that one.
export function lastUserText(messages: readonly MessageLike[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!
    if (m.role !== "user") continue
    const texts = m.content.filter((p) => p.type === "text" && typeof p.text === "string" && (p.text as string).trim()).map((p) => p.text as string)
    const own = [...texts].reverse().find((t) => !/^\s*Instructions from:/i.test(t) && !/^\s*<system-reminder>/i.test(t) && !t.trimStart().startsWith(DISPATCH_FRAME_PREFIX) && !t.trimStart().startsWith("[MASP subspace "))
    if (own) return own
  }
  return undefined
}
