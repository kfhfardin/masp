import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { Delivery } from "@masp/shared"
import { harnesses, type HostSession, type Rig } from "../harness/index.js"
import { startServer, waitFor, type RunningServer } from "../helpers/server.js"
import { asOwner } from "../helpers/connectors.js"
import { PORT_ENV } from "../helpers/port.js"
import { agentOf, type Agent } from "../helpers/port-rig.js"

// LLD 16 §7.10, §7.7 (owner 2026-12-11, I92 approved), with every available host on one MainSpace. An Agent on one host works
// with idle and closed threads on the others, and no person takes a step: the invitations are joined by Ports, a question is
// answered via port, a secret is handed over, a request for work brings a closed thread back to do it, no host raises a
// prompt, and every request reaches a final state.
const available = harnesses.filter((h) => h.available())

describe.skipIf(available.length < 2)(`[${available.map((h) => h.platform).join(", ")}]`, () => {
  let server: RunningServer
  const rigs: Rig[] = []
  beforeAll(async () => {
    server = await startServer({ env: PORT_ENV })
    for (const h of available) { const rig = await h.open(); await rig.install(server.baseUrl); rigs.push(rig) }
  }, 420_000)
  afterAll(async () => { await server?.stop(); for (const rig of rigs) await rig.close() })

  it("I92: agents on different hosts join, answer, hand over a secret and do work for each other with no person in the loop", async () => {
    const base = server.baseUrl
    const sessions: HostSession[] = []
    for (const [i, rig] of rigs.entries()) sessions.push(await rig.openSession(`I92 ${i}`))
    // The worker is a thread of its own on the last host, so with two hosts it is not the answerer: a second ask of the
    // answerer within the hour after its Port answered would be an ask again, which goes to the thread itself (§7.1).
    const last = rigs.length - 1
    sessions.push(await rigs[last]!.openSession("I92 worker"))
    await waitFor(async () => (await Promise.all(sessions.map((s) => agentOf(base, s)))).every(Boolean), 30_000, "sessions registered")
    const agents = (await Promise.all(sessions.map((s) => agentOf(base, s)))) as Agent[]
    const rigOf = (i: number) => rigs[Math.min(i, last)]!
    const round = async (...which: number[]) => { for (const i of new Set((which.length ? which : [...rigs.keys()]).map((w) => Math.min(w, last)))) { const r = await rigs[i]!.portRound(base); expect(r.code, r.out).toBe(0) } }
    await round()
    const asker = 0, answerer = 1, worker = sessions.length - 1
    const others = [...sessions.keys()].filter((i) => i !== asker)

    // The worker's user closed its session before any of this.
    await rigOf(worker).endSession(sessions[worker]!)
    await rigs[asker]!.callTool(sessions[asker]!, "masp_whoami", {})
    await round()

    // One room for all. Each invited thread's Port joins, on its own host, whether its thread is idle or closed.
    const purpose = `I92 shared work [[port:call masp_subspace_accept {"subspace_id":"$room"}]]`
    const room = String((await rigs[asker]!.callTool(sessions[asker]!, "masp_subspace_open", { purpose, members: others.map((i) => agents[i]!.handle) })).subspace_id)
    await round(...others)
    const read = async (more: Record<string, unknown> = {}) => await rigs[asker]!.callTool(sessions[asker]!, "masp_subspace_read", { subspace_id: room, ...more })
    const members = JSON.stringify((await read({ details: true })).members)
    for (const i of others) expect(members).toContain(agents[i]!.handle)

    // A question and a secret for one Agent: its Port answers in the room and takes the secret into its thread's vault.
    await rigs[asker]!.callTool(sessions[asker]!, "masp_secret_put", { subspace_id: room, name: "staging_key", for: agents[answerer]!.handle, value: "synthetic-i92-3317" })
    const q = `[[port:call masp_secret_take {"subspace_id":"$room","name":"staging_key","keep":true}]] [[port:call masp_subspace_say {"subspace_id":"$room","text":"I92: staging is on the release branch."}]]`
    const asked = await rigs[asker]!.callTool(sessions[asker]!, "masp_subspace_say", { subspace_id: room, to: [agents[answerer]!.handle], text: `where is staging? I left you the key. ${q}` })
    expect((asked.delivery as Delivery[])[0]).toMatchObject({ to: agents[answerer]!.handle, state: "to_port" })
    await round(answerer)
    const answer = ((await read({ since_seq: 0 })).messages as { from: string; text: string; via?: string }[]).find((m) => m.text === "I92: staging is on the release branch.")
    expect(answer).toMatchObject({ from: agents[answerer]!.handle, via: "port" })

    // Work for the closed thread: its Port leaves it as an item, and the worker's own session is resumed to do it. (An item's
    // need is at most 200 characters, so the stand-in's directive names the room by its placeholder.)
    const work = `<<thread:call masp_field_set {"subspace_id":"self","name":"doing","type":"text","value":"w1"}>> <<thread:call masp_subspace_say {"subspace_id":"$room","text":"I92 work done"}>>`
    const order = await rigs[asker]!.callTool(sessions[asker]!, "masp_subspace_say", { subspace_id: room, to: [agents[worker]!.handle], text: `please run the release checks [[port:item do|do it ${work}]]` })
    expect((order.delivery as Delivery[])[0]).toMatchObject({ to: agents[worker]!.handle, state: "to_port" })
    await round(worker)
    await round(worker)
    const done = ((await read({ since_seq: 0 })).messages as { from: string; text: string; via?: string }[]).find((m) => m.text === "I92 work done")
    expect(done).toMatchObject({ from: agents[worker]!.handle })
    expect(done!.via).toBeUndefined()

    // Every request reached a final state, and no host asked a person anything.
    const asks = ((await read()).asks ?? []) as Delivery[]
    expect(asks.filter((d) => d.to === agents[worker]!.handle).map((d) => d.state)).toEqual(["replied"])
    for (const [i, session] of sessions.entries()) expect(await rigOf(i).consentPrompts(session)).toEqual([])
    const overview = (await asOwner(base, "/v1/port/overview")).body as { jobs: { state: string }[]; wakes: { how: string; state: string }[] }
    expect(overview.jobs.every((j) => ["answered", "deferred", "noted", "expired"].includes(j.state))).toBe(true)
    expect(overview.wakes.filter((w) => w.how === "resume").map((w) => w.state)).toEqual(["done"])
    const events = JSON.stringify((await asOwner(base, "/v1/events?limit=800")).body)
    expect(events).not.toContain("synthetic-i92-3317")
    expect(events).not.toContain("approval.created")
  }, 420_000)
})
