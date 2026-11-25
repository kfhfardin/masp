import { afterAll, beforeAll, expect, it } from "vitest"
import { CLOSEOUT_MARK } from "@masp/adapter-core"
import { findOpenCode } from "../helpers/opencode.js"
import { waitFor } from "../helpers/server.js"
import { idleEnv, saveCall, sleep, startIdleRig, type IdleRig } from "../helpers/idle.js"

// LLD 13 §6.2 on the real host, with keep-alives off so the close-out comes at the first warm deadline: the checkpoint turn
// runs, the Agent saves its place through its own self-space tools, and only after it replied `saved` and its self-space
// shows the save does the plugin ask the host to compact; the next context carries the recovery digest once. An Agent that
// replies anything else, or replies `saved` without saving, is not compacted.
const skip = !findOpenCode()
let rig: IdleRig

beforeAll(async () => { if (!skip) rig = await startIdleRig(idleEnv({ MASP_KEEPALIVE: "off" })) }, 120_000)
afterAll(async () => { if (!skip) await rig.stop() })

it.skipIf(skip)("I63: the checkpoint saves task, state and next, then the session is compacted; without `saved` nothing is", async () => {
  const saver = await rig.session("I63 saver")
  const other = await rig.session("I63 not saved")
  const claims = await rig.session("I63 says saved")
  // OpenCode 2.2.0 offers the MASP tools through Code Mode: the checkpoint is one `execute` call, then the reply.
  rig.oc.script([saver.agentID, CLOSEOUT_MARK], [saveCall({ task: "I63_TASK", state: "I63_STATE", next: "I63_NEXT" }), "saved"])
  // `claims` replies "saved" without saving anything; `other` gets the loopback model's default reply, "OK".
  rig.oc.script([claims.agentID, CLOSEOUT_MARK], ["saved"])
  for (const s of [saver, other, claims]) await rig.allowTools(s.id)

  await Promise.all([rig.prompt(saver.id, "I63 work"), rig.prompt(other.id, "I63 other work"), rig.prompt(claims.id, "I63 claims work")])
  await waitFor(async () => (await rig.events(saver.agentID, "agent.closed_out")).some(e => e.outcome === "done"), 60_000, "closed_out done")

  // The checkpoint ran (its tool calls, then the reply after their results); the self-space is read back below, in the digest.
  expect(rig.requestsOf(saver.agentID, CLOSEOUT_MARK).length).toBeGreaterThanOrEqual(2)
  // `session.compact` returns once the host has started the compaction.
  await waitFor(async () => (await rig.messages(saver.id)).some(m => m.type === "compaction" && m.status === "completed"), 30_000, "the compaction to complete")

  // The compaction request repeats the conversation byte for byte and only appends, so the provider's cache serves it (A7a).
  // OpenCode builds it without the context hook; the plugin repeats the MASP block on its turn (found on the live host,
  // 2026-11-19: without it the whole conversation was written to the cache again).
  const sent = rig.requestsOf(saver.agentID, CLOSEOUT_MARK).map(b => (JSON.parse(b) as { messages: unknown[] }).messages)
  const compaction = sent.at(-1)!, before = sent.at(-2)!
  expect(compaction.length).toBeGreaterThan(before.length)
  expect(compaction.slice(0, before.length)).toEqual(before)

  // The next context carries the recovery digest with the saved fields, once.
  await rig.prompt(saver.id, "I63 after compaction")
  const after = rig.requestsOf(saver.agentID, "I63 after compaction").at(-1)!
  expect(after).toContain("[MASP recovery")
  for (const v of ["task = I63_TASK", "state = I63_STATE", "next = I63_NEXT"]) expect(after).toContain(v)
  await rig.prompt(saver.id, "I63 one more step")
  // Given once, then kept: later requests of the same context repeat the block byte for byte, digest included, as Claude Code
  // and Codex keep it in their history (owner, 2026-11-24, cost review item 2: the model keeps the digest and the cache holds).
  const block = (body: string) => (JSON.parse(body) as { messages: { content?: unknown }[] }).messages.map(m => JSON.stringify(m.content)).find(c => c.includes("[MASP recovery"))
  expect(block(rig.requestsOf(saver.agentID, "I63 one more step").at(-1)!)).toBe(block(after))

  // The Agent that did not reply `saved`, and the one that replied it without saving: the checkpoint ran, nothing was compacted.
  for (const s of [other, claims]) {
    await waitFor(async () => (await rig.events(s.agentID, "agent.closed_out")).length > 0, 30_000, "closed_out for " + s.id)
    expect(await rig.events(s.agentID, "agent.closed_out"), s.id).toEqual([{ outcome: "failed", reason: "not_saved" }])
  }
  await sleep(2_000)
  for (const s of [other, claims]) expect((await rig.messages(s.id)).some(m => m.type === "compaction"), s.id).toBe(false)
}, 180_000)
