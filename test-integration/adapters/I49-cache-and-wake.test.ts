import { expect, it } from "vitest"
import type { Dispatch } from "@masp/shared"
import { harnesses, consentedTool, type Rig } from "../harness/index.js"
import { startServer, waitFor } from "../helpers/server.js"
import { consented as ok } from "../helpers/subspaces.js"

// What MASP adds to a conversation must never change bytes already in it (a provider's prompt cache is a prefix match:
// tools, system prompt, messages), and MASP must not start turns or return text the model does not need. On every host:
// the context block is given once and nothing is added when the roster or the rooms change; a room notice or a field
// change waits for the Agent's next turn; a sent message comes back as a receipt; a delivered message is not read twice.
// OpenCode, where the whole model request is observable, also proves the prefix property itself across turns, a roster
// change, a delivery and a plugin reload.
for (const h of harnesses) it.skipIf(!h.available())(`I49 [${h.platform}]: context only grows at the tail, and nothing that needs no answer starts a turn`, async () => {
  const server = await startServer()
  const rig = await h.open()
  const tool: Rig["callTool"] = (session, name, input) => consentedTool(rig, session, name, input)
  try {
    await rig.install(server.baseUrl)
    const a = await rig.openSession("Cache owner"), b = await rig.openSession("Cache member")
    const rows = async () => (await ok<{ agents: { agent_id: string; host_session_id: string }[] }>(server.baseUrl, "/v1/agents?limit=100")).agents
    await waitFor(async () => (await rows()).length >= 2, 15000, "both sessions registered")
    const find = async (id: string) => (await rows()).find(r => r.host_session_id === id)!.agent_id
    const aID = await find(a.id), bID = await find(b.id)
    const pending = async () => (await ok<{ dispatches: Dispatch[] }>(server.baseUrl, "/v1/dispatches?state=pending&agent_id=" + bID)).dispatches

    // The model request as the host sends it (OpenCode), or what the hook printed for this prompt (Claude Code, Codex).
    type Request = { messages: { role: string; content: unknown }[] }
    const j = (v: unknown) => JSON.stringify(v)
    const request = async (text: string): Promise<Request | undefined> => {
      const out = (await rig.prompt(b, text)) ?? await rig.modelContext(b, bID)
      try { const parsed = JSON.parse(out ?? "") as Request; return Array.isArray(parsed.messages) ? parsed : undefined } catch { return undefined }
    }
    const blocks = (r: Request) => (j(r.messages).match(/\[MASP\] You are/g) ?? []).length
    const system = (r: Request) => j(r.messages.filter(m => m.role === "system"))
    const tail = (r: Request) => r.messages.filter(m => m.role !== "system")
    const isPrefix = (x: Request, y: Request) => system(x) === system(y) && j(tail(y).slice(0, tail(x).length)) === j(tail(x))

    const r1 = await request("first turn")
    // The roster changes: another Agent describes itself. Nothing is added to this conversation for it.
    await rig.callTool(a, "masp_describe", { title: "Cache test", summary: "changing the roster under the other session" })
    await rig.prompt(a, "work")
    if (r1) {
      const r2 = await request("second turn")
      expect(r2).toBeDefined()
      expect(system(r1)).not.toContain("[MASP] You are")       // never the system prompt, which leads every request
      expect([blocks(r1), blocks(r2!)]).toEqual([1, 1])        // given once
      expect(isPrefix(r1, r2!)).toBe(true)                     // request N is a prefix of request N+1
    } else {
      expect(await rig.prompt(b, "second turn")).toBeUndefined()   // the hook prints no block again
    }

    // A room: its notices and a field change must not start or continue a turn; a message may.
    const room = await tool(a, "masp_subspace_open", { purpose: "Cache and wake", members: [bID] })
    const id = String(room.subspace_id)
    await tool(b, "masp_subspace_accept", { subspace_id: id })
    await rig.prompt(b, "settle")                              // anything delivered so far is in the conversation
    await tool(b, "masp_subspace_read", { subspace_id: id })   // b has read the room up to here
    await tool(a, "masp_field_set", { subspace_id: id, name: "status", type: "text", value: "draft" })
    await new Promise(r => setTimeout(r, 3000))                // long enough for an eager host to have delivered it
    const held = (await pending()).filter(d => d.subspace_id === id)
    expect(held.length).toBeGreaterThan(0)
    expect(held.every(d => d.wake === false)).toBe(true)
    if (h.activeHookDelivery) expect((await rig.finishTurn(b))?.blocked ?? false).toBe(false)   // Stop is not blocked for it

    // A sent message comes back as a receipt, not as its own text.
    const sent = await tool(a, "masp_subspace_say", { subspace_id: id, text: "I49-first-message" })
    expect(sent).toMatchObject({ kind: "say", seq: expect.any(Number) })
    expect(j(sent)).not.toContain("I49-first-message")
    if (h.activeHookDelivery) {
      const stop = await rig.finishTurn(b)
      expect(stop?.blocked).toBe(true)                         // a message may continue the turn, and the held ones ride along
      expect(stop?.reason).toContain("I49-first-message")
    } else {
      await waitFor(async () => (await rig.modelInputs(b)).some(t => t.includes("I49-first-message")), 30000, "the message in the session")   // OpenCode coalesces a burst for 15 s (LLD 12 §9.3)
    }
    expect(j(await rig.modelInputs(b))).toContain("only if you have something the others need")

    // What was put in front of the model has been read: a default read does not return it again.
    await waitFor(async () => (await pending()).filter(d => d.subspace_id === id).length === 0, 20000, "held dispatches delivered with the turn")
    const read = await tool(b, "masp_subspace_read", { subspace_id: id }) as unknown as { messages: { text: string }[] }
    expect(read.messages.map(m => m.text)).not.toContain("I49-first-message")

    if (r1) {
      // OpenCode: the delivery and a plugin reload leave every earlier byte where it was.
      const r3 = await request("third turn")
      await rig.install(server.baseUrl)
      const r4 = await request("fourth turn, after a plugin reload")
      expect(r3 && r4).toBeTruthy()
      expect(isPrefix(r1, r3!)).toBe(true)
      expect(isPrefix(r3!, r4!)).toBe(true)
      expect(blocks(r4!)).toBe(1)
    }
  } finally { await rig.close(); await server.stop() }
}, 180000)
