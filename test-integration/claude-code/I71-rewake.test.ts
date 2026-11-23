import { expect, it } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { parse } from "jsonc-parser"
import type { Dispatch } from "@masp/shared"
import { ROOM_MARK } from "@masp/adapter-core"
import { claudeCode } from "../harness/claude-code.js"
import { startServer, waitFor } from "../helpers/server.js"
import { ok } from "../helpers/subspaces.js"

// LLD 14 §13.3 (spike S5): Claude Code's background Stop hook (`hook --rewake`, async + asyncRewake), installed by the real
// setup under standing permission only. Armed as a turn ends, it waits on MainSpace and exits 2 with the framed message (which
// wakes the idle session with it) when a continuous room's message for its session may wake. Outside continuous rooms and
// under `permissions: ask` it exits 0 at once; a newer Stop takes over from an older waiter, which ends without claiming.
type Handler = { command?: string; args?: string[]; timeout?: number; async?: boolean; asyncRewake?: boolean }
it.skipIf(!claudeCode.available())("I71: the installed rewake hook wakes an idle session only for a continuous room's message, under standing permission", async () => {
  const server = await startServer(), base = server.baseUrl, port = new URL(base).port
  const rig = await claudeCode.open()
  try {
    await rig.install(base)
    const settings = () => parse(rig.configText()) as { hooks: Record<string, { hooks: Handler[] }[]> }
    const rewakeHandlers = () => Object.entries(settings().hooks).flatMap(([event, groups]) => groups.flatMap(g => g.hooks).filter(h => h.args?.includes("--rewake")).map(h => ({ event, ...h })))
    const metaPermissions = () => (JSON.parse(readFileSync(join(rig.home, ".masp", "claude-code", "meta.json"), "utf8")) as { permissions?: string }).permissions

    // Standing permission: one rewake handler, on Stop, in the background with the host's rewake and a 600 s timeout.
    const standing = rig.masp("setup", "--platform", "claude-code", "--port", port, "--no-service", "--no-restart", "--no-open", "--permissions", "standing")
    expect(standing.code, standing.out).toBe(0)
    expect(metaPermissions()).toBe("standing")
    const [handler, ...others] = rewakeHandlers()
    expect(others).toEqual([])
    expect(handler).toMatchObject({ event: "Stop", command: expect.any(String), args: [expect.stringMatching(/adapter-launcher\.cjs$/), "hook", "--rewake"], timeout: 600, async: true, asyncRewake: true })

    const a = await rig.openSession("I71 owner"), b = await rig.openSession("I71 idle member"), c = await rig.openSession("I71 attended only")
    const rows = async () => (await ok<{ agents: { agent_id: string; host_session_id: string; handle: string }[] }>(base, "/v1/agents?limit=100")).agents
    await waitFor(async () => (await rows()).length >= 3, 20000, "three sessions registered")
    const row = async (s: { id: string }) => (await rows()).find(r => r.host_session_id === s.id)!
    const [bID, cID] = [(await row(b)).agent_id, (await row(c)).agent_id]
    const continuous = String((await rig.callTool(a, "masp_subspace_open", { purpose: "I71 continuous", members: [bID] })).subspace_id)
    expect(await rig.callTool(b, "masp_subspace_accept", { subspace_id: continuous })).toMatchObject({ relation: "member" })
    await rig.callTool(a, "masp_field_set", { subspace_id: continuous, name: "mode", type: "text", value: "continuous" })
    const attended = String((await rig.callTool(a, "masp_subspace_open", { purpose: "I71 attended", members: [cID] })).subspace_id)
    expect(await rig.callTool(c, "masp_subspace_accept", { subspace_id: attended })).toMatchObject({ relation: "member" })
    const said = async (s: typeof a, room: string, text: string, to: string) => { await rig.callTool(s, "masp_subspace_say", { subspace_id: room, text, to: [to] }) }
    const dispatchOf = async (agent: string, text: string) => (await ok<{ dispatches: Dispatch[] }>(base, `/v1/dispatches?agent_id=${agent}&limit=100`)).dispatches.find(d => d.kind === "message" && d.text === text)
    const quick = async (s: typeof a) => { const t0 = Date.now(), out = await rig.armRewake!(s).done; return { ...out, ms: Date.now() - t0 } }

    // An idle member of a continuous room: the message wakes it, framed, and is claimed by the rewake hook.
    const waiter = rig.armRewake!(b)
    await new Promise(r => setTimeout(r, 2000))
    expect(waiter.running()).toBe(true)                                   // waiting costs nothing: no output, no exit
    await said(a, continuous, "I71-wake-one", bID)
    const woke = await waiter.done
    expect(woke.code).toBe(2)
    expect(woke.stderr).toContain("I71-wake-one")
    expect(woke.stderr).toContain(ROOM_MARK)
    expect((await dispatchOf(bID, "I71-wake-one"))?.delivered_via).toBe("claude-code.rewake")

    // A newer Stop takes over: the older waiter ends without claiming, the newer one wakes the session.
    const older = rig.armRewake!(b)
    await new Promise(r => setTimeout(r, 1500))
    const newer = rig.armRewake!(b)
    await new Promise(r => setTimeout(r, 1500))
    await said(a, continuous, "I71-wake-two", bID)
    const [first, second] = await Promise.all([older.done, newer.done])
    expect(first).toEqual({ code: 0, stderr: "" })
    expect(second.code).toBe(2)
    expect(second.stderr).toContain("I71-wake-two")
    expect((await dispatchOf(bID, "I71-wake-two"))?.delivered_via).toBe("claude-code.rewake")

    // A session in no continuous room: it exits 0 at once, and an attended room's message stays for its next turn.
    await said(a, attended, "I71-attended", cID)
    const outside = await quick(c)
    expect(outside).toMatchObject({ code: 0, stderr: "" })
    expect(outside.ms).toBeLessThan(10_000)
    expect((await dispatchOf(cID, "I71-attended"))?.state).toBe("pending")

    // `permissions: ask`: setup installs no rewake handler, and the hook exits 0 at once even with a wakeable message pending.
    const ask = rig.masp("setup", "--platform", "claude-code", "--port", port, "--no-service", "--no-restart", "--no-open", "--permissions", "ask")
    expect(ask.code, ask.out).toBe(0)
    expect(metaPermissions()).toBe("ask")
    expect(rewakeHandlers()).toEqual([])
    await said(a, continuous, "I71-under-ask", bID)
    const asked = await quick(b)
    expect(asked).toMatchObject({ code: 0, stderr: "" })
    expect(asked.ms).toBeLessThan(10_000)
    const left = await dispatchOf(bID, "I71-under-ask")
    expect(left).toMatchObject({ state: "pending", continuous: true })
    expect(left!.wake).toBeUndefined()
  } finally { await rig.close(); await server.stop() }
}, 180000)
