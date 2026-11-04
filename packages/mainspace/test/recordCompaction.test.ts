import { afterEach, expect, it } from "vitest"
import { fixture } from "./subspace-fixture.js"
import { renderRecovery } from "../src/services/subspace.js"

const opened: ReturnType<typeof fixture>[] = []
afterEach(() => { for (const f of opened.splice(0)) f.repo.close() })

it("after a compaction, carries the recovery digest in the Agent's next context exactly once", () => {
  const f = fixture(undefined, { selfSpaces: true }); opened.push(f)
  const self = f.rooms.resolveSelf(f.a).id, value = "vault-value-that-must-not-leak"
  f.rooms.fieldSet(self, "next_steps", { agent_id: f.a, type: "text", value: "write LLD 09 tests" })
  for (const n of [1, 2, 3]) f.rooms.say(self, { agent_id: f.a, text: `note ${n}` })
  f.rooms.secretPut(self, { agent_id: f.a, name: "github_pat", value, for: "*" })

  expect(f.rooms.contextFor(f.a).self).toEqual({ subspace_id: self, notes: 3, fields: ["next_steps"], vault: ["github_pat"] })
  f.rooms.recordCompaction(f.a, "claude-code")
  f.rooms.recordCompaction(f.a, "claude-code")                                  // one pending marker at a time
  const first = f.rooms.contextFor(f.a).self!
  expect(first.recovery).toContain("your own notes from before compaction")
  expect(first.recovery).toContain("next_steps = write LLD 09 tests")
  expect(first.recovery!.indexOf("note 3")).toBeLessThan(first.recovery!.indexOf("note 1"))
  expect(first.recovery).toContain("github_pat")
  expect(JSON.stringify([first, f.events()])).not.toContain(value)
  // Reading offers the digest; only the receipt marks it delivered, once, for the right compaction.
  expect(f.rooms.contextFor(f.a).self!.recovery).toBe(first.recovery)
  expect(f.events().some(e => e.type === "agent.recovery_delivered")).toBe(false)
  expect(f.rooms.recoveryDelivered(f.a, first.recovery_id! + 1)).toBe(false)
  expect(f.rooms.recoveryDelivered(f.b, first.recovery_id!)).toBe(false)
  expect(f.rooms.recoveryDelivered(f.a, first.recovery_id!)).toBe(true)
  expect(f.rooms.recoveryDelivered(f.a, first.recovery_id!)).toBe(false)
  expect(f.rooms.contextFor(f.a).self!.recovery).toBeUndefined()
  expect(f.rooms.contextFor(f.b).self!.recovery).toBeUndefined()                // markers are per Agent
  expect(f.events().map(e => e.type).filter(t => t.startsWith("agent.comp") || t === "agent.recovery_delivered")).toEqual(["agent.compacted", "agent.recovery_delivered"])
})

it("bounds the digest and points to the full read", () => {
  const long = renderRecovery([], Array.from({ length: 50 }, (_, i) => `#${i} ` + "x".repeat(200)), [], 1000)
  expect(long.length).toBeLessThanOrEqual(1000)
  expect(long).toContain('masp_subspace_read {subspace_id: "self"}')
  expect(renderRecovery([], [], [], 1000)).toContain("Your private memory is empty.")
})

it("counts every note but carries only the newest few, newest first, ignoring field and system messages", () => {
  const f = fixture(undefined, { selfSpaces: true }); opened.push(f)
  const self = f.rooms.resolveSelf(f.a).id
  for (let n = 1; n <= 12; n++) f.rooms.say(self, { agent_id: f.a, text: `note ${n}` })
  f.rooms.fieldSet(self, "state", { agent_id: f.a, type: "text", value: "mid-task" })
  expect(f.rooms.contextFor(f.a).self!.notes).toBe(12)
  f.rooms.recordCompaction(f.a, "codex")
  const recovery = f.rooms.contextFor(f.a).self!.recovery!
  expect(recovery).toContain("note 12")
  expect(recovery).toContain("note 8")
  expect(recovery).not.toContain("note 7")
  expect(recovery.indexOf("note 12")).toBeLessThan(recovery.indexOf("note 8"))
})
