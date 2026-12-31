import { expect, it } from "vitest"
import { cutSections } from "../src/services/libraryParse.js"

const cut = (markdown: string) => { const r = cutSections(markdown); if (!r.ok) throw new Error(r.reason); return r.value }

it("names each section by the headings above it, with the title's own text as the section \"\"", () => {
  const sections = cut([
    "# Release to npm", "Cut a release in three steps. Then publish.", "",
    "## Before you tag", "<!-- masp: when.commands [\"git tag v*\"]; required -->", "This follows `rule:release/owner-authorizes`.", "",
    "## Publishing", "Run the dry run first.", "### Dry run", "```sh", "# not a heading", "npm publish --dry-run", "```", "",
    "## Publishing", "A second one.",
  ].join("\n"))
  expect(sections.map((s) => [s.path, s.title, s.level])).toEqual([
    ["", "Release to npm", 1], ["before-you-tag", "Before you tag", 2], ["publishing", "Publishing", 2], ["publishing/dry-run", "Dry run", 3], ["publishing-2", "Publishing", 2],
  ])
  // A section's small context is its author's to write; with none it is empty here, until the skill's sections are known.
  expect(sections.map((s) => s.summary)).toEqual(["", "", "", "", ""])
  expect(sections[0]!.first).toBe("Cut a release in three steps.")
  expect(sections[1]).toMatchObject({ keys: { commands: ["git tag v*"] }, required: true, inject: false, cites: [{ kind: "rule", path: "release/owner-authorizes", line: 3 }], derived: { commands: [] } })
  expect(sections[3]!.text).toContain("# not a heading")
  expect(sections[3]!.derived.commands).toEqual(["npm publish*"])
})

it("keeps text that stands before any heading, and a file with no top title", () => {
  expect(cut("Just a note.\n\n## One\nText.").map((s) => s.path)).toEqual(["", "one"])
  expect(cut("## One\nText.\n## Two\nMore.").map((s) => s.path)).toEqual(["one", "two"])
  expect(cut("# Title\n\n## Only\nText.").map((s) => s.path)).toEqual(["only"])
})

it("cuts an over-long section between paragraphs into parts that keep its name, and never inside a code block", () => {
  const paragraph = `${"word ".repeat(300).trim()}.`
  const block = ["```sh", ...Array.from({ length: 40 }, (_, i) => `echo ${i}`), "", "echo after-a-blank-line", "```"].join("\n")
  const sections = cut(["# T", "## Long", ...Array.from({ length: 8 }, () => `${paragraph}\n`), block, "", paragraph].join("\n"))
  expect(sections.map((s) => s.path)).toEqual(["long", "long~2", "long~3"])
  for (const s of sections) expect(s.tokens).toBeLessThanOrEqual(1500 * 1.3)
  const fences = sections.map((s) => (s.text.match(/```/g) ?? []).length)
  expect(fences.every((n) => n % 2 === 0)).toBe(true)
  expect(sections[1]!.title).toBe("Long (2)")
})

it("refuses a section mark it does not understand, an invalid key and an inject with nothing to match", () => {
  const reason = (mark: string) => { const r = cutSections(`# T\n## S\n<!-- masp: ${mark} -->\nText.`); return r.ok ? "" : r.reason }
  expect(reason("always")).toContain("not understood")
  expect(reason("when.commands [\"*\"]")).toContain("matches everything")
  expect(reason("when.updates [\"skills/**\"]")).toContain("not valid")
  expect(reason("when.words [\"release\"]; inject")).toContain("`inject` needs")
  expect(reason("when.paths [\"docs/**\"]; inject")).toBe("")
})

it("takes the one sentence an author wrote about a section, beside its other marks", () => {
  const sections = cut([
    "# T", "<!-- masp: about \"How this project is released; read it first.\" -->", "Opening.", "",
    "## Tagging", "<!-- masp: when.commands [\"git tag v*\"]; about \"When a release tag is refused; the changelog check.\"; required -->", "Check the changelog.", "",
    "## Plain", "No mark here.",
  ].join("\n"))
  expect(sections.map((s) => s.summary)).toEqual(["How this project is released; read it first.", "When a release tag is refused; the changelog check.", ""])
  expect(sections[1]).toMatchObject({ keys: { commands: ["git tag v*"] }, required: true })
  const reason = (mark: string) => { const r = cutSections(`# T\n## S\n<!-- masp: ${mark} -->\nText.`); return r.ok ? "" : r.reason }
  expect(reason(`about "${"x".repeat(121)}"`)).toContain("at most 120 characters")
  expect(reason("about \"\"")).toContain("at most 120 characters")
  expect(reason("about no quotes")).toContain("not understood")
})
