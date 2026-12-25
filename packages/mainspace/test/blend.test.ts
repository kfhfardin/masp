import { expect, it } from "vitest"
import { blend } from "../src/services/libraryFind.js"
import { queryWords } from "../src/services/libraryParse.js"
import { mean } from "../src/services/libraryEmbed.js"

// LLD 17 §8.2: the two channels of search in one order, by their scores on one scale and with equal weight.
const hit = (path: string, score: number) => ({ path, score })

it("blend: brings both channels to one scale, adds them equally, and stands equal sums in the order of their paths", () => {
  expect(blend([], [])).toEqual([])
  // One channel alone keeps its order, on its own scale.
  expect(blend([hit("b", 10), hit("a", 5)], []).map((f) => [f.path, f.blended])).toEqual([["b", 0.5], ["a", 0.25]])
  expect(blend([], [hit("x", 1), hit("y", 0.75), hit("z", 0.5)]).map((f) => [f.path, f.blended])).toEqual([["x", 0.5], ["y", 0.25], ["z", 0]])
  // First in both leads; an entry both channels hold stands before one only one holds at the same place.
  const both = blend([hit("words-first", 12), hit("shared", 9), hit("only-words", 3)], [hit("meaning-first", 0.7), hit("shared", 0.6), hit("words-first", 0.3)])
  expect(both.map((f) => f.path)).toEqual(["shared", "meaning-first", "words-first", "only-words"])
  expect(both[0]!.blended).toBeCloseTo(0.5 * (9 / 12) + 0.5 * ((0.6 - 0.3) / (0.7 - 0.3)), 12)
  // The first of each channel alone is worth one half: equal, so they stand by path.
  expect(both[1]!.blended).toBeCloseTo(0.5, 12)
  expect(both[2]!.blended).toBeCloseTo(0.5, 12)
  // A tie stands in the order of the paths, whichever channel named which.
  expect(blend([hit("b", 4)], [hit("a", 0.9)]).map((f) => f.path)).toEqual(["a", "b"])
  expect(blend([hit("a", 4)], [hit("b", 0.9)]).map((f) => f.path)).toEqual(["a", "b"])
  // What an entry carries comes with it.
  expect(blend([{ path: "a", score: 2, summary: "About a." }], [])).toEqual([{ path: "a", score: 2, summary: "About a.", blended: 0.5 }])
})

it("queryWords: the sentence's words without the ones every text has, then the words of the caller's keywords", () => {
  expect(queryWords("How do I roll the attached volume back to how it was?")).toEqual(["roll", "attached", "volume", "back"])
  expect(queryWords("the of and")).toEqual([])
  expect(queryWords("roll the volume back", ["disk snapshot", "Restore", "volume", "persistent storage"])).toEqual(["roll", "volume", "back", "disk", "snapshot", "restore", "persistent", "storage"])
  // A long sentence keeps its first twelve words, and the keywords still count, up to forty words in all.
  const long = Array.from({ length: 20 }, (_, i) => `word${i}`).join(" ")
  expect(queryWords(long, ["extra"])).toEqual([...Array.from({ length: 12 }, (_, i) => `word${i}`), "extra"])
  expect(queryWords("x1 y2", Array.from({ length: 60 }, (_, i) => `k${i}x`))).toHaveLength(40)
})

it("mean: one unit vector from an entry's short form and its text in context, or the short form alone", () => {
  expect([...mean(new Float32Array([3, 0]))]).toEqual([1, 0])
  const both = mean(new Float32Array([2, 0]), new Float32Array([0, 5]))
  expect(both[0]).toBeCloseTo(Math.SQRT1_2, 6)
  expect(both[1]).toBeCloseTo(Math.SQRT1_2, 6)
  // A context of another size is not mixed in.
  expect([...mean(new Float32Array([0, 2]), new Float32Array([1, 1, 1]))]).toEqual([0, 1])
})
