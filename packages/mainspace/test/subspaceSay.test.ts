import { expect, it } from "vitest"
import { fixture } from "./subspace-fixture.js"
import { ROOM_WAKE_LIMIT, ROOM_WAKE_WINDOW_MS } from "@masp/shared"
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

it("reads only what the member has not read yet by default; since_seq 0 is the whole thread; a self-space always starts at 0", () => {
  const f = fixture()
  try {
    const id = f.open()
    const says = (v: { messages: { kind: string; text: string }[] }) => v.messages.filter(m => m.kind === "say").map(m => m.text)
    f.rooms.say(id, { agent_id: f.a, text: "one" })
    f.rooms.say(id, { agent_id: f.a, text: "two" })
    expect(says(f.rooms.read(id, f.b))).toEqual(["one", "two"])
    expect(f.rooms.read(id, f.b).messages).toEqual([])                                       // read twice: nothing is returned twice
    f.rooms.say(id, { agent_id: f.a, text: "three" })
    expect(says(f.rooms.read(id, f.b))).toEqual(["three"])
    expect(says(f.rooms.read(id, f.b, 0))).toEqual(["one", "two", "three"])
    const self = f.rooms.resolveSelf(f.a).id
    f.rooms.say(self, { agent_id: f.a, text: "note" })
    expect(says(f.rooms.read(self, f.a))).toEqual(["note"])
    expect(says(f.rooms.read(self, f.a))).toEqual(["note"])                                  // after a compaction all of it again
  } finally { f.repo.close() }
})

it("readForAgent returns the bare minimum unless details are asked for, and the whole self-space always", () => {
  const f = fixture()
  try {
    const id = f.open()
    f.rooms.fieldSet(id, "status", { agent_id: f.a, type: "text", value: "draft" })
    f.rooms.say(id, { agent_id: f.a, text: "hello" })
    const compact = f.rooms.readForAgent(id, f.b, undefined, 50, false) as unknown as Record<string, unknown>
    expect(Object.keys(compact).sort()).toEqual(["message_count", "messages", "more", "next_seq", "purpose", "relation", "state", "subspace_id"])
    expect((compact.messages as { from: string; text: string }[]).some(m => m.text === "hello")).toBe(true)
    const { more: _hint, ...rest } = compact
    expect(JSON.stringify(rest)).not.toMatch(/"(members|fields|secrets|shared_files|space_key|created_at|sender|owner)"/)
    const full = f.rooms.readForAgent(id, f.b, 0, 50, true) as unknown as { members: unknown[]; fields: { name: string }[] }
    expect(full.members.length).toBeGreaterThan(1)
    expect(full.fields.map(x => x.name)).toEqual(["status"])
    const self = f.rooms.resolveSelf(f.a).id
    expect(f.rooms.readForAgent(self, f.a, undefined, 50, false)).toMatchObject({ kind: "self", fields: [], members: expect.any(Array) })
  } finally { f.repo.close() }
})

it("marks what may wake a recipient: the first messages of a room in the window, never notices or field changes", () => {
  const f = fixture()
  try {
    const id = f.open()
    for (let i = 1; i <= ROOM_WAKE_LIMIT + 2; i++) f.rooms.say(id, { agent_id: f.a, text: "m" + i })
    f.rooms.fieldSet(id, "status", { agent_id: f.a, type: "text", value: "draft" })
    const pending = f.dispatch.pending({ agent_id: f.b })
    const says = pending.filter(d => d.kind === "message" && d.text.startsWith("m"))
    expect(says.map(d => d.wake !== false)).toEqual([...Array(ROOM_WAKE_LIMIT).fill(true), false, false])
    expect(pending.filter(d => d.kind === "system").every(d => d.wake === false)).toBe(true)
    expect(pending.find(d => d.text.includes("status"))?.wake).toBe(false)
    // A quiet window later the room may wake its members again.
    f.tick(ROOM_WAKE_WINDOW_MS + 1)
    f.rooms.say(id, { agent_id: f.a, text: "later" })
    expect(f.dispatch.pending({ agent_id: f.b }).find(d => d.text === "later")?.wake).toBeUndefined()
  } finally { f.repo.close() }
})

it("an invitation wakes its Agent at most once per window; later ones wait for its next turn (LLD 14 §4.1)", () => {
  const f = fixture()
  try {
    const first = f.rooms.open({ agent_id: f.a, purpose: "One", members: [] }, true).subspace.subspace_id
    const second = f.rooms.open({ agent_id: f.a, purpose: "Two", members: [] }, true).subspace.subspace_id
    f.rooms.invite(first, f.a, f.c)
    f.rooms.invite(second, f.a, f.c)
    const offers = () => f.dispatch.pending({ agent_id: f.c }).filter(d => d.kind === "invitation")
    expect(offers().map(d => d.wake !== false)).toEqual([true, false])
    f.tick(ROOM_WAKE_WINDOW_MS + 1)
    const third = f.rooms.open({ agent_id: f.a, purpose: "Three", members: [] }, true).subspace.subspace_id
    f.rooms.invite(third, f.a, f.c)
    expect(offers().find(d => d.subspace_id === third)?.wake).toBeUndefined()
  } finally { f.repo.close() }
})

it("a delivered message is read: the next default read does not return it again, and a gap never skips a message", () => {
  const f = fixture()
  try {
    const id = f.open()
    f.rooms.read(id, f.b)                                                    // b is up to date
    f.rooms.say(id, { agent_id: f.a, text: "one" })
    f.rooms.say(id, { agent_id: f.a, text: "two" })
    const one = f.dispatch.pending({ agent_id: f.b }).find(d => d.text === "one")!
    f.dispatch.markDelivered(one.dispatch_id, f.b, "claude-code.context")    // put in front of the model: read
    expect(f.rooms.read(id, f.b).messages.map(m => m.text)).toEqual(["two"])
    f.rooms.say(id, { agent_id: f.a, text: "three" })
    f.rooms.say(id, { agent_id: f.a, text: "four" })
    const four = f.dispatch.pending({ agent_id: f.b }).find(d => d.text === "four")!
    f.dispatch.markDelivered(four.dispatch_id, f.b, "claude-code.context")   // out of order: the cursor stays
    const three = f.dispatch.pending({ agent_id: f.b }).find(d => d.text === "three")!
    f.dispatch.markDelivered(three.dispatch_id, f.b, "claude-code.context")  // the gap is filled: the cursor catches up over both
    expect(f.rooms.read(id, f.b).messages).toEqual([])
    f.rooms.say(id, { agent_id: f.a, text: "five" })
    f.rooms.say(id, { agent_id: f.a, text: "six" })
    f.dispatch.markDelivered(f.dispatch.pending({ agent_id: f.b }).find(d => d.text === "six")!.dispatch_id, f.b, "claude-code.context")
    expect(f.rooms.read(id, f.b).messages.map(m => m.text)).toEqual(["five", "six"])    // a gap: nothing skipped
  } finally { f.repo.close() }
})
