import { expect, it } from "vitest"
import { harnesses } from "../harness/index.js"
import { waitFor } from "../helpers/server.js"
import { asOwner } from "../helpers/connectors.js"
import { openCase } from "../helpers/port-rig.js"

// LLD 16 §7.2, §7.4, §19 (owner 2026-12-18, I108 approved), on every host. A Port job is first given to a session that has
// no tool: the brief in, one object out. The worker carries out what the object names under the Port's own key, so a reply
// is in the room as the thread's, marked via port. What cannot be carried out as it stands goes to the session with the
// Port's tools. What the model in a Port session answers is written by the test (fake-host-port.mjs).
type Message = { from: string; text: string; via?: string; to?: string[] }
type Overview = { jobs: { agent: string; state: string }[]; items: { agent: string; kind: string; state: string }[] }

for (const h of harnesses) it.skipIf(!h.available())(`I108 [${h.platform}]: a Port answers in one step with no tool, and the worker posts what it names`, async () => {
  const c = await openCase(h, ["I108 asker", "I108 thread", "I108 second thread"])
  try {
    const A = c.agents[0]!, B = c.agents[1]!
    const room = await c.room(0, 1, "I108 review"), other = await c.room(0, 1, "I108 other work")
    // A second thread for the last case: one Agent gets at most six Port jobs in ten minutes (§7.12).
    const C = c.agents[2]!, second = await c.room(0, 2, "I108 second")
    const messages = async (id: string) => (await c.rig.callTool(c.sessions[0]!, "masp_subspace_read", { subspace_id: id, since_seq: 0 })).messages as Message[]
    const overview = async () => (await asOwner(c.base, "/v1/port/overview")).body as Overview
    const jobs = async () => (await overview()).jobs.filter((j) => j.agent === B.handle && j.state !== "expired")
    const runs = () => c.rig.portRuns().filter((r) => r.kind === "port")
    const before = runs().length

    // An answer: one session with no tool, and the reply is the thread's in the room it was asked in, addressed to the asker.
    const asked = await c.say(0, room, "Which branch has the callback fix? [[port:reply I108: it is on fix/cb.]] [[port:digest told the asker the branch]]")
    expect(asked[0]).toMatchObject({ to: B.handle, state: "to_port" })
    await c.round()
    await waitFor(async () => (await messages(room)).some((m) => m.from === B.handle && m.via === "port" && m.text === "I108: it is on fix/cb."), 30_000, "the one-step reply in the room, marked via port")
    expect(runs().slice(before)).toMatchObject([{ one_step: true, calls: [] }])
    expect(runs().at(-1)!.prompt).toContain("Which branch has the callback fix?")
    expect((await jobs()).at(0)).toMatchObject({ state: "answered" })
    expect((await messages(other)).some((m) => m.text.includes("I108:"))).toBe(false)

    // A defer: the item is left for the thread, and the asker is told it is with the thread. Still one session.
    await c.say(0, room, "Please run the release checks. [[port:item do|run the release checks]] [[port:reply I108: that is with the thread.]]")
    await c.round()
    await waitFor(async () => (await messages(room)).some((m) => m.from === B.handle && m.via === "port" && m.text === "I108: that is with the thread."), 30_000, "the reply that it is with the thread")
    expect((await overview()).items.filter((i) => i.agent === B.handle && i.kind === "do")).toHaveLength(1)
    expect(runs().slice(before).filter((r) => r.one_step)).toHaveLength(2)
    expect(runs().slice(before).filter((r) => !r.one_step)).toHaveLength(0)

    // An answer that names a room the job did not ask about is not carried out: the session with tools takes the job.
    const wrong = `[[port:answer {"outcome":"answer","replies":[{"subspace_id":"${other}","text":"I108: wrong room"}],"digest":"answered"}]]`
    await c.say(0, room, `Thanks. One more thing for the record. ${wrong}`)
    await c.round()
    await waitFor(async () => runs().slice(before).filter((r) => !r.one_step).length === 1, 30_000, "the session with tools after an answer that could not be carried out")
    expect((await messages(other)).some((m) => m.text === "I108: wrong room")).toBe(false)
    expect((await messages(room)).some((m) => m.text === "I108: wrong room")).toBe(false)

    // A look: the brief is not enough, so the session with tools answers, as before.
    await c.say(0, room, `And where are the logs? [[port:call masp_subspace_say {"subspace_id":"$room","text":"I108: under logs/."}]]`)
    await c.round()
    await waitFor(async () => (await messages(room)).some((m) => m.from === B.handle && m.via === "port" && m.text === "I108: under logs/."), 30_000, "the answer from the session with tools")
    expect(runs().at(-1)).toMatchObject({ calls: [{ tool: "masp_subspace_say" }] })
    expect(runs().at(-1)!.one_step).toBeFalsy()

    // MASP_PORT_ONE_STEP=off: no session without tools is started; the job goes to the session with tools.
    const oneStep = runs().slice(before).filter((r) => r.one_step).length
    await c.say(0, second, "Is the deploy done? [[port:reply I108: never posted.]]")
    const off = await c.rig.portRound(c.base, { MASP_PORT_ONE_STEP: "off" })
    expect(off.code, off.out).toBe(0)
    await waitFor(async () => (await overview()).jobs.some((j) => j.agent === C.handle && j.state === "noted"), 30_000, "the job with the one step off")
    expect(runs().slice(before).filter((r) => r.one_step)).toHaveLength(oneStep)
    expect((await messages(second)).some((m) => m.text === "I108: never posted.")).toBe(false)
    expect(A.handle).not.toBe(B.handle)
  } finally { await c.close() }
}, 300_000)
