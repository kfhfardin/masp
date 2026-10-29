import type { DeliveredVia, Dispatch } from "@masp/shared"
import type { Logger } from "./log.js"

// Box 6 Part 1 (LLD 06 §6.3): the text the model sees. Pure; identical on every platform. The body is verbatim:
// the Principal wrote it to this agent on purpose. The frame names the sender, the id, the time and the channel,
// and says it is not the user's words.
export function frameDispatch(d: Dispatch): string {
  const when = new Date(d.created_at).toISOString().replace("T", " ").slice(0, 16) + " UTC"
  const who = d.sender.startsWith("prn_") ? `the owner (${d.sender_name})` : d.sender_name
  return [
    `[MASP dispatch ${d.dispatch_id} from ${who} · ${when}]`,
    d.text,
    `[End of dispatch. This reached you through MASP from ${who} of this MainSpace, not from the user in this session. Work on it as you would on the owner's instruction, within this session's rules. When you are done, call masp_ack {dispatch_id: "${d.dispatch_id}"} with a one-line note of the outcome. If it is not something you should do here, say so in the note.]`,
  ].join("\n")
}

export function frameDispatches(list: Dispatch[]): string {
  return [...list].sort((a, b) => a.created_at - b.created_at).map(frameDispatch).join("\n\n")
}

export const DISPATCH_FRAME_PREFIX = "[MASP dispatch "

export interface DispatchClient {
  // Pending dispatches, held up to `wait` seconds when none. Never throws; undefined means "could not ask".
  pending(opts: { platform?: string | undefined; agentID?: string | undefined; wait?: number | undefined; signal?: AbortSignal | undefined }): Promise<Dispatch[] | undefined>
  delivered(dispatchID: string, agentID: string, via: DeliveredVia): Promise<DeliveredOutcome>
}

export type DeliveredOutcome = { kind: "ok"; value: Dispatch } | { kind: "already"; via: string | null } | { kind: "error"; status: number }

export interface PollerDeps {
  client: DispatchClient
  log: Logger
  platform: string
  waitS?: number | undefined
  // Deliver one dispatch; return the channel used, or undefined to leave it pending (unknown session, no channel open).
  deliver: (d: Dispatch) => Promise<DeliveredVia | undefined>
  sleep?: ((ms: number) => Promise<void>) | undefined
}

// The long-poll loop shared by every adapter with a long-lived process (LLD 06 §3.1). Report-then-deliver: a
// crash between the two loses one delivery visibly (the dashboard reads delivered); the other order could
// deliver twice. A 409 means another instance or masp_inbox got there first.
export class DispatchPoller {
  private readonly abort = new AbortController()
  private running: Promise<void> | undefined
  private readonly sleep: (ms: number) => Promise<void>

  constructor(private readonly deps: PollerDeps) {
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)))
  }

  start(): void {
    if (!this.running) this.running = this.loop()
  }

  async stop(): Promise<void> {
    this.abort.abort()
    await this.running?.catch(() => {})
  }

  // One poll round: fetch (long-poll), deliver each. Exposed for the unit test; `start` loops it. A poll cut by
  // stop() or by the server going away is "could not ask", never a thrown error.
  async once(): Promise<number> {
    const list = await this.deps.client.pending({ platform: this.deps.platform, wait: this.deps.waitS ?? 25, signal: this.abort.signal }).catch(() => undefined)
    if (list === undefined) return -1
    let delivered = 0
    for (const d of list) {
      if (this.abort.signal.aborted) break
      try {
        const via = await this.deps.deliver(d)
        if (via) delivered++
      } catch (e) {
        this.deps.log.warn(`dispatch ${d.dispatch_id} delivery failed; left pending`, e)
      }
    }
    return delivered
  }

  private async loop(): Promise<void> {
    let backoff = 1_000
    while (!this.abort.signal.aborted) {
      const n = await this.once()
      if (this.abort.signal.aborted) break
      if (n < 0) {
        await this.sleep(backoff)
        backoff = Math.min(backoff * 2, 30_000)
      } else backoff = 1_000
    }
  }
}

// What an adapter does per dispatch around its host channel: claim it (delivered, once), then put it in front of
// the model. Returns the channel on success, undefined when it must stay pending.
export async function claimAndDeliver(
  client: DispatchClient,
  d: Dispatch,
  via: DeliveredVia,
  put: (text: string) => Promise<void>,
  log: Logger,
): Promise<DeliveredVia | undefined> {
  const r = await client.delivered(d.dispatch_id, d.agent_id, via)
  if (r.kind === "already") {
    log.debug(`dispatch ${d.dispatch_id} already delivered via ${r.via}`)
    return undefined
  }
  if (r.kind === "error") return undefined
  await put(frameDispatch(d))
  return via
}
