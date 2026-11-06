import { describe, it, expect } from "vitest"
import { callerThread, VERSION } from "../src/identity.js"

const root = "01900000-0000-7000-8000-000000000001", child = "01900000-0000-7000-8000-000000000002"
const meta = { threadId: child, callId: "call", "x-codex-turn-metadata": { session_id: root, thread_id: child, turn_id: "turn", codex_version: VERSION } }
describe("callerThread", () => {
  it("binds the concrete child despite the shared session tree", () => { expect(callerThread(meta)).toBe(child) })
  it("binds any engine from the supported floor on up to the newest tested major, including a newer one not yet verified", () => {
    for (const codex_version of ["0.165.0-alpha.1.2", "0.166.0-alpha.5.1", "0.170.2", "0.999.0-beta.1"]) expect(callerThread({ ...meta, "x-codex-turn-metadata": { ...meta["x-codex-turn-metadata"], codex_version } })).toBe(child)
  })
  it.each([undefined, {}, { threadId: child }, { ...meta, threadId: root }, { ...meta, callId: "" }, { ...meta, "x-codex-turn-metadata": { ...meta["x-codex-turn-metadata"], codex_version: "0.100.0" } }, { ...meta, "x-codex-turn-metadata": { ...meta["x-codex-turn-metadata"], codex_version: "not a version" } }, { ...meta, "x-codex-turn-metadata": { ...meta["x-codex-turn-metadata"], codex_version: "1.0.0-beta.1" } }, { ...meta, "x-codex-turn-metadata": { ...meta["x-codex-turn-metadata"], codex_version: "2.0.0" } }])("rejects incomplete, conflicting or unverified native metadata, and a newer major than any tested engine", value => {
    expect(() => callerThread(value)).toThrow("CODEX_IDENTITY_UNSUPPORTED")
  })
})
