import { describe, expect, it } from "vitest"
import { LOCAL_PRINCIPAL_ID, type RegisterRequest } from "@masp/shared"
import { SqliteRepository } from "../src/db/sqlite.js"
import type { ContentCipher } from "../src/db/repository.js"
import { DispatchService } from "../src/services/dispatch.js"
import { Ledger } from "../src/services/ledger.js"
import { RegistryService } from "../src/services/registry.js"

let now = 1_700_000_000_000

function setup(cipher?: ContentCipher) {
  const repo = SqliteRepository.open(":memory:", cipher)
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "ana", 0)
  const ledger = new Ledger(repo)
  const registry = new RegistryService(repo, ledger, () => now, 600_000)
  const dispatch = new DispatchService(repo, ledger, () => now, () => "ana")
  const add = (id: string, over: Partial<RegisterRequest> = {}) =>
    registry.register({
      platform: "opencode", host_session_id: id, handle: `@opencode-${id}`, directory: "C:/src/app", host_version: "2",
      host_created_at: now, host_updated_at: now, origin: "live", idempotency_key: id, ...over,
    }).body.agent_id
  const events = (type: string) => repo.listEvents({ since: 0, limit: 100 }).filter((e) => e.type === type)
  return { repo, dispatch, add, events }
}

describe("DispatchService.create", () => {
  it("creates a pending dispatch from the Principal with its event (hash and length, not the text), idempotently", () => {
    const { dispatch, add, events } = setup()
    const a = add("aaaa")
    const first = dispatch.create(a, { text: "move the OAuth callback", mode: "queue", idempotency_key: "k1" })!
    expect(first.created).toBe(true)
    expect(first.dispatch).toMatchObject({ agent_id: a, agent_handle: "@opencode-aaaa", sender: LOCAL_PRINCIPAL_ID, sender_name: "ana", text: "move the OAuth callback", mode: "queue", state: "pending", created_at: now, delivered_at: null, acknowledged_at: null })
    expect(first.dispatch.dispatch_id).toMatch(/^dsp_/)

    const ev = events("dispatch.created")
    expect(ev).toHaveLength(1)
    expect(ev[0]!.actor).toBe(LOCAL_PRINCIPAL_ID)
    expect(ev[0]!.subject_id).toBe(first.dispatch.dispatch_id)
    expect(ev[0]!.payload).toMatchObject({ agent_id: a, mode: "queue", length: 23 })
    expect(JSON.stringify(ev[0]!.payload)).not.toContain("OAuth")

    const again = dispatch.create(a, { text: "different text, same key", mode: "queue", idempotency_key: "k1" })!
    expect(again.created).toBe(false)
    expect(again.dispatch.dispatch_id).toBe(first.dispatch.dispatch_id)
    expect(events("dispatch.created")).toHaveLength(1)
    expect(dispatch.create("agt_missing", { text: "x", mode: "queue" })).toBeUndefined()
  })

  it("lists newest first with state and agent filters, pages by seq, and wakes a long-poll waiter on create", async () => {
    const { dispatch, add } = setup()
    const a = add("aaaa")
    const b = add("bbbb", { platform: "claude-code", host_session_id: "6f1e0c2a-0000-4000-8000-00000000000b", handle: "@claude-bbbb" })
    const d1 = dispatch.create(a, { text: "one", mode: "queue" })!.dispatch
    now += 1000
    const d2 = dispatch.create(b, { text: "two", mode: "steer" })!.dispatch
    expect(dispatch.list({ limit: 10 }).dispatches.map((d) => d.dispatch_id)).toEqual([d2.dispatch_id, d1.dispatch_id])
    expect(dispatch.list({ limit: 10, platform: "claude-code" }).dispatches.map((d) => d.dispatch_id)).toEqual([d2.dispatch_id])
    expect(dispatch.list({ limit: 10, agent_id: a, state: "pending" }).dispatches).toHaveLength(1)
    const page1 = dispatch.list({ limit: 1 })
    expect(page1.next_cursor).not.toBeNull()
    expect(dispatch.list({ limit: 1, cursor: page1.next_cursor! }).dispatches[0]!.dispatch_id).toBe(d1.dispatch_id)
    expect(dispatch.pending({ platform: "opencode" }).map((d) => d.dispatch_id)).toEqual([d1.dispatch_id])

    expect(await dispatch.waitForPending({ agent_id: "agt_nobody" }, 20)).toEqual([])          // deadline, nothing
    expect((await dispatch.waitForPending({ agent_id: b }, 5_000)).map((d) => d.text)).toEqual(["two"])   // already pending: at once
    dispatch.markDelivered(d2.dispatch_id, b, "tool.inbox")
    const waiting = dispatch.waitForPending({ platform: "claude-code", agent_id: b }, 5_000)
    setTimeout(() => dispatch.create(a, { text: "for a, not b", mode: "queue" }), 5)             // wrong agent: keeps waiting
    setTimeout(() => dispatch.create(b, { text: "three", mode: "queue" }), 15)
    const got = await waiting
    expect(got.map((d) => d.text)).toEqual(["three"])
  })
})

describe("DispatchService.pending", () => {
  it("decrypts only the rows it returns, not every pending row", () => {
    let opened = 0
    const { dispatch, add } = setup({ seal: (_aad, text) => "enc1:" + text, open: (_aad, stored) => { opened++; return stored.replace(/^enc1:/, "") }, isSealed: (stored) => stored.startsWith("enc1:") })
    const a = add("aaaa")
    for (let i = 0; i < 60; i++) dispatch.create(a, { text: "task " + i, mode: "queue", idempotency_key: "k" + i })
    opened = 0
    const page = dispatch.pending({ agent_id: a, limit: 5 })
    expect(page.map((d) => d.text)).toEqual(["task 0", "task 1", "task 2", "task 3", "task 4"])
    expect(opened).toBe(5)
  })
})
