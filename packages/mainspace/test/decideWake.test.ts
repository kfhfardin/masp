import { expect, it } from "vitest"
import { decideWake, type WakeFacts } from "../src/services/port.js"

// LLD 16 §7.6: whether, and how, a thread is woken for what its Port left. Pure.
const f: WakeFacts = { explicit: true, platform: "opencode", session: "idle", listening: false, workerAlive: true, wakesLastHour: 0, guard: 6, resume: true, failedRecently: false, askerRoom: true, extreme: false }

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

it("wakes an open, idle thread on every host: by its plugin, by a waiting hook, or live by the worker", () => {
  expect(decideWake({ ...f, platform: "codex" })).toEqual({ how: "idle" })
  expect(decideWake({ ...f, platform: "claude-code" })).toEqual({ how: "idle" })
  expect(decideWake({ ...f, platform: "claude-code", listening: true, workerAlive: false })).toEqual({ how: "idle" })
  expect(decideWake({ ...f, workerAlive: false })).toEqual({ how: "idle" })
})

it("says why a thread is not woken: no worker to reach it, a wake that just failed, resume off", () => {
  expect(decideWake({ ...f, platform: "codex", workerAlive: false })).toEqual({ how: "none", reason: "host_cannot_wake" })
  expect(decideWake({ ...f, platform: "claude-code", workerAlive: false })).toEqual({ how: "none", reason: "host_cannot_wake" })
  expect(decideWake({ ...f, platform: "codex", failedRecently: true })).toEqual({ how: "none", reason: "host_cannot_wake" })
  expect(decideWake({ ...f, platform: "claude-code", failedRecently: true, listening: true })).toEqual({ how: "idle" })
  expect(decideWake({ ...f, session: "closed", failedRecently: true })).toEqual({ how: "none", reason: "not_running" })
  expect(decideWake({ ...f, session: "closed", workerAlive: false })).toEqual({ how: "none", reason: "host_offline" })
  expect(decideWake({ ...f, session: "closed", resume: false })).toEqual({ how: "none", reason: "not_running" })
})

it("holds a wake when every asker used its own limit, before the loop guard", () => {
  expect(decideWake({ ...f, askerRoom: false })).toEqual({ how: "none", reason: "asker_limit" })
  expect(decideWake({ ...f, askerRoom: false, session: "closed" })).toEqual({ how: "none", reason: "asker_limit" })
  expect(decideWake({ ...f, askerRoom: false, explicit: false })).toEqual({ how: "none", reason: "sweep" })
  expect(decideWake({ ...f, askerRoom: true, wakesLastHour: 6 })).toEqual({ how: "none", reason: "wake_guard" })
})

it("wakes for an extreme ask past the loop guard, and still says when the host cannot be reached", () => {
  expect(decideWake({ ...f, extreme: true, wakesLastHour: 60 })).toEqual({ how: "idle" })
  expect(decideWake({ ...f, extreme: true, wakesLastHour: 60, session: "closed" })).toEqual({ how: "resume" })
  expect(decideWake({ ...f, extreme: true, platform: "codex", workerAlive: false })).toEqual({ how: "none", reason: "host_cannot_wake" })
  expect(decideWake({ ...f, extreme: true, session: "closed", failedRecently: true })).toEqual({ how: "none", reason: "not_running" })
})
