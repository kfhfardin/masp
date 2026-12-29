import { expect, it } from "vitest"
import { confidentSkills } from "../src/services/libraryFind.js"

// confidentSkills (LLD 17 §7.8): the leading group of skills a task's answer serves whole.
const lead = (n: number) => (last: number, next: number | undefined) => next === undefined || last >= next * n

it("takes the fewest skills the next one is clearly behind, at most the limit", () => {
  expect(confidentSkills([{ id: "a", score: 10 }, { id: "b", score: 5 }], lead(1.2), 2)).toEqual(["a"])
  expect(confidentSkills([{ id: "a", score: 10 }, { id: "b", score: 9.5 }, { id: "c", score: 3 }], lead(1.2), 2)).toEqual(["a", "b"])
  expect(confidentSkills([{ id: "a", score: 10 }], lead(1.2), 2)).toEqual(["a"])
})

it("serves none when no group within the limit leads, or when nothing was found", () => {
  expect(confidentSkills([{ id: "a", score: 10 }, { id: "b", score: 9.9 }, { id: "c", score: 9.8 }], lead(1.2), 2)).toEqual([])
  expect(confidentSkills([], lead(1.2), 2)).toEqual([])
})
