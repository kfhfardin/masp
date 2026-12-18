import { WORK_ORDER_MARK, parseWorkOrder, type Delivery, type WorkOrder } from "@masp/shared"
import type { AdapterHarness, HostSession, Rig } from "../harness/index.js"
import { get, startServer, waitFor, type RunningServer } from "./server.js"
import { PORT_ENV } from "./port.js"

// LLD 16 adapter tests: one MainSpace with the Port on, one rig of the host under test, and the sessions a case needs.
export type Agent = { agent_id: string; handle: string; host_session_id: string }
export interface PortCase {
  server: RunningServer
  rig: Rig
  base: string
  sessions: HostSession[]
  agents: Agent[]
  // A two-member room, joined, with nothing unread.
  room(owner: number, member: number, purpose: string): Promise<string>
  // One worker round: the Port sessions and resumes MainSpace has for this host run to their end.
  round(): Promise<void>
  say(from: number, room: string, text: string, to?: number[], wake?: boolean): Promise<Delivery[]>
  // Where the caller's own requests in a room (or on the board) stand now.
  asks(from: number, room: string): Promise<Delivery[]>
  // The work order the thread has been given, when it has one: at its prompt on a host whose hooks carry it, or as the
  // message that woke it on OpenCode.
  order(thread: number, promptText?: string): Promise<{ order: WorkOrder; text: string }>
  close(): Promise<void>
}

export const agentOf = async (base: string, s: HostSession) => ((await get(base, "/v1/agents?limit=200")).json.agents as Agent[]).find((a) => a.host_session_id === s.id)

export async function openCase(h: AdapterHarness, titles: string[], env: Record<string, string> = {}): Promise<PortCase> {
  const server = await startServer({ env: { ...PORT_ENV, ...env } })
  const base = server.baseUrl
  let rig: Rig
  try { rig = await h.open(); await rig.install(base) } catch (e) { await server.stop(); throw e }
  const sessions: HostSession[] = []
  for (const t of titles) sessions.push(await rig.openSession(t))
  await waitFor(async () => (await Promise.all(sessions.map((s) => agentOf(base, s)))).every(Boolean), 30_000, "sessions registered")
  const agents = (await Promise.all(sessions.map((s) => agentOf(base, s)))) as Agent[]
  const round = async () => { const r = await rig.portRound(base); if (r.code !== 0) throw new Error("port round failed: " + r.out) }
  // The first round finds nothing; from then MainSpace knows a Port can be started on this host.
  await round()
  return {
    server, rig, base, sessions, agents, round,
    async room(owner, member, purpose) {
      const id = String((await rig.callTool(sessions[owner]!, "masp_subspace_open", { purpose, members: [agents[member]!.handle] })).subspace_id)
      await rig.callTool(sessions[member]!, "masp_subspace_accept", { subspace_id: id })
      await rig.prompt(sessions[member]!, "read the room notice")
      if (h.activeHookDelivery) await rig.finishTurn(sessions[member]!)
      await rig.callTool(sessions[member]!, "masp_subspace_read", { subspace_id: id })
      // The invitation was answered by the thread itself; a job queued for it has nothing left to ask.
      await round()
      return id
    },
    async say(from, room, text, to, wake) {
      const r = await rig.callTool(sessions[from]!, "masp_subspace_say", { subspace_id: room, text, ...(to ? { to: to.map((i) => agents[i]!.handle) } : {}), ...(wake ? { wake: true } : {}) })
      return (r.delivery ?? []) as Delivery[]
    },
    async asks(from, room) {
      return ((await rig.callTool(sessions[from]!, "masp_subspace_read", { subspace_id: room })).asks ?? []) as Delivery[]
    },
    async order(thread, promptText = "what is next?") {
      const s = sessions[thread]!
      // At its own prompt the order is in what its model was given; a thread woken or resumed for it got it as the prompt
      // of that turn, which the stand-in model records.
      const has = async () => (await rig.modelInputs(s)).find((t) => t.includes(WORK_ORDER_MARK))
        ?? rig.portRuns().filter((r) => r.kind === "resume" && r.prompt.includes(WORK_ORDER_MARK) && ((r as { session?: string }).session ?? s.id) === s.id).at(-1)?.prompt
      let text = await has()
      if (!text && h.activeHookDelivery) { const block = await rig.prompt(s, promptText); text = block?.includes(WORK_ORDER_MARK) ? block : await has() }
      if (!text) { await waitFor(async () => Boolean(await has()), 45_000, "the work order reaching the thread"); text = await has() }
      const order = parseWorkOrder(text!)
      if (!order) throw new Error("no work order in: " + text!.slice(0, 400))
      return { order, text: text! }
    },
    async close() { await rig.close(); await server.stop() },
  }
}
