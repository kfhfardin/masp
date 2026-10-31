import { expect, it } from "vitest"
import { fixture } from "./subspace-fixture.js"

it("keeps inactive members, restricts removal, caps departed members' reads, and preserves rejoin history", () => {
  const f = fixture()
  try {
    const id = f.open()
    f.tick(40 * 24 * 60 * 60_000)
    expect(f.rooms.list(f.b, "mine", "all")).toHaveLength(1)
    expect(() => f.rooms.remove(id, f.b, f.a, "violation")).toThrow("NOT_OWNER")
    expect(() => f.rooms.remove(id, f.a, f.b, " ")).toThrow("REASON")
    f.rooms.remove(id, f.a, f.b, "shared confidential content")
    const cutoff = f.repo.getMember(id, f.b)!.ended_seq!
    f.rooms.say(id, { agent_id: f.a, text: "after removal" })
    f.rooms.fieldSet(id, "internal", { agent_id: f.a, type: "text", value: "after removal field" })
    const historical = f.rooms.read(id, f.b)
    expect(historical.messages.every(m => m.seq <= cutoff)).toBe(true)
    expect(historical.fields).toEqual([])
    expect(() => f.rooms.say(id, { agent_id: f.b, text: "not allowed" })).toThrow("NOT_MEMBER")
    f.rooms.invite(id, f.a, f.b)
    f.rooms.answerInvitation(id, f.b, "accept")
    expect(f.repo.getMember(id, f.b)!.ended_at).toBeNull()
    f.rooms.leave(id, f.b, "done")
    expect(f.events().filter(e => e.type === "subspace.member_removed")).toHaveLength(1)
    expect(() => f.rooms.leave(id, f.a)).toThrow("OWNER_CANNOT_LEAVE")
  } finally { f.repo.close() }
})
