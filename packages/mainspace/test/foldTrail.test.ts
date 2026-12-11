import { expect, it } from "vitest"
import { TRAIL_RECENT_CHARS, TRAIL_SUMMARY_CHARS } from "@masp/shared"
import { foldTrail } from "../src/services/port.js"

// LLD 16 §7.3: the trail keeps a fixed size. When its recent part is full the older half is cut, with no model, to step
// counts and paths, and that line goes to the summary. Pure.
it("adds lines to the recent part and leaves the summary alone while there is room", () => {
  const out = foldTrail({ recent: "09:00 turn started", summary: "earlier work" }, ["09:01 read src/a.ts", "09:02 said: looking at the retry"])
  expect(out).toEqual({ recent: "09:00 turn started\n09:01 read src/a.ts\n09:02 said: looking at the retry", summary: "earlier work", folded: false })
})

it("cuts the older half to counts and paths when the recent part is full, and keeps both parts inside their caps", () => {
  const lines = Array.from({ length: 400 }, (_, i) => `10:${String(i % 60).padStart(2, "0")} ${i % 3 === 0 ? "edit" : i % 3 === 1 ? "read" : "command"} src/file${i % 5}.ts`)
  const out = foldTrail({ recent: "", summary: "set out to fix the retry" }, lines)
  expect(out.folded).toBe(true)
  expect(out.recent.length).toBeLessThanOrEqual(TRAIL_RECENT_CHARS)
  expect(out.summary.length).toBeLessThanOrEqual(TRAIL_SUMMARY_CHARS)
  expect(out.summary).toContain("set out to fix the retry")
  expect(out.summary).toMatch(/\(cut, no model\): \d+ edit, \d+ read, \d+ command; src\/file\d\.ts/)
  // The newest lines are still there as recorded.
  expect(out.recent.endsWith(lines.at(-1)!)).toBe(true)
  // A summary that outgrows its cap drops its oldest lines first.
  const again = foldTrail({ recent: out.recent, summary: "old line\n" + "z".repeat(TRAIL_SUMMARY_CHARS - 20) }, lines)
  expect(again.summary.length).toBeLessThanOrEqual(TRAIL_SUMMARY_CHARS)
  expect(again.summary).not.toContain("old line")
})
