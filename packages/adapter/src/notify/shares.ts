import { oneLine } from "@masp/adapter-core"
import type { ShareNotice } from "@masp/shared"

// LLD 15 §8.1: everyone is told. A local notice to the user for each share, update, widening, narrowing or withdrawal by one
// of this machine's Agents, once. It informs; it never asks or blocks. Metadata only: who, what, for whom, and how to undo it.
export interface ShareNoticeText { id: string; title: string; body: string }
const VERB: Record<string, string> = { shared: "shared", updated: "updated", widened: "widened", narrowed: "narrowed", withdrawn: "withdrew" }
const REACH = (scope: string) => (scope === "all" ? "all agents" : scope.startsWith("host/") ? `${scope.slice(5)} agents` : scope.startsWith("space/") ? "one space" : scope)

// Which shares to announce now, and the ids to remember (the last 500). A share seen before the worker first ran is remembered
// without a notice, so installing or upgrading does not replay a day of history. Pure.
export function planShareNotices(shares: ShareNotice[], seen: readonly string[] | undefined): { notices: ShareNoticeText[]; seen: string[] } {
  if (seen === undefined) return { notices: [], seen: shares.map((s) => s.id).slice(0, 500) }
  const known = new Set(seen)
  const notices = shares.filter((s) => !known.has(s.id)).map((s) => {
    const who = oneLine(s.handle).slice(0, 60), name = oneLine(s.name).slice(0, 40)
    // LLD 15 §9.1: a global secret put by one of this machine's Agents. Its name only, never its value.
    if (s.action === "secret") return { id: s.id, title: `MASP global secret ${s.result === "updated" ? "updated" : "added"}`, body: `${who} ${s.result === "updated" ? "updated" : "put"} the global secret ${name} for every agent. To retire it: masp secrets retire ${name}` }
    const what = s.result === "withdrawn" ? `${who} withdrew the common tool ${name}.` : `${who} ${VERB[s.result] ?? oneLine(s.result)} the common tool ${name} for ${REACH(s.scope)}.`
    return { id: s.id, title: "MASP common tool " + (VERB[s.result] ?? "changed"), body: `${what} To undo: masp connector off ${name}` }
  })
  return { notices, seen: [...shares.map((s) => s.id), ...seen].filter((id, i, all) => all.indexOf(id) === i).slice(0, 500) }
}
