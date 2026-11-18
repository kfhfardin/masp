import { expect, it, vi } from "vitest"
import type { AgentIdle, IdleAction } from "@masp/shared"
import { CLOSEOUT_TEXT, KEEPALIVE_TEXT } from "@masp/adapter-core"
import { IdleController, checkpointCode } from "../src/idle.js"

const T0 = 1_000_000
const idle = (over: Partial<AgentIdle> = {}): AgentIdle => ({
  last_kind: "turn", cache: { warm: true, warm_until: T0 + 270_000, ttl_s: 300, cold_cost: 480_000 },
  context: 480_000, window: 1_000_000, floor: 480_000, subagent: false, consumed: 400_000_000, added: 0,
  returns: 6, late: 4, host_returns: 0, host_late: 0, weights: { read: 0.1, write: 1.25, output: 5 },
  settings: { window_s: 600, margin_s: 30, min_context: 100_000, keepalive: true, closeout: true, checkpoint: true, budget_pct: 1 }, ...over,
})

function setup(over: Partial<AgentIdle> = {}, saved = true) {
  let now = T0
  const timers: { fn: () => void; at: number }[] = []
  const actions: IdleAction[] = []
  const calls: string[] = []
  let idleNow = true
  const host = { session: {
    synthetic: vi.fn(async (i: { text: string }) => { calls.push(i.text === KEEPALIVE_TEXT ? "keepalive" : i.text === CLOSEOUT_TEXT ? "closeout" : "other") }),
    compact: vi.fn(async () => { calls.push("compact") }),
    interrupt: vi.fn(async () => { calls.push("interrupt") }),
  } }
  const c = new IdleController({
    host, log: { debug() {}, info() {}, warn() {}, error() {} },
    client: { idle: async () => idle(over), idleAction: async (_id, a) => { actions.push(a); return true },
      subspaceCall: async () => ({ fields: saved ? ["task", "state", "next"].map(name => ({ name, set_at: now })) : [] }) },
    agentOf: async () => "agt_1", isIdle: () => idleNow,
    now: () => now, setTimer: (fn, ms) => { const t = { fn, at: now + ms }; timers.push(t); return t }, clearTimer: (h) => { timers.splice(timers.indexOf(h as never), 1) },
  })
  const flush = () => new Promise((r) => setTimeout(r, 0))
  const fire = async () => { const t = timers.shift()!; now = t.at; t.fn(); await flush() }
  const ev = async (type: string, data?: Record<string, unknown>) => { c.onEvent("ses", type, data); await flush() }
  return { c, timers, actions, calls, host, fire, ev, setIdle: (v: boolean) => { idleNow = v } }
}

const turnOf = async (t: ReturnType<typeof setup>, text: string) => {
  await t.ev("session.inbox.enqueued"); await t.ev("session.execution.started"); await t.ev("session.text.ended", { text }); await t.ev("session.execution.succeeded")
}

it("keeps the cache warm once, then checkpoints and compacts while warm, and marks those requests", async () => {
  const t = setup()
  await t.ev("session.execution.succeeded"); await t.ev("session.idle")
  await t.fire()
  expect(t.calls).toEqual(["keepalive"])
  await t.ev("session.inbox.enqueued"); await t.ev("session.execution.started")
  expect(t.c.kindOf("ses")).toBe("keepalive")
  await t.ev("session.text.ended", { text: "ok" }); await t.ev("session.execution.succeeded"); await t.ev("session.idle")
  await t.fire()
  await turnOf(t, "saved")
  expect(t.calls).toEqual(["keepalive", "closeout", "compact"])
  expect(t.actions).toEqual([{ action: "keepalive", outcome: "done" }, { action: "closeout", outcome: "done" }])
  // A1c: nothing more until the user's next turn.
  await t.ev("session.idle")
  expect(t.timers).toEqual([])
})

it("compacts nothing unless the Agent says it saved and its self-space shows it (A4)", async () => {
  const t = setup({ returns: 0, late: 10 })
  await t.ev("session.execution.succeeded"); await t.fire()
  await turnOf(t, "I could not save")
  expect(t.calls).toEqual(["closeout"])
  expect(t.actions).toEqual([{ action: "keepalive", outcome: "skipped", reason: "no_saving" }, { action: "closeout", outcome: "failed", reason: "not_saved" }])
  // "saved" with nothing written during the checkpoint is not trusted.
  const u = setup({ returns: 0, late: 10 }, false)
  await u.ev("session.execution.succeeded"); await u.fire()
  await turnOf(u, "saved")
  expect(u.calls).toEqual(["closeout"])
  expect(u.actions.at(-1)).toEqual({ action: "closeout", outcome: "failed", reason: "not_saved" })
})

it("cancels the pending step on the user's prompt, and stops a running keep-alive when the user's message is queued", async () => {
  const t = setup()
  await t.ev("session.execution.succeeded"); await t.ev("session.idle")
  await t.ev("session.execution.started")
  expect(t.timers).toEqual([])
  await t.ev("session.execution.succeeded"); await t.ev("session.idle"); await t.fire()
  await t.ev("session.inbox.enqueued"); await t.ev("session.execution.started"); await t.ev("session.inbox.enqueued")
  expect(t.calls).toEqual(["keepalive", "interrupt"])
  expect(t.actions.at(-1)).toEqual({ action: "keepalive", outcome: "aborted", reason: "user" })
})

it("stops a keep-alive that calls a tool, and a checkpoint that calls anything but the self-space tools", async () => {
  const t = setup()
  await t.ev("session.execution.succeeded"); await t.ev("session.idle"); await t.fire()
  await t.ev("session.inbox.enqueued"); await t.ev("session.execution.started"); await t.ev("session.tool.input.started", { name: "bash" })
  await t.ev("session.execution.interrupted")
  expect(t.calls).toEqual(["keepalive", "interrupt"])
  expect(t.actions).toEqual([{ action: "keepalive", outcome: "failed", reason: "tool_call" }])
  const u = setup({ returns: 0, late: 10 })
  await u.ev("session.execution.succeeded"); await u.ev("session.idle"); await u.fire()
  await u.ev("session.inbox.enqueued"); await u.ev("session.execution.started")
  await u.ev("session.tool.input.started", { name: "masp_field_set" })
  // OpenCode Code Mode: `execute` is judged by its code. Saving only passes; anything else stops the checkpoint.
  await u.ev("session.tool.input.started", { id: "c1", name: "execute" })
  await u.ev("session.tool.input.ended", { id: "c1", text: JSON.stringify({ code: "await tools.masp.masp_field_set({ subspace_id: 'self', name: 'task', type: 'text', value: 'x' })" }) })
  expect(u.calls).toEqual(["closeout"])
  expect(checkpointCode(JSON.stringify({ code: "const t = tools; await t.shell.run({})" }))).toBe(false)
  expect(checkpointCode(JSON.stringify({ code: "await fetch('http://x')" }))).toBe(false)
  await u.ev("session.tool.input.started", { id: "c2", name: "execute" })
  await u.ev("session.tool.input.ended", { id: "c2", text: JSON.stringify({ code: "await tools.masp.masp_field_set({}); await tools.fs.write({})" }) })
  await u.ev("session.execution.interrupted")
  expect(u.calls).toEqual(["closeout", "interrupt"])
  expect(u.actions.at(-1)).toEqual({ action: "closeout", outcome: "failed", reason: "foreign_tool" })
})

it("plans nothing after a failed turn", async () => {
  const t = setup()
  await t.ev("session.execution.failed"); await t.ev("session.idle")
  expect(t.timers).toEqual([])
})
