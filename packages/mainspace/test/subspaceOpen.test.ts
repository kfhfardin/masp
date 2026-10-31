import { afterEach, expect, it } from "vitest"
import { fixture } from "./subspace-fixture.js"

const opened: ReturnType<typeof fixture>[] = []
afterEach(() => { for (const f of opened.splice(0)) f.repo.close() })

it("opens idempotently, separates public existence from content, and rolls back invalid initial fields", () => {
  const f = fixture(); opened.push(f)
  const req = { agent_id: f.a, purpose: "Review", members: [f.b, f.b], idempotency_key: "open-1" }
  const first = f.rooms.open(req)
  expect(first.subspace.members).toHaveLength(3)
  expect(f.rooms.open(req)).toMatchObject({ created: false, subspace: { subspace_id: first.subspace.subspace_id } })
  expect(f.dispatch.pending({ agent_id: f.b })).toHaveLength(1)
  const existence = f.rooms.list(f.c, "all", "open")[0]!
  expect(existence.relation).toBe("none")
  expect(existence).not.toHaveProperty("messages")
  expect(() => f.rooms.read(existence.subspace_id, f.c)).toThrow("NOT_MEMBER")
  expect(() => f.rooms.open({ ...req, idempotency_key: "bad", fields: { broken: { type: "number", value: "bad" } } })).toThrow("TYPE")
  expect(f.rooms.list(f.a, "all", "all")).toHaveLength(1)
  expect(f.events().filter(e => e.type === "subspace.opened")).toHaveLength(1)
})

it("does not let an explicit Principal reference replace the automatic observer", () => {
  const f = fixture(); opened.push(f)
  expect(() => f.rooms.open({ agent_id: f.a, purpose: "Review", members: ["prn_local"] })).toThrow("MEMBER_UNKNOWN")
  expect(f.rooms.list(f.a, "all", "all")).toHaveLength(0)
})
