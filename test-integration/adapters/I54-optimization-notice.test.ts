import { createHash } from "node:crypto"
import { expect, it } from "vitest"
import type { Dispatch } from "@masp/shared"
import { harnesses, type HostSession } from "../harness/index.js"
import { startServer, waitFor } from "../helpers/server.js"
import { ok } from "../helpers/subspaces.js"
import { reportUsage, usageSample } from "../helpers/usage.js"

// LLD 12 §7.2: when a rule fires for a thread, MainSpace sends that thread one `system` dispatch with `wake: false`. It reaches
// the model at the host's next hook and not before; a second trip in the same context sends nothing; after a reported
// compaction it may send again; a subagent and a thread in group 0 of the rollout get none. OpenCode keeps each model request a
// prefix of the next.
const NOTICE = "[MASP optimization notice"
const group = (agentID: string) => createHash("sha256").update(agentID).digest()[0]! & 1

for (const h of harnesses) it.skipIf(!h.available())(`I54 [${h.platform}]: an optimization notice reaches only its thread, once per context, at the next hook`, async () => {
  const server = await startServer({ env: { MASP_OPT_ROLLOUT: "half", MASP_OPT_REPEAT_S: "1" } })
  const rig = await h.open()
  try {
    await rig.install(server.baseUrl)
    const rows = async () => (await ok<{ agents: { agent_id: string; host_session_id: string }[] }>(server.baseUrl, "/v1/agents?limit=200")).agents
    const idOf = async (s: HostSession) => { await waitFor(async () => (await rows()).some(r => r.host_session_id === s.id), 20000, "registered"); return (await rows()).find(r => r.host_session_id === s.id)!.agent_id }
    // One thread in each half of the rollout.
    const byGroup = new Map<number, { s: HostSession; id: string }>()
    for (let i = 0; i < 12 && byGroup.size < 2; i++) {
      const s = await rig.openSession(`Notice thread ${i}`), id = await idOf(s)
      if (!byGroup.has(group(id))) byGroup.set(group(id), { s, id })
    }
    expect(byGroup.size).toBe(2)
    const t1 = byGroup.get(1)!, t0 = byGroup.get(0)!
    const child = await rig.spawnSubagent(t1.s, "Notice child"), childID = await idOf(child)
    for (const t of [t1, t0]) await rig.prompt(t.s, "start")
    if (h.activeHookDelivery) for (const t of [t1, t0]) await rig.finishTurn(t.s)

    const notices = async (id: string) => (await ok<{ dispatches: Dispatch[] }>(server.baseUrl, `/v1/agents/${id}/dispatches?limit=50`)).dispatches.filter(d => d.kind === "system" && d.ref?.startsWith("opt_"))
    // Twenty quick steps, each re-reading a 150k-token conversation to add little: small_steps.
    const trip = async (id: string) => { const start = Date.now(); await reportUsage(server.baseUrl, id, h.platform, Array.from({ length: 20 }, (_, i) => usageSample(start + i * 50, { cache_read: 150_000 }))) }
    const before = h.platform === "opencode" ? await rig.modelContext(t1.s, t1.id) : undefined

    await trip(t1.id); await trip(t0.id); await trip(childID)
    const sent = await notices(t1.id)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ wake: false, ref: "opt_small_steps", state: "pending" })
    expect(await notices(t0.id)).toEqual([])                                     // group 0: unchanged
    expect(await notices(childID)).toEqual([])                                   // a subagent's context is discarded

    // Not before the host's next hook: the end of a turn does not continue for it, and nothing is put in front of the model.
    if (h.activeHookDelivery) expect((await rig.finishTurn(t1.s))?.blocked ?? false).toBe(false)
    await new Promise(r => setTimeout(r, 3000))
    expect(JSON.stringify(await rig.modelInputs(t1.s))).not.toContain(NOTICE)
    expect((await notices(t1.id))[0]!.state).toBe("pending")
    // The next prompt carries it. OpenCode steers it into the running turn, so that turn is held open until it is there.
    const hold = (rig as unknown as { holdTurn?: (s: HostSession) => Promise<() => void> }).holdTurn
    const release = hold ? await hold.call(rig, t1.s) : undefined
    const printed = release ? undefined : await rig.prompt(t1.s, "next step")
    try {
      // OpenCode: claimed into the held turn; the steered input is listed once that turn has finished.
      if (release) await waitFor(async () => (await notices(t1.id))[0]!.state !== "pending", 30000, "the notice claimed into the running turn")
    } finally { release?.() }
    await waitFor(async () => (printed ?? "").includes(NOTICE) || (await rig.modelInputs(t1.s)).some(t => t.includes(NOTICE)), 30000, "the notice at the next hook")
    const text = printed?.includes(NOTICE) ? printed : (await rig.modelInputs(t1.s)).find(t => t.includes(NOTICE))!
    expect(text).toContain("does not limit your reasoning")
    expect(text).not.toMatch(/@\w+-[0-9a-f]{4}/)                                 // no other Agent's handle
    expect((await notices(t1.id))[0]!.state).not.toBe("pending")
    if (before !== undefined) {
      const after = await rig.modelContext(t1.s, t1.id)
      type Request = { messages: { role: string }[] }
      const a = JSON.parse(before ?? "{}") as Request, b = JSON.parse(after ?? "{}") as Request
      const tail = (r: Request) => (r.messages ?? []).filter(m => m.role !== "system")
      expect(JSON.stringify(tail(b).slice(0, tail(a).length))).toBe(JSON.stringify(tail(a)))
    }

    // The same rule in the same context sends nothing more.
    await new Promise(r => setTimeout(r, 1500))
    await trip(t1.id)
    expect(await notices(t1.id)).toHaveLength(1)
    // After a compaction the Agent is in a new context, and the rule may send its notice again.
    await rig.compact(t1.s)
    await waitFor(async () => { await trip(t1.id); return (await notices(t1.id)).length === 2 }, 20000, "a notice in the new context")
  } finally { await rig.close(); await server.stop() }
}, 300000)
