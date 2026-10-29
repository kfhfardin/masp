import { describe, expect, it } from "vitest"
import { ActivityReporter } from "../src/activity.js"
import type { ActivityClient } from "../src/client.js"
import type { Logger } from "../src/log.js"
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

describe("ActivityReporter.report", () => {
  it("reports once per session per throttle window, only for registered sessions, and retries after a failed delivery", async () => {
    let now = 1_000_000
    let ok = true
    const sent: [string, number, string?][] = []
    const client: ActivityClient = { activity: async (id, at, title) => { sent.push(title === undefined ? [id, at] : [id, at, title]); return ok } }
    const store = new PluginStore(memoryStorage())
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

    now += 60_000
    ok = false
    expect(await reporter.report("ses_a")).toBe(false)           // delivery failed...
    ok = true
    expect(await reporter.report("ses_a")).toBe(true)            // ...so the next event is not throttled

    expect(await reporter.report("ses_a", "Greeting exchange")).toBe(true)   // a title is never throttled
    expect(sent.at(-1)).toEqual(["agt_a", now, "Greeting exchange"])
  })
})
