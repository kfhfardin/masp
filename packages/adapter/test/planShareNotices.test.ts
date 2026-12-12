import { expect, it } from "vitest"
import { planShareNotices } from "../src/notify/shares.js"

// LLD 15 §8.1: the user is told of each share once; nothing is asked.
const share = (id: string, result = "shared", scope = "all") => ({ id, handle: "@claude-fd6a", action: "share", result, name: "github", scope, created_at: 1 })

it("remembers what was there before the first run without telling, then tells each new one once", () => {
  const first = planShareNotices([share("a")], undefined)
  expect(first).toEqual({ notices: [], seen: ["a"] })
  const next = planShareNotices([share("b", "shared", "host/codex"), share("a")], first.seen)
  expect(next.notices).toEqual([{ id: "b", title: "MASP common tool shared", body: "@claude-fd6a shared the common tool github for codex agents. To undo: masp connector off github" }])
  expect(planShareNotices([share("b"), share("a")], next.seen).notices).toEqual([])
})

it("says what an update and a withdrawal did", () => {
  const { notices } = planShareNotices([share("c", "updated"), share("d", "withdrawn")], [])
  expect(notices.map((n) => n.body)).toEqual([
    "@claude-fd6a updated the common tool github for all agents. To undo: masp connector off github",
    "@claude-fd6a withdrew the common tool github. To undo: masp connector off github",
  ])
})
