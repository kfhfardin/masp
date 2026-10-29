import { describe, expect, it } from "vitest"
import type { RegisterRequest } from "@masp/shared"
import { Backfill } from "../src/backfill.js"
import { RegistrationBuilder } from "../src/builder.js"
import { httpSessionLister } from "../src/lister.js"
import type { Logger } from "../src/log.js"
import type { RegistrationQueue } from "../src/queue.js"
import { PluginStore } from "../src/store.js"
import type { Json, SessionInfo, SessionListInput, StorageLike } from "../src/types.js"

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

function session(id: string, created: number, directory: string, parentID?: string): SessionInfo {
  const s: SessionInfo = { id, projectID: "prj", time: { created, updated: created }, location: { directory } }
  if (parentID) s.parentID = parentID
  return s
}

// Three pages across two projects; the child is listed before its parent to prove sorting fixes the order.
const all = [
  session("s3", 300, "C:/b"),
  session("s1", 100, "C:/a"),
  session("c1", 250, "C:/a", "s2"),
  session("s2", 200, "C:/a"),
]

function listPages(input?: SessionListInput) {
  if (input?.archived === true) return { data: [session("old", 50, "C:/b")], cursor: {} }
  const page = Number(input?.cursor ?? 0)
  const size = 2
  const data = all.slice(page * size, page * size + size)
  return { data, cursor: { next: (page + 1) * size < all.length ? String(page + 1) : null } }
}

function setup(list = listPages) {
  const store = new PluginStore(memoryStorage())
  const enqueued: RegisterRequest[] = []
  const queue = { enqueue: async (r: RegisterRequest) => void enqueued.push(r) } as unknown as RegistrationQueue
  const host = { session: { get: async () => { throw new Error("unused") }, list: async (i?: SessionListInput) => list(i) } }
  const backfill = new Backfill({ host, store, builder: new RegistrationBuilder("2"), queue, log: silent, now: () => 7 })
  return { store, enqueued, backfill }
}

describe("Backfill.run", () => {
  it("enqueues every session from every page and project, oldest first, children after parents, as backfill", async () => {
    const { enqueued, backfill, store } = setup()
    const n = await backfill.run()
    expect(n).toBe(5)
    expect(enqueued.map((r) => r.host_session_id)).toEqual(["old", "s1", "s2", "c1", "s3"])
    expect(enqueued.every((r) => r.origin === "backfill")).toBe(true)
    expect(enqueued.find((r) => r.host_session_id === "c1")!.host_parent_session_id).toBe("s2")
    expect(await store.getPending("c1")).toBeUndefined()
  })

  it("skips sessions already registered or pending", async () => {
    const { enqueued, backfill, store } = setup()
    await store.setAgent("s1", { agentID: "agt_1", registeredAt: 1 })
    await store.setPending("s2", { platform: "opencode", host_session_id: "s2", handle: "@opencode-0002", directory: "C:/a", host_version: "2", host_created_at: 1, host_updated_at: 1, origin: "live", idempotency_key: "s2" })
    expect(await backfill.run()).toBe(3)
    expect(enqueued.map((r) => r.host_session_id)).toEqual(["old", "c1", "s3"])
  })

  it("without session.list, lists through the service HTTP API with Basic auth and the same paging", async () => {
    const calls: { url: string; auth: string | undefined }[] = []
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), auth: (init?.headers as Record<string, string>)?.authorization })
      const u = new URL(String(url))
      const page = u.searchParams.get("archived") === "true" ? { data: [], cursor: {} } : listPages({ cursor: u.searchParams.get("cursor") ?? undefined })
      return new Response(JSON.stringify(page), { status: 200 })
    }) as typeof fetch
    const store = new PluginStore(memoryStorage())
    const enqueued: RegisterRequest[] = []
    const queue = { enqueue: async (r: RegisterRequest) => void enqueued.push(r) } as unknown as RegistrationQueue
    const host = { session: { get: async () => { throw new Error("unused") } } }   // no list: OpenCode < 2.2.0
    const backfill = new Backfill({ host, store, builder: new RegistrationBuilder("2"), queue, log: silent, fallbackLister: httpSessionLister({ url: "http://127.0.0.1:49374/", password: "pw" }, fetchImpl) })

    expect(backfill.supported()).toBe(true)
    expect(await backfill.run()).toBe(4)
    expect(enqueued.map((r) => r.host_session_id)).toEqual(["s1", "s2", "c1", "s3"])
    expect(calls[0]!.url).toBe("http://127.0.0.1:49374/api/session?limit=100")
    expect(calls[0]!.auth).toBe("Basic " + Buffer.from("opencode:pw").toString("base64"))
    expect(calls.some((c) => c.url.includes("cursor=1"))).toBe(true)
    expect(new Backfill({ host, store, builder: new RegistrationBuilder("2"), queue, log: silent }).supported()).toBe(false)
  })

  it("propagates a listing failure and does not write backfillDone", async () => {
    const storage = memoryStorage()
    const store = new PluginStore(storage)
    const host = { session: { get: async () => { throw new Error("unused") }, list: async () => { throw new Error("boom") } } }
    const backfill = new Backfill({ host, store, builder: new RegistrationBuilder("2"), queue: { enqueue: async () => {} } as unknown as RegistrationQueue, log: silent })
    await expect(backfill.run()).rejects.toThrow("boom")
    expect(await storage.get("backfillDone")).toBeUndefined()
  })
})
