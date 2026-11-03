import { afterEach, expect, it } from "vitest"
import { fixture } from "./subspace-fixture.js"

const opened: ReturnType<typeof fixture>[] = []
afterEach(() => { for (const f of opened.splice(0)) f.repo.close() })

it("gives every live Agent exactly one self-space, private to it, in the registration transaction", () => {
  const f = fixture(undefined, { selfSpaces: true }); opened.push(f)
  const self = f.repo.findSelfSubspace(f.a)!
  expect(self).toMatchObject({ kind: "self", self_agent_id: f.a, created_by: f.a })
  expect(f.rooms.provisionSelf(f.a).id).toBe(self.id)
  expect(f.rooms.resolveSelf(f.a).id).toBe(self.id)
  expect(f.repo.listMembers(self.id).map(m => [m.member, m.role])).toEqual([[f.a, "owner"]])   // no owner observer
  expect(f.repo.hasConsent(self.id, f.a, 1)).toBe(true)
  expect(f.events().filter(e => e.type === "subspace.opened" && e.payload.kind === "self")).toHaveLength(3)

  expect(f.rooms.list(f.b, "all", "all")).toHaveLength(0)                                     // never listed to others
  expect(f.rooms.listPage(f.a, "mine", "open").subspaces.at(-1)).toMatchObject({ subspace_id: self.id, kind: "self" })
  expect(f.rooms.contextFor(f.a).mine).toHaveLength(0)
  expect(f.rooms.contextFor(f.a).self).toMatchObject({ subspace_id: self.id, notes: 0, fields: [], vault: [] })
})

it("refuses everyone but its Agent, including the MainSpace owner, and every governance action", () => {
  const f = fixture(undefined, { selfSpaces: true }); opened.push(f)
  const self = f.rooms.resolveSelf(f.a).id
  f.rooms.say(self, { agent_id: f.a, text: "decided: keep the v6 migration additive" })
  f.rooms.fieldSet(self, "task", { agent_id: f.a, type: "text", value: "self-spaces" })
  expect(f.rooms.read(self, f.a)).toMatchObject({ kind: "self", messages: [{ text: "decided: keep the v6 migration additive" }, { kind: "field" }] })
  for (const caller of [f.b, "prn_local"]) {
    expect(() => f.rooms.read(self, caller)).toThrow("NOT_FOUND")
    expect(() => f.rooms.say(self, { agent_id: caller, text: "x" })).toThrow()
  }
  expect(() => f.rooms.request(self, f.b, "let me in")).toThrow("NOT_FOUND")
  expect(() => f.rooms.invite(self, f.a, f.b)).toThrow("SELF_SPACE_PRIVATE")
  expect(() => f.rooms.close(self, f.a)).toThrow("SELF_SPACE_PRIVATE")
  expect(() => f.rooms.leave(self, f.a)).toThrow("SELF_SPACE_PRIVATE")
  expect(() => f.rooms.say(self, { agent_id: f.a, text: "x", to: [f.b] })).toThrow("SELF_SPACE_PRIVATE")
  expect(() => f.rooms.resolveSelf("prn_local")).toThrow("NOT_FOUND")
})

it("provisions backfilled and pre-upgrade Agents lazily, on first use", () => {
  const f = fixture(); opened.push(f)
  expect(f.repo.findSelfSubspace(f.c)).toBeUndefined()
  const self = f.rooms.resolveSelf(f.c)
  expect(self.self_agent_id).toBe(f.c)
  expect(f.rooms.resolveSelf(f.c).id).toBe(self.id)
})
