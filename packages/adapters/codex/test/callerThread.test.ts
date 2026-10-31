import { describe, it, expect } from "vitest"
import { callerThread, VERSION } from "../src/identity.js"

const root = "01900000-0000-7000-8000-000000000001", child = "01900000-0000-7000-8000-000000000002"
const meta = { threadId: child, callId: "call", "x-codex-turn-metadata": { session_id: root, thread_id: child, turn_id: "turn", codex_version: VERSION } }
describe("callerThread", () => {
  it("binds the concrete child despite the shared session tree", () => { expect(callerThread(meta)).toBe(child) })
  it.each([undefined, {}, { threadId: child }, { ...meta, threadId: root }, { ...meta, callId: "" }, { ...meta, "x-codex-turn-metadata": { ...meta["x-codex-turn-metadata"], codex_version: "0.100.0" } }])("rejects incomplete, conflicting or unverified native metadata", value => {
    expect(() => callerThread(value)).toThrow("CODEX_IDENTITY_UNSUPPORTED")
  })
})
