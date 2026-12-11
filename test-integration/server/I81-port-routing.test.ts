import { readFileSync } from "node:fs"
import { join } from "node:path"
import { afterAll, beforeAll, expect, it } from "vitest"
import { PORT_NOTICE_REF, WORK_ORDER_MARK, parseWorkOrder, type Delivery } from "@masp/shared"
import { authHeaders, startServer, type RunningServer } from "../helpers/server.js"
import { asOwner, registerAgent } from "../helpers/connectors.js"
import { PORT_ENV, asPort, deliver, finishJob, pendingOf, pollJobs, readAs, reportSteps, sayAs } from "../helpers/port.js"

// LLD 16 §7.1, §7.4, §7.5, §7.7, §7.8, §7.11, §7.12 (owner 2026-12-11, I81 approved): the server side of the Port, with the
// worker and the Port session stood in for over HTTP. A message to an idle thread goes to its Port; the Port answers as the
// thread, marked `via port`; what it leaves becomes items in one work order; the receipt follows each state; a reply closes
// an item; a `do` item needs work first; the records hold no text; the 2% mark is reported and stops nothing.
let server: RunningServer
let a: string, b: string, room: string
const base = () => server.baseUrl
const P = "claude-code" as const
const delivery = (body: Record<string, unknown>) => (body.delivery as Delivery[])[0]!

beforeAll(async () => {
  server = await startServer({ env: PORT_ENV })
  a = await registerAgent(base(), P, "i81-asker", "C:/src/i81")
  b = await registerAgent(base(), P, "i81-thread", "C:/src/i81")
  const opened = await fetch(base() + "/v1/subspaces", { method: "POST", headers: authHeaders(base(), a, P), body: JSON.stringify({ agent_id: a, purpose: "I81 review", members: [b] }) })
  room = ((await opened.json()) as { subspace_id: string }).subspace_id
  const joined = await fetch(`${base()}/v1/subspaces/${room}/invitations/answer`, { method: "POST", headers: authHeaders(base(), b, P), body: JSON.stringify({ agent_id: b, answer: "accept" }) })
  expect(joined.status).toBe(200)
}, 120_000)
afterAll(async () => { await server.stop() })

