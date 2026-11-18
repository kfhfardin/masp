import { expect, it } from "vitest"
import { WORKING_RULES } from "@masp/adapter-core"
import { harnesses } from "../harness/index.js"
import { startServer, waitFor } from "../helpers/server.js"
import { ok } from "../helpers/subspaces.js"

// LLD 12 §7.1: the working rules are in the block every Agent receives once per context, with the same bytes on every host,
// and are not given again on later prompts. OpenCode, where the whole request is observable, also keeps each request a
// byte-for-byte prefix of the next.
for (const h of harnesses) it.skipIf(!h.available())(`I60 [${h.platform}]: the working rules are given once per context, the same on every host`, async () => {
  const server = await startServer({ env: { MASP_OPT_ROLLOUT: "all" } })
  const rig = await h.open()
  try {
    await rig.install(server.baseUrl)
    const s = await rig.openSession("Working rules")
    const rows = async () => (await ok<{ agents: { agent_id: string; host_session_id: string }[] }>(server.baseUrl, "/v1/agents?limit=100")).agents
    await waitFor(async () => (await rows()).some(r => r.host_session_id === s.id), 20000, "session registered")
    const id = (await rows()).find(r => r.host_session_id === s.id)!.agent_id
    const escaped = JSON.stringify(WORKING_RULES).slice(1, -1)
    const count = (text: string | undefined, needle: string) => (text ?? "").split(needle).length - 1

    if (h.platform !== "opencode") {
      // Claude Code and Codex print the block at session start or with the first prompt: the paragraph once, on its own line,
      // then never again.
      const printed = await rig.prompt(s, "first turn")
      const first = printed?.includes("[MASP] You are") ? printed : await rig.modelContext(s, id)
      expect(count(first, WORKING_RULES)).toBe(1)
      expect(first.split("\n")).toContain(WORKING_RULES)
      const second = await rig.prompt(s, "second turn")
      expect(count(second, WORKING_RULES)).toBe(0)
      // A compaction rebuilds the context: the block, and the paragraph with it, is given again once.
      const rebuilt = await rig.compact(s) ?? await rig.prompt(s, "after compaction")
      expect(count(rebuilt, WORKING_RULES)).toBe(1)
    } else {
      type Request = { messages: { role: string; content: unknown }[] }
      const request = async (text: string) => { await rig.prompt(s, text); return JSON.parse((await rig.modelContext(s, id)) ?? "{}") as Request }
      const r1 = await request("first turn"), r2 = await request("second turn")
      const j = (v: unknown) => JSON.stringify(v)
      expect(count(j(r1.messages), escaped)).toBe(1)
      expect(count(j(r2.messages), escaped)).toBe(1)                                  // the same turn carries it; not added again
      expect(j(r1.messages.filter(m => m.role === "system"))).not.toContain(escaped)
      const tail = (r: Request) => r.messages.filter(m => m.role !== "system")
      expect(j(tail(r2).slice(0, tail(r1).length))).toBe(j(tail(r1)))               // request 1 is a prefix of request 2
    }
  } finally { await rig.close(); await server.stop() }
}, 180000)
