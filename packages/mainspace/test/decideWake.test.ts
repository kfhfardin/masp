import { expect, it } from "vitest"
import { decideWake, type WakeFacts } from "../src/services/port.js"

// LLD 16 §7.6: whether, and how, a thread is woken for what its Port left. Pure.
const f: WakeFacts = { explicit: true, platform: "opencode", session: "idle", listening: false, workerAlive: true, wakesLastHour: 0, guard: 6, resume: true }

it("wakes for an explicit ask at once, whatever the thread's state, and never for a sweep", () => {
  expect(decideWake(f)).toEqual({ how: "idle" })
  expect(decideWake({ ...f, session: "in_turn", platform: "codex" })).toEqual({ how: "idle" })
  expect(decideWake({ ...f, session: "closed" })).toEqual({ how: "resume" })
  expect(decideWake({ ...f, explicit: false })).toEqual({ how: "none", reason: "sweep" })
  expect(decideWake({ ...f, explicit: false, session: "closed" })).toEqual({ how: "none", reason: "sweep" })
})

it("stops at the loop guard, warm or cold alike", () => {
  expect(decideWake({ ...f, wakesLastHour: 5 })).toEqual({ how: "idle" })
  expect(decideWake({ ...f, wakesLastHour: 6 })).toEqual({ how: "none", reason: "wake_guard" })
  expect(decideWake({ ...f, wakesLastHour: 6, session: "closed" })).toEqual({ how: "none", reason: "wake_guard" })
})

it("says why a host cannot be woken: an idle Codex thread, an idle Claude Code session nobody is waiting for, no worker, resume off", () => {
  expect(decideWake({ ...f, platform: "codex" })).toEqual({ how: "none", reason: "host_cannot_wake" })
  expect(decideWake({ ...f, platform: "claude-code" })).toEqual({ how: "none", reason: "host_cannot_wake" })
  expect(decideWake({ ...f, platform: "claude-code", listening: true })).toEqual({ how: "idle" })
  expect(decideWake({ ...f, session: "closed", workerAlive: false })).toEqual({ how: "none", reason: "host_offline" })
  expect(decideWake({ ...f, session: "closed", resume: false })).toEqual({ how: "none", reason: "not_running" })
})
