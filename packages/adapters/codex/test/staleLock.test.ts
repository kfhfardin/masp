import { expect, it } from "vitest"
import { STALE_EMPTY_MS, STALE_HELD_MS, staleLock } from "../src/state.js"

// 2026-11-24: empty lock files, left by hook processes killed between creating the lock and writing their pid, were never
// removed, and every Codex hook failed with CODEX_THREAD_BUSY for five days.
it("treats a lock as stale when its holder ended, when it stayed empty, or when it is older than any holder", () => {
  const alive = () => true, dead = () => false
  expect(staleLock("4242", 1_000, alive)).toBe(false)                     // a live holder keeps it
  expect(staleLock("4242", 1_000, dead)).toBe(true)                       // its process ended
  expect(staleLock("", 1_000, alive)).toBe(false)                         // just created, the pid not yet written
  expect(staleLock("", STALE_EMPTY_MS, alive)).toBe(true)                 // empty and old: its writer died
  expect(staleLock("garbage", STALE_EMPTY_MS, alive)).toBe(true)
  expect(staleLock("4242", STALE_HELD_MS, alive)).toBe(true)              // a reused Windows pid never keeps it forever
})
