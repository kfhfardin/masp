import { expect, it } from "vitest"
import { fixture } from "./subspace-fixture.js"
import { RATE_WINDOW_MS } from "../src/services/subspace.js"

it("fans out to offline members and advances read receipts only for the page actually read", () => {
  const f = fixture()
  try {
    const id = f.open()
    f.rooms.read(id, f.b)
    f.tick(31 * 24 * 60 * 60_000)
    const first = f.rooms.say(id, { agent_id: f.a, text: "first", idempotency_key: "say-1" })
    const second = f.rooms.say(id, { agent_id: f.a, text: "second" })
    expect(f.rooms.say(id, { agent_id: f.a, text: "first", idempotency_key: "say-1" }).message_id).toBe(first.message_id)
    expect(f.dispatch.pending({ agent_id: f.b })).toHaveLength(2)
    const page = f.rooms.read(id, f.b, first.seq - 1, 1)
    expect(page.messages.map(m => m.text)).toEqual(["first"])
    expect(page.unread).toBe(1)
    expect(f.dispatch.pending({ agent_id: f.b }).map(d => d.ref)).toEqual([second.message_id])
    expect(() => f.rooms.say(id, { agent_id: f.c, text: "intrusion" })).toThrow("NOT_MEMBER")
    expect(f.events().filter(e => e.type === "subspace.message").every(e => !JSON.stringify(e.payload).includes('"text":'))).toBe(true)
    f.rooms.close(id, f.a)
    expect(() => f.rooms.say(id, { agent_id: f.b, text: "late" })).toThrow("CLOSED")
  } finally { f.repo.close() }
})

it("deduplicates directed recipients and rejects cross-room retries and oversized messages", () => {
  const f = fixture({ members: 16, message: 20 })
  try {
    const id = f.open(), other = f.open()
    f.rooms.read(id, f.b)
    f.rooms.read(other, f.b)
    f.rooms.say(id, { agent_id: f.a, text: "one delivery", to: [f.b, f.b], idempotency_key: "same-key" })
    expect(f.dispatch.pending({ agent_id: f.b })).toHaveLength(1)
    expect(() => f.rooms.say(other, { agent_id: f.a, text: "wrong room", idempotency_key: "same-key" })).toThrow("IDEMPOTENCY_CONFLICT")
    expect(() => f.rooms.say(id, { agent_id: f.a, text: "x".repeat(21) })).toThrow("VALIDATION")
    expect(() => f.rooms.say(id, { agent_id: f.a, text: "   " })).toThrow("VALIDATION")
  } finally { f.repo.close() }
})

it("keeps room content sealed at rest and hidden from the MainSpace owner's dispatch view (LLD 09 §15)", () => {
  const f = fixture(undefined, { sealed: true })
  try {
    const id = f.open(), text = "member-only plan text"
    f.rooms.say(id, { agent_id: f.a, text })
    const raw = f.repo.listDispatches({ limit: 50, subspace_id: id })
    expect(raw.some(d => d.text === text)).toBe(true)                                      // members still receive it
    const owner = f.dispatch.list({ limit: 50 }, "owner").dispatches.filter(d => d.subspace_id === id)
    expect(owner.length).toBeGreaterThan(0)
    expect(JSON.stringify(owner)).not.toContain(text)
    expect(owner.every(d => d.text === "[Room content is private to its member agents]")).toBe(true)
    expect(f.dispatch.list({ limit: 50, agent_id: f.b }).dispatches.some(d => d.text === text)).toBe(true)
  } finally { f.repo.close() }
})

it("scans only a room's newest messages for shared files, so a read costs the same however long the room has run", () => {
  const f = fixture(); const room = f.open()
  f.rooms.say(room, { agent_id: f.a, text: "Old plan: /home/u/old-plan.md" })
  for (let i = 0; i < 205; i++) { f.rooms.say(room, { agent_id: f.a, text: "chatter " + i }); if (i % 25 === 24) f.tick(RATE_WINDOW_MS + 1) }
  f.tick(RATE_WINDOW_MS + 1)
  f.rooms.say(room, { agent_id: f.a, text: "Current plan: /home/u/new-plan.md" })
  const files = f.rooms.read(room, f.a).shared_files
  expect(files.map((x) => x.path)).toEqual(["/home/u/new-plan.md"])
  f.repo.close()
})
