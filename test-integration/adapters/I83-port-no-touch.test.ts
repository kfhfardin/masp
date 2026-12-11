import { expect, it } from "vitest"
import { PORT_DIGEST_MARK } from "@masp/shared"
import { harnesses } from "../harness/index.js"
import { openCase } from "../helpers/port-rig.js"
import { pendingOf } from "../helpers/port.js"

// LLD 16 §5, §6 (owner 2026-12-11, I83 approved), on every host: the hard rule. Across a Port job the main thread takes no
// turn, is given nothing, and its stored context mark does not move; the exchange never reaches it; at its own next prompt
// it is told one digest, at the tail, and what was already in its context is the same as before. On OpenCode, where the
// model's requests can be seen, the request after the job repeats the earlier one from its first byte and differs only at
// its end.
type Chat = { messages: { role: string; content: unknown }[]; tools?: unknown }

for (const h of harnesses) it.skipIf(!h.available())(`I83 [${h.platform}]: a Port job adds nothing to its thread, starts no turn of it and leaves its context as it was`, async () => {
  const c = await openCase(h, ["I83 asker", "I83 thread"])
  try {
    const B = c.agents[1]!, b = c.sessions[1]!
    const pair = await c.room(0, 1, "I83 pair")
    // The thread has a context: one prompt of its user, answered.
    await c.rig.prompt(b, "start the work")
    if (h.activeHookDelivery) await c.rig.finishTurn(b)
    const before = {
      mark: JSON.stringify(c.rig.contextMark(b) ?? null),
      inputs: JSON.stringify(await c.rig.modelInputs(b)),
      requests: await c.rig.modelRequestCount(B.agent_id),
      body: await c.rig.modelContext(b, B.agent_id),
    }

    // A question, a Port job that answers it, and time for anything that would wrongly reach the thread to do so.
    expect(await c.say(0, pair, `i83-question-text: where is the fix? [[port:call masp_subspace_say {"subspace_id":"$room","text":"i83-answer-text"}]] [[port:digest answered about the fix]]`)).toMatchObject([{ state: "to_port" }])
    await c.round()
    await new Promise((r) => setTimeout(r, 4000))

    // No turn of the thread, nothing given to it, its context mark where it was.
    expect(await c.rig.modelRequestCount(B.agent_id)).toBe(before.requests)
    expect(JSON.stringify(await c.rig.modelInputs(b))).toBe(before.inputs)
    expect(JSON.stringify(c.rig.contextMark(b) ?? null)).toBe(before.mark)
    // What waits for it is one notice that starts no turn; the question itself was taken by the Port.
    const pending = await pendingOf(c.base, B.agent_id, h.platform)
    expect(pending.map((d) => [d.kind, d.wake])).toEqual([["system", false]])
    expect(pending[0]!.text).toContain(PORT_DIGEST_MARK)

    // Its own next prompt: the digest, once, and nothing of the exchange.
    const block = await c.rig.prompt(b, "continue")
    const given = async () => (block ?? "") + (await c.rig.modelInputs(b)).join("\n") + ((await c.rig.modelContext(b, B.agent_id)) ?? "")
    const { waitFor } = await import("../helpers/server.js")
    // OpenCode steers a notice that starts no turn into a running turn; the loopback model's turns are over in milliseconds,
    // so the thread is prompted again until one is still running when the adapter looks.
    await waitFor(async () => {
      if ((await given()).includes("answered about the fix")) return true
      if (!h.activeHookDelivery) await c.rig.prompt(b, "continue")
      return false
    }, 90_000, "the digest at the thread's next prompt")
    expect(await given()).not.toContain("i83-question-text")
    expect(await given()).not.toContain("i83-answer-text")
    expect(await pendingOf(c.base, B.agent_id, h.platform)).toEqual([])

    // OpenCode shows the model's requests: the one after the job starts exactly as the one before it did, and the digest is
    // only in what was added at the end.
    if (before.requests !== undefined && before.body) {
      const was = JSON.parse(before.body) as Chat
      let now: Chat | undefined
      await waitFor(async () => { const body = await c.rig.modelContext(b, B.agent_id); now = body ? JSON.parse(body) as Chat : undefined; return Boolean(now && JSON.stringify(now.messages).includes("answered about the fix")) }, 30_000, "the request that carries the digest")
      expect(JSON.stringify(now!.tools)).toBe(JSON.stringify(was.tools))
      expect(JSON.stringify(now!.messages[0])).toBe(JSON.stringify(was.messages[0]))
      const shared = was.messages.length - 1
      expect(JSON.stringify(now!.messages.slice(0, shared))).toBe(JSON.stringify(was.messages.slice(0, shared)))
      expect(JSON.stringify(now!.messages.slice(0, shared))).not.toContain("answered about the fix")
    }
  } finally { await c.close() }
}, 300_000)
