import { expect, it } from "vitest"
import { findCitations } from "../src/registry.js"

it("finds a rule, a skill, a section and a file of the same skill, with the line of each", () => {
  const body = [
    "# Release to npm",
    "This follows `rule:release/owner-authorizes` and `skill:release/npm/before-you-tag`.",
    "See [the release rule](masp:rule/release/no-retag) and [constructs](references/constructs.md#props).",
    "Also [here](./notes/setup.md).",
  ].join("\n")
  expect(findCitations(body)).toEqual([
    { kind: "rule", path: "release/owner-authorizes", line: 2 },
    { kind: "skill", path: "release/npm/before-you-tag", line: 2 },
    { kind: "rule", path: "release/no-retag", line: 3 },
    { kind: "file", path: "references/constructs.md", line: 3 },
    { kind: "file", path: "notes/setup.md", line: 4 },
  ])
})

it("takes nothing from a fenced code block, and resumes after it closes", () => {
  const body = ["before `rule:a/one`", "```sh", "echo `rule:a/two` [x](b.md)", "```", "~~~~", "```", "`skill:a/three`", "~~~~", "after `skill:a/four`"].join("\r\n")
  expect(findCitations(body).map((c) => c.path)).toEqual(["a/one", "a/four"])
})

it("leaves web links, absolute paths, non-Markdown files and code spans that are not citations", () => {
  const body = "[a](https://example.com/x.md) [b](/etc/x.md) [c](image.png) `rules/a/b` `rule: a/b` `[d](e.md)` [f](mailto:x.md)"
  expect(findCitations(body)).toEqual([])
})
