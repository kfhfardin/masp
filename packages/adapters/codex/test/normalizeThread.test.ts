import { describe, it, expect } from "vitest"
import { normalizeThread, VERSION } from "../src/identity.js"

const root = "01900000-0000-7000-8000-000000000001", child = "01900000-0000-7000-8000-000000000002"
const store = "01900000-0000-7000-8000-000000000003", other = "01900000-0000-7000-8000-000000000004"
const thread = { id: child, sessionId: root, forkedFromId: root, parentThreadId: null, cwd: "/project", cliVersion: VERSION, createdAt: 1700000000, updatedAt: 1700000001, source: "vscode", modelProvider: "fixture" }
describe("normalizeThread", () => {
  it("keeps a human fork independent and converts native seconds exactly once", () => {
    const result = normalizeThread(store, thread)
    expect(result).toMatchObject({ platform: "codex", host_session_id: `cx:${store}:${child}`, host_created_at: 1700000000000, host_updated_at: 1700000001000, origin: "backfill" })
    expect(result.host_parent_session_id).toBeUndefined()
    expect(normalizeThread(other, thread).host_session_id).not.toBe(result.host_session_id)
  })
  it("uses only a verified immediate parent and rejects a child without one", () => {
    expect(normalizeThread(store, { ...thread, parentThreadId: other }).host_parent_session_id).toBe(`cx:${store}:${other}`)
    expect(normalizeThread(store, { ...thread, source: { subAgent: { thread_spawn: { parent_thread_id: other } } } }).host_parent_session_id).toBe(`cx:${store}:${other}`)
    expect(() => normalizeThread(store, { ...thread, parentThreadId: root, source: { subAgent: { thread_spawn: { parent_thread_id: other } } } })).toThrow("Conflicting native parent")
    expect(() => normalizeThread(store, { ...thread, source: { subAgent: {} } })).toThrow("CODEX_PARENT_UNKNOWN")
  })
})
