import type { RosterView } from "@masp/shared"
import { excerpt, renderContext } from "@masp/adapter-core"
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

export function lastUserText(messages: readonly MessageLike[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!
    if (m.role !== "user") continue
    const text = m.content.filter((p) => p.type === "text" && typeof p.text === "string").map((p) => p.text as string).join("\n")
    if (text.trim()) return text
  }
  return undefined
}
