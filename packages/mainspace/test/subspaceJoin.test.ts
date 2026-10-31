import { expect, it } from "vitest"
import { fixture } from "./subspace-fixture.js"

it("allows only the owner to invite or approve, and closes pending invitations and requests on the ledger", () => {
  const f = fixture()
  try {
    const id = f.open(), d = f.add("fourth-agent")
    expect(() => f.rooms.invite(id, f.b, f.c)).toThrow("NOT_OWNER")
    f.rooms.invite(id, f.a, f.c)
    expect(() => f.rooms.invite(id, f.a, f.c)).toThrow("PENDING")
    expect(f.rooms.list(f.c, "all", "open")[0]!.relation).toBe("invited")
    f.rooms.answerInvitation(id, f.c, "accept")
    expect(f.rooms.list(f.c, "mine", "open")[0]!.members.find(m => m.id === f.c)?.added_via).toBe("invitation")
    f.rooms.request(id, d, "I can help")
    expect(() => f.rooms.answerRequest(id, f.b, d, "approve")).toThrow("NOT_OWNER")
    f.rooms.answerRequest(id, f.a, d, "deny", "No help needed")
    expect(() => f.rooms.request(id, d, "Again")).toThrow("DENIED_RECENTLY")
    f.tick(11 * 60_000)
    f.rooms.request(id, d, "New information")
    const e = f.add("fifth-agent")
    f.rooms.invite(id, f.a, e)
    f.rooms.close(id, f.a)
    expect(f.repo.findPendingRequest(id, d)).toBeUndefined()
    expect(f.repo.findPendingInvitation(id, e)).toBeUndefined()
    expect(f.events().some(e => e.type === "subspace.access_withdrawn")).toBe(true)
    expect(f.events().some(e => e.type === "subspace.invitation_withdrawn")).toBe(true)
  } finally { f.repo.close() }
})

it("preserves a pending invitation when the configured member limit blocks acceptance", () => {
  const f = fixture({ members: 2, message: 16000 })
  try {
    const id = f.open()
    f.rooms.invite(id, f.a, f.c)
    expect(() => f.rooms.answerInvitation(id, f.c, "accept")).toThrow("TOO_MANY_MEMBERS")
    expect(f.repo.findPendingInvitation(id, f.c)).toBeDefined()
    expect(f.events().filter(e => e.type === "subspace.invitation_accepted")).toHaveLength(0)
    f.rooms.leave(id, f.b)
    f.rooms.answerInvitation(id, f.c, "accept")
    expect(f.rooms.list(f.c, "mine", "all")).toHaveLength(1)
  } finally { f.repo.close() }
})
