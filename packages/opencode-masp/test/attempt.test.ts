import { describe, expect, it } from "vitest"
import type { RegisterRequest } from "@masp/shared"
import type { RegisterClient, RegisterOutcome } from "../src/client.js"
import type { Logger } from "../src/log.js"
import { RegistrationQueue } from "../src/queue.js"
import { PluginStore } from "../src/store.js"
import type { Json, StorageLike } from "../src/types.js"

function memoryStorage(): StorageLike {
  const m = new Map<string, Json>()
  return {
    get: async (k) => m.get(k),
    set: async (k, v) => void m.set(k, v),
    remove: async (k) => void m.delete(k),
    scan: async ({ prefix }) => ({ entries: [...m].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value })) }),
  }
}

const silent: Logger = { debug() {}, info() {}, warn() {}, error() {} }

const req: RegisterRequest = {
  platform: "opencode", host_session_id: "ses_1", handle: "@opencode-0001", directory: "C:/a",
  host_version: "2", host_created_at: 1, host_updated_at: 1, origin: "live", idempotency_key: "ses_1",
}

function setup(outcomes: RegisterOutcome[]) {
  const storage = memoryStorage()
  const store = new PluginStore(storage)
  const calls: number[] = []
  const timers: { fn: () => void; ms: number }[] = []
  const client: RegisterClient = { register: async () => outcomes.shift() ?? { kind: "retryable", reason: "exhausted" } }
  const queue = new RegistrationQueue({
    client, store, log: silent, now: () => 999, random: () => 0.5,
    setTimer: (fn, ms) => { timers.push({ fn, ms }); calls.push(ms); return timers.length },
    clearTimer: () => {},
  })
  return { store, queue, timers, calls }
}

describe("RegistrationQueue.attempt", () => {
  it("on success records agents/ and removes pending/", async () => {
    const { store, queue } = setup([{ kind: "ok", value: { agent_id: "agt_1", agent_key: "mk_x", kind: "thread", parent_agent_id: null, created: true } }])
    await store.setPending("ses_1", req)
    await queue.attempt(req, 0)
    expect(await store.getAgent("ses_1")).toEqual({ agentID: "agt_1", registeredAt: 999 })
    expect(await store.getPending("ses_1")).toBeUndefined()
  })

  it("on retryable schedules exponential backoff capped at 30 s and never gives up", async () => {
    const { queue, timers } = setup([])
    for (let n = 0; n < 7; n++) await queue.attempt(req, n)
    expect(timers.map((t) => t.ms)).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000])
  })

  it("applies ±20 % jitter around the base delay", () => {
    const lo = new RegistrationQueue({ ...setupDeps(), random: () => 0 }).delay(2)
    const hi = new RegistrationQueue({ ...setupDeps(), random: () => 1 }).delay(2)
    expect(lo).toBe(3200)
    expect(hi).toBe(4800)
  })

  it("on 400 removes pending/ and does not retry", async () => {
    const { store, queue, timers } = setup([{ kind: "permanent", status: 400, issues: [] }])
    await store.setPending("ses_1", req)
    await queue.attempt(req, 0)
    expect(await store.getPending("ses_1")).toBeUndefined()
    expect(await store.getAgent("ses_1")).toBeUndefined()
    expect(timers).toHaveLength(0)
  })

  it("after stop() does nothing", async () => {
    let called = 0
    const client: RegisterClient = { register: async () => { called++; return { kind: "retryable", reason: "x" } } }
    const queue = new RegistrationQueue({ client, store: new PluginStore(memoryStorage()), log: silent })
    queue.stop()
    await queue.attempt(req, 0)
    expect(called).toBe(0)
  })
})

function setupDeps() {
  return { client: { register: async (): Promise<RegisterOutcome> => ({ kind: "retryable", reason: "" }) }, store: new PluginStore(memoryStorage()), log: silent }
}
