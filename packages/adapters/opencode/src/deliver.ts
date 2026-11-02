import type { DeliveredVia, Dispatch, DispatchMode } from "@masp/shared"
import { claimAndDeliver, frameDispatches, type DispatchClient, type Logger } from "@masp/adapter-core"
import type { PluginHost, SessionInfo } from "./types.js"

export type SessionStatus = "idle" | "running" | "unknown"

// Tracks what the plugin last saw of each session from the events it already subscribes to (D3): a session is
// running from execution.started until idle / execution ended.
export class SessionStatusMap {
  private readonly status = new Map<string, SessionStatus>()

  note(sessionID: string, eventType: string): void {
    if (eventType === "session.execution.started") this.status.set(sessionID, "running")
    else if (eventType === "session.idle" || eventType.startsWith("session.execution.")) this.status.set(sessionID, "idle")
  }

  get(sessionID: string): SessionStatus {
    return this.status.get(sessionID) ?? "unknown"
  }
}

export type Decision = { channel: DeliveredVia; delivery: "queue" | "steer" } | "hold"

// Pure (LLD 06 §7.2): which synthetic delivery, or hold. `gone` means the host no longer has the session.
export function decideDelivery(status: SessionStatus, mode: DispatchMode, gone: boolean): Decision {
  if (gone) return "hold"
  if (mode === "steer" && status === "running") return { channel: "opencode.steer", delivery: "steer" }
  return { channel: "opencode.synthetic", delivery: "queue" }
}

export interface DelivererDeps {
  host: Pick<PluginHost, "session">
  client: DispatchClient
  statuses: SessionStatusMap
  findSession: (agentID: string) => Promise<string | undefined>
  acceptsSession?: (session: SessionInfo) => boolean
  confirmInvitation?: (sessionID: string, agentID: string, subspaceID: string) => Promise<unknown>
  signal?: AbortSignal
  log: Logger
}

// D8 for OpenCode: a dispatch for one of this plugin's sessions goes in through session.synthetic (S8): shown
// to the model as injected context, starting a turn on an idle session, queued or steered into a running one.
export function makeDeliverer(deps: DelivererDeps): (d: Dispatch) => Promise<DeliveredVia | undefined> {
  return async (d) => {
    if (deps.signal?.aborted) return undefined
    const sessionID = await deps.findSession(d.agent_id)
    if (!sessionID) return undefined
    if (typeof deps.host.session.synthetic !== "function") {
      deps.log.warn("this OpenCode has no session.synthetic; dispatches stay pending (masp_inbox still works)")
      return undefined
    }
    let gone = false
    try {
      const session = await deps.host.session.get({ sessionID })
      if (deps.acceptsSession && !deps.acceptsSession(session)) return undefined
    } catch {
      gone = true
    }
    const decision = decideDelivery(deps.statuses.get(sessionID), d.mode, gone)
    if (decision === "hold") return undefined
    return claimAndDeliver(deps.client, d, decision.channel, async (text) => {
      if (d.kind === "invitation" && d.subspace_id && deps.confirmInvitation) {
        // Human decisions may take minutes. Start now, independently of both model execution
        // and the polling loop, then deliver the invitation with its completed/pending outcome.
        const confirm = deps.confirmInvitation
        const room = d.subspace_id
        void (async () => {
          if (deps.signal?.aborted) return
          let outcome: string
          try {
            const result = await confirm(sessionID, d.agent_id, room)
            outcome = `Automatic native confirmation result: ${JSON.stringify(result)}. A pending, denied, expired or error result does not authorize participation.`
          } catch {
            outcome = "Native confirmation was refused or interrupted, or its result could not be collected. This delivery does not establish permission to participate."
          }
          if (deps.signal?.aborted) return
          await deps.host.session.synthetic!({ sessionID, text: `${text}\n\n[MASP invitation status. ${outcome} The invitation above is historical context. Do not repeat acceptance or request another prompt unless your user asks. If the outcome is uncertain, check masp_approval_status first.]`, description: "MASP invitation outcome", delivery: decision.delivery, metadata: { masp: { dispatch_id: d.dispatch_id } } })
        })().catch(() => deps.log.warn("invitation outcome could not reach the host; use masp_approval_status to recover"))
        return
      }
      await deps.host.session.synthetic!({ sessionID, text, description: "MASP dispatch", delivery: decision.delivery, metadata: { masp: { dispatch_id: d.dispatch_id } } })
    }, deps.log)
  }
}

export function makeBatchDeliverer(deps: DelivererDeps): (list: Dispatch[]) => Promise<number> {
  const one = makeDeliverer(deps)
  return async (list) => {
    const groups = new Map<string, Dispatch[]>()
    for (const d of list) {
      const key = d.kind === "message" ? `${d.agent_id}:${d.subspace_id ?? d.dispatch_id}:${d.mode}` : d.dispatch_id
      const group = groups.get(key) ?? []
      group.push(d); groups.set(key, group)
    }
    let count = 0
    for (const group of groups.values()) {
      if (deps.signal?.aborted) break
      try {
        const first = group[0]!
        if (group.length === 1) { if (await one(first)) count++; continue }
        const sessionID = await deps.findSession(first.agent_id)
        if (!sessionID || !deps.host.session.synthetic) continue
        const session = await deps.host.session.get({ sessionID })
        if (deps.acceptsSession && !deps.acceptsSession(session)) continue
        const decision = decideDelivery(deps.statuses.get(sessionID), first.mode, false)
        if (decision === "hold") continue
        const claimed: Dispatch[] = []
        for (const d of group) if ((await deps.client.delivered(d.dispatch_id, d.agent_id, decision.channel)).kind === "ok") claimed.push(d)
        if (!claimed.length) continue
        await deps.host.session.synthetic({ sessionID, text: frameDispatches(claimed), description: "MASP subspace messages", delivery: decision.delivery })
        count += claimed.length
      } catch { deps.log.warn("subspace delivery could not reach the host") }
    }
    return count
  }
}