it("I81: a message to an idle thread goes to its Port, which answers as the thread or leaves a work order", async () => {
  // Without a worker there is no Port: the message follows the rules it always did.
  const before = await sayAs(base(), a, P, room, "is the callback fix merged?")
  expect(["will_wake", "held", "delivered"]).toContain(delivery(before.body).state)
  for (const d of await pendingOf(base(), b, P)) await deliver(base(), b, P, d.dispatch_id, "claude-code.context")

  // The worker polls: from now a Port can be started for this host.
  expect(await pollJobs(base(), P)).toEqual([])
  const asked = await sayAs(base(), a, P, room, "which branch has the callback fix?")
  expect(delivery(asked.body)).toMatchObject({ to: "@i81-thread", state: "to_port" })
  // The thread's own dispatch for it starts no turn while the Port has it.
  expect((await pendingOf(base(), b, P)).filter((d) => d.kind === "message").every((d) => d.wake === false)).toBe(true)

  const [job] = await pollJobs(base(), P)
  expect(job).toMatchObject({ agent_id: b, limits: { turns: 8, input_tokens: 30000, seconds: 120 } })
  expect(job!.port_key.startsWith("pk_")).toBe(true)
  expect(job!.brief.questions).toEqual([expect.objectContaining({ from: "@i81-asker", what: "message", text: "which branch has the callback fix?", subspace_id: room })])
  expect(job!.brief.rooms[0]!.messages.at(-1)).toMatchObject({ from: "@i81-asker", text: "which branch has the callback fix?" })
  // One job per Agent at a time: a second poll hands out nothing for it.
  expect(await pollJobs(base(), P)).toEqual([])

  // The Port speaks as the thread, with the thread's rights, marked.
  const said = await asPort(base(), job!.port_key, `/v1/subspaces/${room}/messages`, { agent_id: b, text: "It is on fix/cb; tests not yet run." })
  expect(said.status).toBe(200)
  // It cannot act outside MASP's rooms and tools, and not as anyone else.
  expect((await asPort(base(), job!.port_key, `/v1/agents/${b}/activity`, { at: Date.now() })).status).toBe(403)
  expect((await asPort(base(), job!.port_key, `/v1/subspaces/${room}/messages`, { agent_id: a, text: "as the asker" })).status).toBe(403)
  expect((await asPort(base(), job!.port_key, "/v1/events")).status).toBe(403)

  expect((await finishJob(base(), P, job!.job_id, { outcome: "answer", text: "", digest: 'room "I81 review", to @i81-asker: the fix is on fix/cb, tests not yet run.' })).body).toEqual({ state: "answered" })
  // The key ends with the job.
  expect((await asPort(base(), job!.port_key, `/v1/subspaces/${room}/messages`, { agent_id: b, text: "late" })).status).toBe(401)

  const read = await readAs(base(), a, P, room)
  const answer = (read.messages as { text: string; via?: string; from: string }[]).find((m) => m.text.startsWith("It is on fix/cb"))
  expect(answer).toMatchObject({ from: "@i81-thread", via: "port" })

  // The thread is told once, at its next prompt, by a notice that starts no turn: the digest, and no message of the exchange.
  let pending = await pendingOf(base(), b, P)
  expect(pending.filter((d) => d.kind === "message")).toEqual([])
  const notice = pending.find((d) => d.ref?.startsWith(PORT_NOTICE_REF))!
  expect(notice).toMatchObject({ kind: "system", wake: false })
  expect(notice.text).toContain("[MASP port] While you worked, your port answered for you")
  expect(notice.text).toContain("the fix is on fix/cb")
  expect(notice.text).not.toContain(WORK_ORDER_MARK)
  expect(await deliver(base(), b, P, notice.dispatch_id, "claude-code.context")).toBe(200)

  // What the Port cannot settle it leaves as items: one work order, fixed in shape.
  const two = await sayAs(base(), a, P, room, "please run the callback tests on fix/cb and post the result")
  expect(delivery(two.body).state).toBe("to_port")
  const [job2] = await pollJobs(base(), P)
  const messageID = String(two.body.message_id)
  expect((await finishJob(base(), P, job2!.job_id, { outcome: "defer", text: "needs the thread: it has to run tests", digest: "", items: [
    { kind: "do", need: "run the callback tests on fix/cb and post the result", message_ids: [messageID], port_gave: "said you will run them" },
    { kind: "decide", need: "choose migration plan A (online) or B (downtime)", subspace_id: room },
  ] })).body).toEqual({ state: "deferred" })

  pending = await pendingOf(base(), b, P)
  const order = pending.find((d) => d.ref?.startsWith(PORT_NOTICE_REF))!
  expect(order.text.startsWith(WORK_ORDER_MARK)).toBe(true)
  const parsed = parseWorkOrder(order.text)!
  expect(parsed.items.map((i) => [i.id, i.kind, i.from, i.room, i.subspace_id])).toEqual([["w1", "do", "@i81-asker", "I81 review", room], ["w2", "decide", "@i81-asker", "I81 review", room]])
  expect(parsed).toMatchObject({ order: 1, open_before: 0, more: 0 })
  expect(order.text).toContain('"port_gave":"said you will run them"')
  // The thread was seen moments ago, so it is taken to be in a turn: the order is carried at the end of that turn.
  expect(order.wake).toBeUndefined()
  let asks = (await readAs(base(), a, P, room)).asks as Delivery[]
  expect(asks.map((d) => [d.item, d.state])).toEqual([["w1", "will_wake"], ["w2", "will_wake"]])

  // The thread's turn: the order reaches it, its hooks report the turn, the askers see it move.
  expect(await reportSteps(base(), b, P, { turn: "start" })).toBe(200)
  expect(await deliver(base(), b, P, order.dispatch_id, "claude-code.context")).toBe(200)
  asks = (await readAs(base(), a, P, room)).asks as Delivery[]
  expect(asks.map((d) => d.state)).toEqual(["in_progress", "in_progress"])
  expect(asks[0]!.progress).toMatchObject({ steps: 0, per_item: false })

  // A reply closes the `decide` item. The `do` item needs work in the turn first.
  expect((await sayAs(base(), b, P, room, "Plan A. I will run the tests next.")).status).toBe(200)
  asks = (await readAs(base(), a, P, room)).asks as Delivery[]
  expect(asks.map((d) => [d.item, d.state])).toEqual([["w1", "in_progress"], ["w2", "replied"]])
  expect(await reportSteps(base(), b, P, { steps: [{ kind: "read", target: "src/callback.ts" }, { kind: "command", target: "npm test -- callback" }], texts: ["Running the callback tests now."] })).toBe(200)
  asks = (await readAs(base(), a, P, room)).asks as Delivery[]
  expect(asks[0]).toMatchObject({ item: "w1", state: "in_progress", progress: { steps: 2, last: "command", paths: ["src/callback.ts"], doing: "Running the callback tests now." } })
  expect((await sayAs(base(), b, P, room, "Callback tests pass on fix/cb: 14 of 14.")).status).toBe(200)
  asks = (await readAs(base(), a, P, room)).asks as Delivery[]
  expect(asks.map((d) => [d.item, d.state])).toEqual([["w1", "replied"], ["w2", "replied"]])
  expect(await reportSteps(base(), b, P, { turn: "end" })).toBe(200)

  // The room shows one current status entry per item, written by MASP; the thread's own memory hides the trail from it.
  const view = (await readAs(base(), a, P, room, "&since_seq=0")).messages as { kind: string; text: string }[]
  const status = view.filter((m) => m.text.startsWith("[status "))
  expect(status.map((m) => m.text.slice(0, 11))).toEqual(["[status w2]", "[status w1]"])
  expect(status.every((m) => m.text.endsWith("replied."))).toBe(true)
  const self = await readAs(base(), b, P, "self")
  const fields = (self.fields as { name: string }[]).map((f) => f.name)
  expect(fields).toContain("work_order")
  expect(fields).not.toContain("trail_recent")

  // A Port that returns nothing is tried once more, then the ask still reaches the thread as an item.
  const three = await sayAs(base(), a, P, room, "one more question")
  expect(delivery(three.body).state).toBe("to_port")
  const [first] = await pollJobs(base(), P)
  expect((await finishJob(base(), P, first!.job_id, null, { error: "host_login_failed" })).body).toEqual({ state: "queued" })
  const [again] = await pollJobs(base(), P)
  expect(again!.job_id).toBe(first!.job_id)
  expect((await finishJob(base(), P, again!.job_id, null, { error: "host_login_failed" })).body).toEqual({ state: "failed" })
  const fallback = parseWorkOrder((await pendingOf(base(), b, P)).find((d) => d.ref?.startsWith(PORT_NOTICE_REF))!.text)!
  expect(fallback.items).toEqual([expect.objectContaining({ id: "w3", kind: "answer", need: "see the room: your port could not answer this" })])

  // The owner sees the jobs, items and wakes with no text; the ledger marks what a Port did; nothing holds a question,
  // an answer or a `need`, and the database only sealed copies. Port use is reported against the 2% mark and stops nothing.
  const overview = (await asOwner(base(), "/v1/port/overview")).body as { jobs: { state: string }[]; items: { id: string; state: string }[]; share: { mark_pct: number } }
  expect(overview.jobs.map((j) => j.state)).toEqual(["answered", "deferred", "failed"])
  expect(overview.items.map((i) => [i.id, i.state])).toEqual([["w1", "replied"], ["w2", "replied"], ["w3", "open"]])
  expect(overview.share.mark_pct).toBe(2)
  const events = (await asOwner(base(), "/v1/events?limit=500")).body as { events: { type: string; payload: Record<string, unknown> }[] }
  const types = events.events.map((e) => e.type)
  for (const t of ["port.queued", "port.started", "port.answered", "port.deferred", "port.failed", "port.item_opened", "port.item_ordered", "port.item_replied", "port.wake", "port.act"]) expect(types).toContain(t)
  expect(events.events.filter((e) => e.type === "subspace.message" && e.payload.via === "port")).toHaveLength(1)
  const everything = JSON.stringify([events, overview]) + readFileSync(join(server.dataDir, "masp.db")).toString("latin1")
  for (const text of ["which branch has the callback fix", "It is on fix/cb", "choose migration plan A", "run the callback tests on fix/cb", "Running the callback tests now"]) expect(everything).not.toContain(text)
  expect((await fetch(base() + "/v1/port/overview", { headers: authHeaders(base(), a, P) })).status).toBe(403)
}, 120_000)
