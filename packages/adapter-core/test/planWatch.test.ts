import { expect, it } from "vitest"
import { planWatch, type WatchedFolders } from "../src/library.js"

// LLD 17 §4.4 and §9.5: folders are catalogued once they have been quiet for two seconds, and only when they are not as
// they were when last catalogued.
it("waits for two quiet seconds, sends once, and starts over when the folders change again", () => {
  // Seen for the first time: catalogued once, after the same wait.
  let at = planWatch(undefined, "a", 1_000)
  expect(at).toEqual({ next: { stamp: "a", since: 1_000 }, send: false })
  expect(planWatch(at.next, "a", 2_900).send).toBe(false)
  expect(planWatch(at.next, "a", 3_000).send).toBe(true)

  // Sent: nothing more while they stay as they are.
  const sent: WatchedFolders = { ...at.next, sent: "a" }
  expect(planWatch(sent, "a", 60_000)).toEqual({ next: sent, send: false })

  // A file is written: the wait starts at that moment, and again at each further change.
  at = planWatch(sent, "b", 61_000)
  expect(at).toEqual({ next: { stamp: "b", since: 61_000, sent: "a" }, send: false })
  at = planWatch(at.next, "c", 62_500)
  expect(at.next.since).toBe(62_500)
  expect(planWatch(at.next, "c", 64_000).send).toBe(false)
  expect(planWatch(at.next, "c", 64_500).send).toBe(true)

  // Changed and changed back before it was sent: as last catalogued, so nothing is sent.
  at = planWatch(sent, "b", 70_000)
  at = planWatch(at.next, "a", 70_500)
  expect(planWatch(at.next, "a", 80_000).send).toBe(false)
})
