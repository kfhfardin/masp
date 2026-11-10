import { expect, it } from "vitest"
import { fixture } from "./subspace-fixture.js"

it("validates shared fields and records changes while observers cannot edit them", () => {
  const f = fixture()
  try {
    const id = f.open()
    expect(f.rooms.fieldSet(id, "status", { agent_id: f.b, type: "text", value: "draft" }).value).toBe("draft")
    f.rooms.fieldSet(id, "status", { agent_id: f.b, type: "text", value: "ready" })
    expect(f.rooms.read(id, f.a).fields).toHaveLength(1)
    for (const [type, value] of [["number", Infinity], ["bool", "true"], ["agent", f.c], ["url", "javascript:alert(1)"], ["url", "https:///"]] as const) {
      expect(() => f.rooms.fieldSet(id, "bad", { agent_id: f.a, type, value })).toThrow("TYPE")
    }
    expect(() => f.rooms.fieldSet(id, "large", { agent_id: f.a, type: "json", value: "漢".repeat(3000) })).toThrow("TYPE")
    expect(() => f.rooms.fieldSet(id, "status", { agent_id: "prn_local", type: "text", value: "changed" })).toThrow()
    expect(f.rooms.read(id, f.a, 0).messages.filter(m => m.kind === "field")).toHaveLength(2)
    f.rooms.fieldSet(id, "attempt", { agent_id: f.a, type: "number", value: 1, idempotency_key: "field-write" })
    f.rooms.fieldSet(id, "attempt", { agent_id: f.a, type: "number", value: 1, idempotency_key: "field-write" })
    expect(f.rooms.read(id, f.a, 0).messages.filter(m => m.text === "attempt = 1")).toHaveLength(1)
  } finally { f.repo.close() }
})
