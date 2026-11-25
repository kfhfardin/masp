import { expect, it } from "vitest"
import { join } from "node:path"
import type { Dispatch, SubspaceSummary } from "@masp/shared"
import { harnesses } from "../harness/index.js"
import { startServer, waitFor } from "../helpers/server.js"
import { ok, request } from "../helpers/subspaces.js"

for (const h of harnesses) it.skipIf(!h.available())(`I35 [${h.platform}]: uncollected approval outcomes notify only their thread, once and without secret values`, async () => {
  const rig = await h.open()
  const server = await startServer({ dataDir: join(rig.home, ".masp") }), base = server.baseUrl
  try {
    await rig.install(base)
    const a = await rig.openSession("Waiting for approval"), b = await rig.openSession("Secret recipient")
    const rows = async () => (await ok<{ agents: { agent_id: string; host_session_id: string }[] }>(base, "/v1/agents?limit=100")).agents
    await waitFor(async () => (await rows()).length >= 2, 15000, "notification test threads")
    const registered = await rows(), aID = registered.find(r => r.host_session_id === a.id)!.agent_id, bID = registered.find(r => r.host_session_id === b.id)!.agent_id
    await rig.pauseDelivery()
    const prepare = async (actor: string, path: string, args: Record<string, unknown>) => {
      const response = await request(base, path, { ...args, agent_id: actor })
      expect(response.status).toBe(202)
      expect(response.body.status).toBe("approval_required")
      return String(response.body.approval_id)
    }
    const notices = async (actor: string) => (await ok<{ dispatches: Dispatch[] }>(base, "/v1/dispatches?agent_id=" + actor + "&limit=100")).dispatches.filter(d => d.ref?.startsWith("apr_"))
    // LLD 14 §3: opening runs at once; the owner's first form-backed action is a secret.
    expect((await request(base, "/v1/subspaces", { agent_id: aID, purpose: "Notification fixture", members: [bID] })).status).toBe(200)
    const room = (await ok<{ subspaces: SubspaceSummary[] }>(base, "/v1/subspaces?scope=mine&agent_id=" + aID)).subspaces[0]!.subspace_id
    const root = "/v1/subspaces/" + room
    const open = await prepare(aID, root + "/secrets", { name: "first", for: "*", value: "I35-synthetic-private-value" })
    rig.recordOutcome(base, aID, open, "approve_once")
    rig.recordOutcome(base, aID, open, "approve_once")
    expect((await notices(aID)).filter(d => d.ref === open)).toHaveLength(1)
    expect(await notices(bID)).toEqual([])
    // LLD 14 §4.8: joining runs at once, so it has no approval and no outcome notice.
    const accept = await request(base, root + "/invitations/answer", { agent_id: bID, answer: "accept" })
    expect(accept.status).toBe(200)
    expect(accept.body).toMatchObject({ relation: "member" })
    expect(accept.body).not.toHaveProperty("approval_id")
    expect(await notices(bID)).toEqual([])
    // An outcome the calling tool collected is delivered by that tool and is never raised again.
    const put = await prepare(aID, root + "/secrets", { name: "token", for: bID, value: "I35-synthetic-private-value" })
    rig.recordOutcome(base, aID, put, "approve_once", true)
    expect((await notices(aID)).find(d => d.ref === put)).toMatchObject({ state: "delivered", delivered_via: "tool.approval" })
    const take = await prepare(bID, root + "/secrets/token/take", {})
    rig.recordOutcome(base, bID, take, "approve_once")
    const denied = await prepare(aID, root + "/secrets", { name: "declined", for: "*", value: "I35-synthetic-private-value" })
    rig.recordOutcome(base, aID, denied, "deny")
    expect(JSON.stringify([...await notices(aID), ...await notices(bID)])).not.toContain("I35-synthetic-private-value")

    // Reconnect the host after the committed decision; no user prompt or manual relay starts delivery.
    await rig.install(base)
    await rig.finishTurn(a)
    await rig.finishTurn(b)
    await waitFor(async () => (await rig.modelInputs(a)).some(t => t.includes("permission result " + open)), 15000, "approval outcome in A's native context")
    await waitFor(async () => (await rig.modelInputs(b)).some(t => t.includes("permission result " + take)), 15000, "secret outcome in B's native context")
    await waitFor(async () => (await rig.modelInputs(a)).some(t => t.includes("permission result " + denied)), 15000, "denial outcome in A's native context")
    const aContext = (await rig.modelInputs(a)).join("\n"), bContext = (await rig.modelInputs(b)).join("\n")
    expect(aContext).toContain("Do not ask your user to relay this answer")
    expect(aContext).toContain("Your user declined it")
    expect(aContext).not.toContain("permission result " + take)
    expect(bContext).not.toContain("permission result " + open)
    expect(aContext).not.toContain("permission result " + put)
    expect(bContext).not.toContain("I35-synthetic-private-value")
    expect((await notices(aID)).filter(d => d.ref === open)).toHaveLength(1)
    expect((await notices(bID)).find(d => d.ref === take)?.state).toBe("delivered")
    const result = await rig.callTool(b, "masp_approval_status", { approval_id: take })
    expect(result.result).toMatchObject({ value: "I35-synthetic-private-value" })
    expect(await rig.callTool(b, "masp_approval_status", { approval_id: take })).toMatchObject({ error: "TAKEN" })
    rig.recordOutcome(base, aID, open, "approve_once")
    expect((await notices(aID)).filter(d => d.ref === open)).toHaveLength(1)
  } finally { await server.stop(); await rig.close() }
}, 120000)
