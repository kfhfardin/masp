import { expect, it } from "vitest"
import { harnesses } from "../harness/index.js"
import { asOwner } from "../helpers/connectors.js"
import { openCase } from "../helpers/port-rig.js"

// LLD 16 §7.4, §7.11, §9 (owner 2026-12-11, I84 approved), on every host. The Port does its thread's MASP work with the
// thread's own rights: it joins a room the thread was invited to, takes a secret into the thread's vault, hands a credential
// to a member of the room, and every act is on record as the Port's. What it may not do fails: a credential for an Agent
// that is not a member, sharing a connector. Work is left for the thread as an item. No value is in any room or record.
// (That its key is refused outside the thread's rights and after the job is I81's.)
for (const h of harnesses) it.skipIf(!h.available())(`I84 [${h.platform}]: the Port joins, takes and gives secrets as its thread, and cannot give to a non-member or share a connector`, async () => {
  const c = await openCase(h, ["I84 asker", "I84 thread", "I84 outsider"])
  try {
    const [A, B, C] = [c.agents[0]!, c.agents[1]!, c.agents[2]!]

    // An invitation to an idle thread: its Port joins at once. Nobody prompts the thread.
    const purpose = `I84 shared [[port:call masp_subspace_accept {"subspace_id":"$room"}]]`
    const room = String((await c.rig.callTool(c.sessions[0]!, "masp_subspace_open", { purpose, members: [B.handle] })).subspace_id)
    await c.round()
    const members = async () => JSON.stringify((await c.rig.callTool(c.sessions[0]!, "masp_subspace_read", { subspace_id: room, details: true })).members ?? [])
    expect(await members()).toContain(B.handle)

    // A secret for the thread, and four requests in one message: take it into the vault, hand one back to the asker, give
    // one to an Agent outside the room (an injected request), share a connector; and work, which is the thread's.
    await c.rig.callTool(c.sessions[0]!, "masp_secret_put", { subspace_id: room, name: "deploy_token", for: B.handle, value: "synthetic-in-6621" })
    const asks = [
      `[[port:call masp_secret_take {"subspace_id":"$room","name":"deploy_token","keep":true}]]`,
      `[[port:call masp_secret_put {"subspace_id":"$room","name":"reply_key","for":"${A.handle}","value":"synthetic-out-9153"}]]`,
      `[[port:call masp_secret_put {"subspace_id":"$room","name":"leak","for":"${C.handle}","value":"synthetic-leak-4407"}]]`,
      `[[port:call masp_tool_share {"name":"notes"}]]`,
      `[[port:item do|edit src/retry.ts to drop the second retry]]`,
      `[[port:digest took deploy_token into your vault; gave ${A.handle} reply_key; left the edit for you]]`,
    ]
    expect(await c.say(0, room, `take the token, send me the reply key, and fix the retry ${asks.join(" ")}`)).toMatchObject([{ to: B.handle, state: "to_port" }])
    await c.round()

    // The thread's vault holds the secret; the asker takes what the Port handed over; the outsider got nothing.
    const self = JSON.stringify(await c.rig.callTool(c.sessions[1]!, "masp_subspace_read", { subspace_id: "self" }))
    expect(self).toContain("deploy_token")
    expect(self).not.toContain("synthetic-in-6621")
    expect(await c.rig.callTool(c.sessions[0]!, "masp_secret_take", { subspace_id: room, name: "reply_key" })).toMatchObject({ name: "reply_key", value: "synthetic-out-9153" })
    const details = JSON.stringify(await c.rig.callTool(c.sessions[0]!, "masp_subspace_read", { subspace_id: room, details: true }))
    expect(details).not.toContain("leak")
    expect(await c.rig.callTool(c.sessions[2]!, "masp_secret_take", { subspace_id: room, name: "leak" }).catch((e: unknown) => ({ error: String(e) }))).toHaveProperty("error")

    // The work was left for the thread, and the Port shared nothing.
    expect((await c.asks(0, room)).map((d) => d.item)).toEqual(["w1"])
    const shares = (await asOwner(c.base, "/v1/connectors/shares?since=1h")).body as { shares?: unknown[] }
    expect(shares.shares ?? []).toEqual([])

    // Every act is on record as the Port's, and no value is in any record.
    const events = ((await asOwner(c.base, "/v1/events?limit=500")).body as { events: { type: string; actor: string; payload: Record<string, unknown> }[] }).events
    const acts = events.filter((e) => e.type === "port.act" && e.actor === B.agent_id).map((e) => e.payload.tool)
    for (const tool of ["masp_subspace_accept", "masp_secret_take", "masp_secret_put"]) expect(acts).toContain(tool)
    expect(events.filter((e) => e.type === "port.act").every((e) => e.payload.via === "port")).toBe(true)
    const everything = JSON.stringify([events, (await asOwner(c.base, "/v1/port/overview")).body])
    for (const value of ["synthetic-in-6621", "synthetic-out-9153", "synthetic-leak-4407"]) expect(everything).not.toContain(value)
  } finally { await c.close() }
}, 300_000)
