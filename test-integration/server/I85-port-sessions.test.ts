import { afterAll, beforeAll, expect, it } from "vitest"
import type { Delivery } from "@masp/shared"
import { authHeaders, startServer, type RunningServer } from "../helpers/server.js"
import { asOwner, registerAgent } from "../helpers/connectors.js"
import { PORT_ENV, asPort, finishJob, pollJobs, sayAs } from "../helpers/port.js"

// LLD 16 §7.11, §7.12 (owner 2026-12-11, I85 approved). A Port session is recorded under its thread and is not a new Agent;
// it gets no Port of its own; two Ports converse and stop after four messages with no thread taking part; a Port's tokens
// are counted apart; MASP_PORT_CONCURRENCY bounds the sessions at once; MASP_PORTS=off leaves the rules as they were.
const P = "claude-code" as const
const delivery = (body: Record<string, unknown>) => (body.delivery as Delivery[])[0]!
const open = async (base: string, a: string, b: string, purpose: string) => {
  const opened = await fetch(base + "/v1/subspaces", { method: "POST", headers: authHeaders(base, a, P), body: JSON.stringify({ agent_id: a, purpose, members: [b] }) })
  const room = ((await opened.json()) as { subspace_id: string }).subspace_id
  await fetch(`${base}/v1/subspaces/${room}/invitations/answer`, { method: "POST", headers: authHeaders(base, b, P), body: JSON.stringify({ agent_id: b, answer: "accept" }) })
  return room
}

let server: RunningServer
beforeAll(async () => { server = await startServer({ env: { ...PORT_ENV, MASP_PORT_CONCURRENCY: "2" } }) }, 120_000)
afterAll(async () => { await server.stop() })

