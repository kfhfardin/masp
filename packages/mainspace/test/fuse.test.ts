import { expect, it } from "vitest"
import { fuse } from "../src/services/libraryFind.js"

// LLD 17 §8.2: the two channels of search are fused by reciprocal rank fusion (k = 60), deterministically.
const list = (...paths: string[]) => paths.map((path) => ({ path }))

it("ranks by the sum of 1 / (60 + rank) over the lists, and equal sums by path, the same every time", () => {
  expect(fuse([])).toEqual([])
  // One list alone keeps its order.
  expect(fuse([list("b", "a", "c")]).map((f) => f.path)).toEqual(["b", "a", "c"])
  // First in both leads; an entry both lists hold stands before one only one holds.
  const both = fuse([list("words-first", "shared", "only-words"), list("meaning-first", "shared", "words-first")])
  expect(both.map((f) => f.path)).toEqual(["words-first", "shared", "meaning-first", "only-words"])
  expect(both[0]!.fused).toBeCloseTo(1 / 61 + 1 / 63, 12)
  expect(both[1]!.fused).toBeCloseTo(2 / 62, 12)
  expect(both[2]!.fused).toBeCloseTo(1 / 61, 12)
  // A tie stands in the order of the paths, whichever list came first.
  expect(fuse([list("b", "a"), list("a", "b")]).map((f) => f.path)).toEqual(["a", "b"])
  expect(fuse([list("a", "b"), list("b", "a")]).map((f) => f.path)).toEqual(["a", "b"])
  // What an entry carries comes with it.
  expect(fuse([[{ path: "a", summary: "About a." }]])).toEqual([{ path: "a", summary: "About a.", fused: 1 / 61 }])
})
