import { expect, it } from "vitest"
import { PORT_DIGEST_MARK, type Delivery } from "@masp/shared"
import { harnesses, type HostSession, type Rig } from "../harness/index.js"
import { get, startServer, waitFor } from "../helpers/server.js"
import { PORT_ENV } from "../helpers/port.js"

// LLD 16 §7.2, §7.3, §7.4 (owner 2026-12-11, I82 approved), on every host. A question to an idle thread: the adapter worker
// starts a Port session through the host's own command line; the session is given the fixed instructions and the brief; it
// answers in the room as the thread, marked via port; the thread takes no turn and is told one line at its next prompt; the
// Port session is not a new Agent. What the model in the Port session does is written by the test (fake-host-port.mjs):
// a real model's answer from a real repository is spike S1's evidence, not this test's.
type Agent = { agent_id: string; handle: string; host_session_id: string }
const agentOf = async (base: string, s: HostSession) => ((await get(base, "/v1/agents?limit=200")).json.agents as Agent[]).find((a) => a.host_session_id === s.id)

for (const h of harnesses) it.skipIf(!h.available())(`I82 [${h.platform}]: a question to an idle thread is answered by its Port, which the worker starts on that host`, async () => {
  const server = await startServer({ env: PORT_ENV })
  let rig: Rig | undefined
  try {
    rig = await h.open()
    await rig.install(server.baseUrl)
    const a = await rig.openSession("I82 asker"), b = await rig.openSession("I82 thread")
    await waitFor(async () => Boolean(await agentOf(server.baseUrl, a)) && Boolean(await agentOf(server.baseUrl, b)), 20_000, "both registered")
    const A = (await agentOf(server.baseUrl, a))!, B = (await agentOf(server.baseUrl, b))!
    const room = String((await rig.callTool(a, "masp_subspace_open", { purpose: "I82 review", members: [B.handle] })).subspace_id)
    await rig.callTool(b, "masp_subspace_accept", { subspace_id: room })
    await rig.prompt(b, "read the room notice")
    if (h.activeHookDelivery) await rig.finishTurn(b)
    await rig.callTool(b, "masp_subspace_read", { subspace_id: room })
    const agentsBefore = ((await get(server.baseUrl, "/v1/agents?limit=200")).json.agents as Agent[]).length

    // The worker's first round finds nothing; from then MainSpace knows a Port can be started on this host.
    expect(await rig.portRound(server.baseUrl)).toMatchObject({ code: 0 })
    const say = `[[port:call masp_subspace_say {"subspace_id":"$room","text":"I82: the fix is on fix/cb."}]] [[port:digest told ${A.handle} the fix is on fix/cb]]`
    const receipt = await rig.callTool(a, "masp_subspace_say", { subspace_id: room, text: `Which branch has the callback fix? ${say}` })
    expect((receipt.delivery as Delivery[])[0]).toMatchObject({ to: B.handle, state: "to_port" })

    // One round: the Port session runs on this host and answers as the thread.
    const round = await rig.portRound(server.baseUrl)
    expect(round.code, round.out).toBe(0)
    await waitFor(async () => {
      const read = await rig!.callTool(a, "masp_subspace_read", { subspace_id: room, since_seq: 0 })
      return (read.messages as { from: string; text: string; via?: string }[]).some((m) => m.from === B.handle && m.via === "port" && m.text === "I82: the fix is on fix/cb.")
    }, 30_000, "the Port's answer in the room, marked via port")

    // What the Port session was given: the fixed instructions' brief, with the question as data.
    const runs = rig.portRuns().filter((r) => r.kind === "port")
    expect(runs).toHaveLength(1)
    expect(runs[0]!.prompt).toContain(`You are the port of ${B.handle}.`)
    expect(runs[0]!.prompt).toContain("Which branch has the callback fix?")
    expect(runs[0]!.prompt).toContain(`${A.handle} asks in room ${room}`)
    expect(runs[0]!.calls.map((c) => c.tool)).toEqual(["masp_subspace_say"])

    // The Port session is not a thread: no Agent was registered for it.
    expect(((await get(server.baseUrl, "/v1/agents?limit=200")).json.agents as Agent[]).length).toBe(agentsBefore)

    // The thread took no turn for it. It is told once, at its own next prompt, with nothing of the exchange itself.
    const block = await rig.prompt(b, "what happened while I was away?")
    await waitFor(async () => ((block ?? "") + (await rig!.modelInputs(b)).join(" ") + ((await rig!.modelContext(b, B.agent_id)) ?? "")).includes(PORT_DIGEST_MARK), 30_000, "the digest at the thread's next prompt")
    const given = (block ?? "") + (await rig.modelInputs(b)).join(" ") + ((await rig.modelContext(b, B.agent_id)) ?? "")
    expect(given).toContain(`told ${A.handle} the fix is on fix/cb`)
    expect(given).not.toContain("Which branch has the callback fix?")
  } finally { await rig?.close(); await server.stop() }
}, 240_000)
