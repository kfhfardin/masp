import { expect, it, vi } from "vitest"
import { fixture } from "./subspace-fixture.js"

it("encrypts with room/name binding, restricts take, and never lists plaintext or grants a second take", () => {
  const f = fixture()
  try {
    const id = f.open(), value = "private-value-that-must-not-leak"
    f.rooms.secretPut(id, { agent_id: f.a, name: "token", value, for: f.b })
    expect(() => f.rooms.secretTake(id, "token", f.a)).toThrow("NOT_FOR_YOU")
    expect(() => f.rooms.secretTake(id, "token", "prn_local")).toThrow()
    expect(() => f.rooms.secretTake(id, "token", f.c)).toThrow("NOT_MEMBER")
    expect(JSON.stringify([f.rooms.read(id, f.a), f.rooms.contextFor(f.b), f.events(), f.dispatch.pending({ agent_id: f.b })])).not.toContain(value)
    expect(f.rooms.secretTake(id, "token", f.b)).toEqual({ name: "token", value })
    expect(() => f.rooms.secretTake(id, "token", f.b)).toThrow("TAKEN")
    f.rooms.secretPut(id, { agent_id: f.a, name: "token", value: "replacement", for: f.b })
    expect(f.rooms.secretTake(id, "token", f.b).value).toBe("replacement")
    const ciphertext = f.key.encrypt(id, "token", value)
    expect(() => f.key.decrypt(id, "other", ciphertext)).toThrow()
    expect(() => f.key.decrypt("other", "token", ciphertext)).toThrow()
    f.rooms.secretPut(id, { agent_id: f.a, name: "shared", value, for: "*" })
    expect(f.rooms.secretTake(id, "shared", f.b).value).toBe(value)
    expect(() => f.rooms.secretTake(id, "shared", f.a)).toThrow("TAKEN")
    const put = { agent_id: f.a, name: "retry", value, for: f.b, idempotency_key: "secret-write" }
    const original = f.rooms.secretPut(id, put)
    expect(f.rooms.secretPut(id, put).secret_id).toBe(original.secret_id)
    expect(f.repo.listSecrets(id).filter(s => s.name === "retry")).toHaveLength(1)
  } finally { f.repo.close() }
})

it("rolls back a failed decryption and enforces the secret limit in UTF-8 bytes", () => {
  const f = fixture()
  try {
    const id = f.open()
    expect(() => f.rooms.secretPut(id, { agent_id: f.a, name: "big", value: "漢".repeat(3000), for: f.b })).toThrow("VALIDATION")
    const s = f.rooms.secretPut(id, { agent_id: f.a, name: "test", value: "synthetic-test-value", for: f.b })
    const decrypt = vi.spyOn(f.key, "decrypt").mockImplementationOnce(() => { throw new Error("corrupt ciphertext") })
    expect(() => f.rooms.secretTake(id, "test", f.b)).toThrow("corrupt ciphertext")
    expect(f.repo.listSecrets(id).find(x => x.id === s.secret_id)!.taken_at).toBeNull()
    expect(f.events().filter(e => e.type === "subspace.secret_taken")).toHaveLength(0)
    decrypt.mockRestore()
    expect(f.rooms.secretTake(id, "test", f.b).value).toBe("synthetic-test-value")
  } finally { f.repo.close() }
})

it("keeps a self-space vault secret revealable after a take, retires it only when a newer value replaces it, and files a room secret with keep", () => {
  const f = fixture(undefined, { selfSpaces: true })
  try {
    const self = f.rooms.resolveSelf(f.b).id, value = "vault-value"
    expect(f.rooms.secretPut(self, { agent_id: f.b, name: "api_key", value, for: "*" })).toMatchObject({ state: "stored", for: f.b })
    expect(f.rooms.secretTake(self, "api_key", f.b)).toEqual({ name: "api_key", value })
    expect(f.rooms.secretTake(self, "api_key", f.b)).toEqual({ name: "api_key", value })   // revealed again, never consumed
    f.rooms.secretPut(self, { agent_id: f.b, name: "api_key", value: "rotated", for: "*" })
    expect(f.rooms.secretTake(self, "api_key", f.b).value).toBe("rotated")
    expect(f.repo.listSecrets(self).map(s => s.retired_at === null)).toEqual([false, true])
    expect(() => f.rooms.secretTake(self, "missing", f.b)).toThrow("NOT_FOUND")
    expect(() => f.rooms.secretTake(self, "api_key", f.a)).toThrow("NOT_FOUND")

    const room = f.open()
    f.rooms.secretPut(room, { agent_id: f.a, name: "handoff", value: "room-value", for: f.b })
    expect(f.rooms.secretTake(room, "handoff", f.b, true)).toEqual({ name: "handoff", value: "room-value", kept: true })
    expect(f.rooms.secretTake(self, "handoff", f.b).value).toBe("room-value")
    expect(f.events().map(e => e.type)).toEqual(expect.arrayContaining(["subspace.secret_revealed", "subspace.secret_retired", "subspace.secret_kept"]))
    expect(JSON.stringify(f.events())).not.toContain("room-value")
  } finally { f.repo.close() }
})
