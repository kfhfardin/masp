import { expect, it } from "vitest"
import { join } from "node:path"
import type { Dispatch, SubspaceSummary } from "@masp/shared"
import { harnesses } from "../harness/index.js"
import { startServer, waitFor } from "../helpers/server.js"
import { ok, request } from "../helpers/subspaces.js"
import { prepareLegacy } from "../helpers/approval-outcome.js"

for (const h of harnesses) it.skipIf(!h.available())(`I35 [${h.platform}]: a secret runs at once with no approval or notice; outcomes of approvals created before the upgrade notify only their thread, once and without secret values`, async () => {
  const rig = await h.open()
  const server = await startServer({ dataDir: join(rig.home, ".masp") }), base = server.baseUrl
  try {
    await rig.install(base)
    const a = await rig.openSession("Waiting for approval"), b = await rig.openSession("Secret recipient")
    const rows = async () => (await ok<{ agents: { agent_id: string; host_session_id: string }[] }>(base, "/v1/agents?limit=100")).agents
    await waitFor(async () => (await rows()).length >= 2, 15000, "notification test threads")
    const registered = await rows(), aID = registered.find(r => r.host_session_id === a.id)!.agent_id, bID = registered.find(r => r.host_session_id === b.id)!.agent_id
    await rig.pauseDelivery()
    // LLD 14 §4.9: no tool creates an approval any more; these are the pending secret approvals an older MainSpace left behind.
    const prepare = (actor: string, action: "masp_secret_put" | "masp_secret_take", args: Record<string, unknown>) => prepareLegacy(base, actor, action, { ...args, subspace_id: room }).approval_id
    const notices = async (actor: string) => (await ok<{ dispatches: Dispatch[] }>(base, "/v1/dispatches?agent_id=" + actor + "&limit=100")).dispatches.filter(d => d.ref?.startsWith("apr_"))
    // LLD 14 §3: opening runs at once.
    expect((await request(base, "/v1/subspaces", { agent_id: aID, purpose: "Notification fixture", members: [bID] })).status).toBe(200)
    const room = (await ok<{ subspaces: SubspaceSummary[] }>(base, "/v1/subspaces?scope=mine&agent_id=" + aID)).subspaces[0]!.subspace_id
    const root = "/v1/subspaces/" + room
    // LLD 14 §4.9: a secret put today runs at once; it has no approval and no outcome notice.
    const direct = await request(base, root + "/secrets", { agent_id: aID, name: "direct", for: "*", value: "I35-synthetic-private-value" })
    expect(direct.status).toBe(200)
    expect(direct.body).toMatchObject({ name: "direct" })
    expect(direct.body).not.toHaveProperty("approval_id")
    expect(await notices(aID)).toEqual([])
    const open = prepare(aID, "masp_secret_put", { name: "first", for: "*", value: "I35-synthetic-private-value" })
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
    const put = prepare(aID, "masp_secret_put", { name: "token", for: bID, value: "I35-synthetic-private-value" })
    rig.recordOutcome(base, aID, put, "approve_once", true)
    expect((await notices(aID)).find(d => d.ref === put)).toMatchObject({ state: "delivered", delivered_via: "tool.approval" })
    const take = prepare(bID, "masp_secret_take", { name: "token" })
    rig.recordOutcome(base, bID, take, "approve_once")
    const denied = prepare(aID, "masp_secret_put", { name: "declined", for: "*", value: "I35-synthetic-private-value" })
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
