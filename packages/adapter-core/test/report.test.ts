import { describe, expect, it } from "vitest"
import type { RegisterRequest } from "@masp/shared"
import { ActivityReporter } from "../src/activity.js"
import type { ActivityClient } from "../src/client.js"
import { silentLogger as silent } from "../src/log.js"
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

describe("ActivityReporter.report", () => {
  it("reports once per session per throttle window, only for registered sessions, and retries after a failed delivery", async () => {
    let now = 1_000_000
    let ok = true
    const sent: (string | number | undefined)[][] = []
    const client: ActivityClient = { activity: async (id, at, title, compacted) => { sent.push(compacted ? [id, at, title, compacted] : title === undefined ? [id, at] : [id, at, title]); return ok } }
    const store = memoryStore()
    await store.setAgent("ses_a", { agentID: "agt_a", registeredAt: 1 })
    const reporter = new ActivityReporter({ client, store, log: silent, now: () => now, throttleMs: 30_000 })

    expect(await reporter.report("ses_unknown")).toBe(false)     // not registered: nothing to address
    expect(await reporter.report("ses_a")).toBe(true)
    expect(await reporter.report("ses_a")).toBe(false)           // within the window: coalesced
    now += 29_000
    expect(await reporter.report("ses_a")).toBe(false)
    now += 2_000
    expect(await reporter.report("ses_a")).toBe(true)            // window elapsed
    expect(sent).toEqual([["agt_a", 1_000_000], ["agt_a", 1_031_000]])
    expect(await store.getLastReported("ses_a")).toBe(1_031_000)   // throttle state lives in the store

    now += 60_000
    ok = false
    expect(await reporter.report("ses_a")).toBe(false)           // delivery failed...
    expect(await store.getLastReported("ses_a")).toBeUndefined()
    ok = true
    expect(await reporter.report("ses_a")).toBe(true)            // ...so the next event is not throttled

    expect(await reporter.report("ses_a", "Greeting exchange")).toBe(true)   // a title is never throttled
    expect(sent.at(-1)).toEqual(["agt_a", now, "Greeting exchange"])
    expect(await reporter.report("ses_a")).toBe(false)                      // still inside the window...
    expect(await reporter.report("ses_a", undefined, { force: true })).toBe(true)   // ...unless forced (a session ending)

    // A compaction is never throttled (its next context carries the recovery digest); prompts are never sent.
    expect(await reporter.report("ses_a", undefined, { compacted: true })).toBe(true)
    expect(sent.at(-1)).toEqual(["agt_a", now, undefined, true])
    // LLD 14 §13.8: the host's session end is never throttled and says so, for the held-message notice.
    let ended: boolean | undefined
    const endReporter = new ActivityReporter({ client: { activity: async (_id, _at, _t, _c, _p, e) => { ended = e; return true } }, store, log: silent, now: () => now, throttleMs: 30_000 })
    expect(await endReporter.report("ses_a", undefined, { ended: true })).toBe(true)
    expect(ended).toBe(true)
  })
})
