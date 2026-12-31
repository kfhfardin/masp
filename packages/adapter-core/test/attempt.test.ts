import { describe, expect, it } from "vitest"
import { TOOLS_CONTRACT, type RegisterRequest } from "@masp/shared"
import type { RegisterClient, RegisterOutcome } from "../src/client.js"
import { silentLogger as silent } from "../src/log.js"
import { RegistrationQueue, type RetryMode } from "../src/queue.js"
import type { AdapterStore, AgentRecord } from "../src/store.js"

function memoryStore(): AdapterStore {
  const agents = new Map<string, AgentRecord>()
  const pending = new Map<string, RegisterRequest>()
  const reported = new Map<string, number>()
  return {
    getAgent: async (id) => agents.get(id),
    setAgent: async (id, rec) => void agents.set(id, rec),
    getPending: async (id) => pending.get(id),
    setPending: async (id, req) => void pending.set(id, req),
    removePending: async (id) => void pending.delete(id),
    scanPending: async () => [...pending.values()],
    getLastReported: async (id) => reported.get(id),
    setLastReported: async (id, at) => void (at === undefined ? reported.delete(id) : reported.set(id, at)),
  }
}

const req: RegisterRequest = {
  platform: "opencode", host_session_id: "ses_1", handle: "@opencode-0001", directory: "C:/a",
  host_version: "2", host_created_at: 1, host_updated_at: 1, origin: "live", idempotency_key: "ses_1",
}

function setup(outcomes: RegisterOutcome[], retry: RetryMode = "timers") {
  const store = memoryStore()
  const timers: { fn: () => void; ms: number }[] = []
  const client: RegisterClient = { register: async () => outcomes.shift() ?? { kind: "retryable", reason: "exhausted" } }
  const queue = new RegistrationQueue({
    client, store, log: silent, retry, now: () => 999, random: () => 0.5,
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length },
    clearTimer: () => {},
  })
  return { store, queue, timers }
}

describe("RegistrationQueue.attempt", () => {
  it("on success records agents/ (keeping any meta, and a live session's tools) and removes pending/", async () => {
    const { store, queue } = setup([{ kind: "ok", value: { agent_id: "agt_1", agent_key: "mk_x", kind: "thread", parent_agent_id: null, created: true } }])
    await store.setPending("ses_1", req)
    await store.setAgent("ses_1", { agentID: "stale", registeredAt: 1, meta: { titled: true } })
    await queue.attempt(req, 0)
    expect(await store.getAgent("ses_1")).toEqual({ agentID: "agt_1", registeredAt: 999, meta: { titled: true, toolsContract: TOOLS_CONTRACT } })
    expect(await store.getPending("ses_1")).toBeUndefined()
  })

  it("on retryable schedules exponential backoff capped at 30 s and never gives up", async () => {
    const { queue, timers } = setup([])
    for (let n = 0; n < 7; n++) await queue.attempt(req, n)
    expect(timers.map((t) => t.ms)).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000])
  })

  it("in next-drain mode leaves a retryable request pending and schedules nothing", async () => {
    const { store, queue, timers } = setup([], "next-drain")
    await store.setPending("ses_1", req)
    await queue.attempt(req, 0)
    expect(timers).toHaveLength(0)
    expect(await store.getPending("ses_1")).toEqual(req)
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
    const queue = new RegistrationQueue({ client, store: memoryStore(), log: silent })
    queue.stop()
    await queue.attempt(req, 0)
    expect(called).toBe(0)
  })
})

function setupDeps() {
  return { client: { register: async (): Promise<RegisterOutcome> => ({ kind: "retryable", reason: "" }) }, store: memoryStore(), log: silent }
}

it("a held session registered by backfill or an earlier release claims this release's tools once, live only", async () => {
  const sent: RegisterRequest[] = []
  const store = memoryStore()
  const client: RegisterClient = { register: async (r) => { sent.push(r); return { kind: "ok", value: { agent_id: "agt_1" } as never } } }
  const queue = new RegistrationQueue({ client, store, log: silent, now: () => 999 })
  await queue.claimTools(req)
  expect(sent).toHaveLength(0)
  await store.setAgent("ses_1", { agentID: "agt_1", registeredAt: 1, meta: { title: "t" } })
  await queue.claimTools({ ...req, origin: "backfill" })
  expect(sent).toHaveLength(0)
  await queue.claimTools(req)
  await queue.claimTools(req)
  expect(sent).toHaveLength(1)
  expect((await store.getAgent("ses_1"))?.meta).toMatchObject({ title: "t", toolsContract: expect.any(Number) })
  await queue.attempt({ ...req, host_session_id: "ses_2" }, 0)
  await queue.claimTools({ ...req, host_session_id: "ses_2" })
  expect(sent).toHaveLength(2)
})
