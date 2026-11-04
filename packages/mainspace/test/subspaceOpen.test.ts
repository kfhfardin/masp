import { afterEach, expect, it } from "vitest"
import { fixture } from "./subspace-fixture.js"

const opened: ReturnType<typeof fixture>[] = []
afterEach(() => { for (const f of opened.splice(0)) f.repo.close() })

it("opens idempotently, separates public existence from content, and rolls back invalid initial fields", () => {
  const f = fixture(); opened.push(f)
  const req = { agent_id: f.a, purpose: "Review", members: [f.b, f.b], idempotency_key: "open-1" }
  const first = f.rooms.open(req)
  // The owner and the first invitee are added in the same millisecond, so their order is by random id: compare as a set.
  expect(first.subspace.members.map(m => m.id).sort()).toEqual([f.a, f.b].sort())   // no implicit owner observer (LLD 09 §15)
  expect(f.rooms.open(req)).toMatchObject({ created: false, subspace: { subspace_id: first.subspace.subspace_id } })
  expect(f.dispatch.pending({ agent_id: f.b })).toHaveLength(1)
  const existence = f.rooms.list(f.c, "all", "open")[0]!
  expect(existence.relation).toBe("none")
  expect(existence).not.toHaveProperty("messages")
  expect(() => f.rooms.read(existence.subspace_id, f.c)).toThrow("NOT_MEMBER")
  f.rooms.say(first.subspace.subspace_id, { agent_id: f.a, text: "private plan" })
  const owner = f.rooms.read(first.subspace.subspace_id, "prn_local")
  expect(owner).toMatchObject({ content_private: true, messages: [], fields: [], secrets: [], shared_files: [] })
  expect(() => f.rooms.say(first.subspace.subspace_id, { agent_id: "prn_local", text: "hi" })).toThrow("CONTENT_PRIVATE")
  expect(() => f.rooms.open({ ...req, idempotency_key: "bad", fields: { broken: { type: "number", value: "bad" } } })).toThrow("TYPE")
  expect(f.rooms.list(f.a, "all", "all")).toHaveLength(1)
  expect(f.events().filter(e => e.type === "subspace.opened")).toHaveLength(1)
})

it("does not let an explicit Principal reference become a member", () => {
  const f = fixture(); opened.push(f)
  expect(() => f.rooms.open({ agent_id: f.a, purpose: "Review", members: ["prn_local"] })).toThrow("MEMBER_UNKNOWN")
  expect(f.rooms.list(f.a, "all", "all")).toHaveLength(0)
})