it("I85: a Port is its thread's second session, not an Agent; Ports alone stop after four messages; sessions at once are bounded", async () => {
  const base = server.baseUrl
  const c = await registerAgent(base, P, "i85-c", "C:/src/i85"), d = await registerAgent(base, P, "i85-d", "C:/src/i85")
  const room = await open(base, c, d, "I85 ports")
  const agents = async () => ((await asOwner(base, "/v1/agents?limit=200")).body as { agents: { agent_id: string; kind: string }[] }).agents
  const before = (await agents()).length
  expect(await pollJobs(base, P)).toEqual([])

  // C's thread asks. D's Port answers: that answers what C's thread asked, so it goes to C's thread. From then on each
  // side's Port speaks to a side whose thread did not ask: Port to Port. After four messages in a row with no thread
  // taking part, the next one is held for its thread and no job is started for it.
  expect(delivery((await sayAs(base, c, P, room, "start")).body).state).toBe("to_port")
  const states: string[] = []
  let speaker = d
  for (let n = 1; n <= 6; n++) {
    const [job] = await pollJobs(base, P)
    if (!job) break
    expect(job.agent_id).toBe(speaker)
    const said = await asPort(base, job.port_key, `/v1/subspaces/${room}/messages`, { agent_id: speaker, text: `ports talk ${n}` })
    expect(said.status).toBe(200)
    expect((await finishJob(base, P, job.job_id, { outcome: "answer", text: "", digest: `ports talk ${n}` })).body).toEqual({ state: "answered" })
    const d1 = delivery(said.body)
    states.push(`${n}:${d1.state}${d1.reason ? "/" + d1.reason : ""}`)
    speaker = speaker === d ? c : d
    // The first message answered C's thread, so no job follows it: C's own Port is asked by a message from D's Port next.
    if (n === 1) { const again = await asPort(base, job.port_key, `/v1/subspaces/${room}/messages`, { agent_id: d, text: "late" }); expect(again.status).toBe(401) }
  }
  expect(states[0]).toMatch(/^1:(will_wake|held|delivered)/)
  expect(await pollJobs(base, P)).toEqual([])

  // No Agent was made for any Port session, and none is listed.
  expect((await agents()).length).toBe(before)
  expect((await agents()).every((x) => x.kind === "thread")).toBe(true)

  // Port to Port, bounded: a room where a Port speaks first to a side that did not ask.
  const e = await registerAgent(base, P, "i85-e", "C:/src/i85"), f = await registerAgent(base, P, "i85-f", "C:/src/i85"), g = await registerAgent(base, P, "i85-g", "C:/src/i85")
  const trio = await fetch(base + "/v1/subspaces", { method: "POST", headers: authHeaders(base, e, P), body: JSON.stringify({ agent_id: e, purpose: "I85 trio", members: [f, g] }) })
  const room3 = ((await trio.json()) as { subspace_id: string }).subspace_id
  for (const m of [f, g]) await fetch(`${base}/v1/subspaces/${room3}/invitations/answer`, { method: "POST", headers: authHeaders(base, m, P), body: JSON.stringify({ agent_id: m, answer: "accept" }) })
  // E's thread asks F by handle; F's Port then addresses G (who asked nothing), G's Port addresses F, and so on.
  expect(delivery((await sayAs(base, e, P, room3, "f, please check with g", [f])).body).state).toBe("to_port")
  const run: string[] = []
  let from = f, to = g
  for (let n = 1; n <= 7; n++) {
    const [job] = await pollJobs(base, P)
    if (!job) break
    expect(job.agent_id).toBe(from)
    const said = await asPort(base, job.port_key, `/v1/subspaces/${room3}/messages`, { agent_id: from, text: `port to port ${n}`, to: [to] })
    await finishJob(base, P, job.job_id, { outcome: "answer", text: "", digest: `port to port ${n}` })
    const d1 = delivery(said.body)
    run.push(`${n}:${d1.state}${d1.reason ? "/" + d1.reason : ""}`)
    ;[from, to] = [to, from]
  }
  expect(run).toEqual(["1:to_port", "2:to_port", "3:to_port", "4:to_port", "5:held/sweep"])
  expect(await pollJobs(base, P)).toEqual([])

  // Sessions at once: with MASP_PORT_CONCURRENCY=2, three threads asked at the same moment get two Ports now, the third after.
  const asker = await registerAgent(base, P, "i85-asker", "C:/src/i85")
  const targets = [await registerAgent(base, P, "i85-t1", "C:/src/i85"), await registerAgent(base, P, "i85-t2", "C:/src/i85"), await registerAgent(base, P, "i85-t3", "C:/src/i85")]
  for (const [i, t] of targets.entries()) { const r = await open(base, asker, t, `I85 many ${i}`); expect(delivery((await sayAs(base, asker, P, r, `question ${i}`)).body).state).toBe("to_port") }
  const now = await pollJobs(base, P)
  expect(now).toHaveLength(2)
  expect(await pollJobs(base, P)).toEqual([])
  await finishJob(base, P, now[0]!.job_id, { outcome: "note", text: "", digest: "" })
  const later = await pollJobs(base, P)
  expect(later).toHaveLength(1)
  for (const j of [now[1]!, later[0]!]) await finishJob(base, P, j.job_id, { outcome: "note", text: "", digest: "" }, { input_tokens: 2000, output_tokens: 100 })

  // A Port's tokens are counted apart from any thread's, under their own condition.
  const overview = (await asOwner(base, "/v1/port/overview")).body as { jobs: { input_tokens: number; output_tokens: number }[]; share: { port_tokens: number } }
  expect(overview.share.port_tokens).toBe(overview.jobs.reduce((n, j) => n + j.input_tokens + j.output_tokens, 0))
  expect(overview.share.port_tokens).toBeGreaterThan(4000)
  const conditions = (await asOwner(base, "/v1/usage/conditions?period=24h&group=condition")).body as { rows: { condition: string; tokens: number }[] }
  expect(conditions.rows.find((r) => r.condition === "port")!.tokens).toBe(overview.share.port_tokens)
}, 120_000)

it("I85: with MASP_PORTS=off there is no Port: no worker routes, and a message follows the rules it always did", async () => {
  const off = await startServer({ env: { MASP_PORTS: "off" } })
  try {
    const base = off.baseUrl
    const a = await registerAgent(base, P, "i85-off-a", "C:/src/i85"), b = await registerAgent(base, P, "i85-off-b", "C:/src/i85")
    const room = await open(base, a, b, "I85 off")
    expect((await fetch(`${base}/v1/port/jobs?platform=${P}`, { headers: authHeaders(base, "x", P) })).status).toBeGreaterThanOrEqual(400)
    expect(["will_wake", "held", "delivered"]).toContain(delivery((await sayAs(base, a, P, room, "hello")).body).state)
  } finally { await off.stop() }
}, 60_000)
