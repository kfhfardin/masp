import type { RosterView } from "@masp/shared"
import { DISPATCH_FRAME_PREFIX, renderContext } from "@masp/adapter-core"
import type { MessageLike, SessionContextLike, SystemPartLike } from "./types.js"

export interface ContextDecision {
  // The system part to append, or undefined when this request should get none (not a primary request, no table).
  part?: SystemPartLike | undefined
}

// Pure: given one request's context, the agent's id and the current table, decide what to inject (LLD 05 §7.1).
// Auxiliary requests (title, compaction) carry no tools; the table is only for the agent loop. Nothing from the
// user's messages is reported (LLD 09 §16).
export function buildSystemPart(
  c: Pick<SessionContextLike, "messages" | "tools">,
  agentID: string,
  view: RosterView | undefined,
  opts: { maxLines?: number | undefined } = {},
): ContextDecision {
  if (Object.keys(c.tools ?? {}).length === 0) return {}
  const out: ContextDecision = {}
  if (view) out.part = { type: "text", text: renderContext(view, agentID, { maxLines: opts.maxLines }) }
  return out
}

// Adds a text part at the end of a message. The request is the host's copy for this model call, so the message is changed in place.
export function appendText(m: MessageLike, text: string): void {
  ;(m as { content: unknown }).content = [...m.content, { type: "text", text }]
}

// The context block repeated on the user turn that first carried it, so every request built from the conversation (the agent
// loop's, the host's compaction, a generate request) has the same bytes there. Idempotent: a turn that already carries the
// text is left alone. False when the request does not reach that turn.
export function repeatAnchor(messages: readonly MessageLike[], anchor: { turn: number; text: string }): boolean {
  const turn = messages.filter((m) => m.role === "user")[anchor.turn - 1]
  if (!turn) return false
  const has = Array.isArray(turn.content) && turn.content.some((p) => (p as { type?: unknown; text?: unknown }).type === "text" && (p as { text?: unknown }).text === anchor.text)
  if (!has) appendText(turn, anchor.text)
  return true
}

// How many user turns the request carries: a new one is fresh activity, reported without its text (LLD 09 §16).
export function userTurns(messages: readonly MessageLike[]): number {
  return messages.filter((m) => m.role === "user").length
}

// OpenCode folds harness material (loaded AGENTS.md "Instructions from: …" blocks, system reminders) into the
// user turn as text parts ahead of the user's own words, which are the last text part. Take that one.
export function lastUserText(messages: readonly MessageLike[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!
    if (m.role !== "user") continue
    const texts = m.content.filter((p) => p.type === "text" && typeof p.text === "string" && (p.text as string).trim()).map((p) => p.text as string)
    const own = [...texts].reverse().find((t) => !/^\s*Instructions from:/i.test(t) && !/^\s*<system-reminder>/i.test(t) && !t.trimStart().startsWith(DISPATCH_FRAME_PREFIX) && !t.trimStart().startsWith("[MASP subspace ") && !t.trimStart().startsWith("[MASP] You are"))
    if (own) return own
  }
  return undefined
}
