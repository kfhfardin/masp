import { expect, it } from "vitest"
import { ownWords } from "../src/services/libraryParse.js"

// ownWords (LLD 17 §8.3): the small context of a section whose author wrote none. The words most its own among the
// sections of its skill, with no model: the same skill always gives the same words.
const SKILL = [
  { title: "Releasing", text: "# Releasing\nHow a release of this package is made." },
  { title: "Before you tag", text: "## Before you tag\n<!-- masp: when.commands [\"git tag v*\"] -->\nCheck the changelog names the version of the release. The changelog is checked again after the tag." },
  { title: "Publishing", text: "## Publishing\nRun the dry run first, then publish the release with provenance. A failed publish is not retried." },
]

it("names a section by what it says and the others do not, its heading first", () => {
  const [, tag, publish] = ownWords(SKILL)
  // A heading's word counts three times; a word every section has counts least.
  expect(tag!.slice(0, 2)).toEqual(["tag", "changelog"])
  expect(publish!.slice(0, 4)).toEqual(["publishing", "run", "publish", "dry"])
  expect(publish).toContain("provenance")
  expect(publish).not.toContain("release")
  // What stands in a mark is not the section's text, and neither is a filler word or a number.
  expect(tag).not.toContain("masp")
  expect(tag).not.toContain("commands")
  expect(ownWords([{ title: "Limits", text: "## Limits\nAt most 100 of the 2000 are kept." }])[0]).toEqual(["limits", "most", "kept"])
})

it("gives at most the asked number of words, the same every time, and words that count the same in the order said", () => {
  expect(ownWords(SKILL, 3).map((words) => words.length)).toEqual([3, 3, 3])
  expect(ownWords(SKILL)).toEqual(ownWords(SKILL))
  expect(ownWords([{ title: "", text: "zebra apple mango" }])[0]).toEqual(["zebra", "apple", "mango"])
  expect(ownWords([{ title: "", text: "" }])).toEqual([[]])
  expect(ownWords([])).toEqual([])
})
