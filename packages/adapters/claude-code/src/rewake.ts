// LLD 14 §13.3 (spike S5): the background `Stop` hook that gives an idle Claude Code session its continuous rooms' messages.
// Armed at each Stop (`async` + `asyncRewake`), it holds one long-poll and costs no tokens while it waits. When a message that
// may wake arrives (MainSpace applied the room's rules: addressed, budget, pause, the cold hold), it is claimed and returned;
// the hook prints it and exits 2, which wakes the session with it. Nothing for an Agent in no continuous room.
import { PORT_NOTICE_REF } from "@masp/shared"
import { claimAndDeliver, silentLogger, type DispatchClient } from "@masp/adapter-core"

export interface RewakeClient extends DispatchClient {
  subspaceCall(name: string, input: Record<string, unknown>, agentID: string): Promise<unknown>
}
export interface RewakeOptions {
  deadline: number          // stop waiting before the host's hook timeout
  now: () => number
  current: () => boolean    // false once a newer Stop armed another waiter for this session: this one ends
  pollS?: number
  sleep?: (ms: number) => Promise<void>
  // LLD 16 §7.6: whether this MainSpace has the Port on. Then every idle session waits, because a work order may wake it.
  port?: () => Promise<boolean>
}

export async function rewakeWait(client: RewakeClient, agentID: string, opts: RewakeOptions): Promise<string | undefined> {
  // LLD 16 §7.6: with the Port on, every idle session waits, because a work order its Port left may wake it. The wait is one
  // long-poll and costs no tokens; it is also what tells MainSpace this session can be woken. Without the Port, only an
  // Agent in a continuous room waits.
  if (!(await opts.port?.().catch(() => false))) {
    const rooms = await client.subspaceCall("masp_subspaces", { scope: "mine", state: "open" }, agentID) as { subspaces?: { mode?: string }[] } | undefined
    if (!rooms?.subspaces?.some((s) => s.mode === "continuous")) return undefined
  }
  while (opts.now() < opts.deadline && opts.current()) {
    const left = Math.floor((opts.deadline - opts.now()) / 1000)
    const pending = await client.pending({ agentID, wait: Math.max(1, Math.min(opts.pollS ?? 25, left)) })
    if (!opts.current()) return undefined
    const wakeable = (pending ?? []).filter((d) => d.wake !== false && (d.continuous === true || (d.kind === "system" && !d.subspace_id && d.ref?.startsWith(PORT_NOTICE_REF) === true)))
    // Only messages that may not wake are pending (the long-poll answers at once then): look again a little later.
    if (!wakeable.length) { if (pending === undefined) return undefined; if (pending.length) await (opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(5_000); continue }
    const parts: string[] = []
    for (const d of wakeable) await claimAndDeliver(client, d, "claude-code.rewake", async (text) => { parts.push(text) }, silentLogger)
    if (parts.length) return parts.join("\n\n")
  }
  return undefined
}
