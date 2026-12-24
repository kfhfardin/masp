import { expect, it } from "vitest"
import { normalizeText, parseRuleFile, parseSkillFile, splitFrontMatter } from "../src/services/libraryParse.js"

const rule = ["---", "title: The owner authorizes every release", "when:", "  commands: [\"npm publish*\", \"git tag v*\"]", "  tasks: [release]", "enforce: once", "verify: The owner said yes in this session.", "---",
  "Every release needs the owner's separate authorization. See `skill:release/npm/before-you-tag`.", ""].join("\r\n")

it("reads a rule file: its fields, its text and what it cites", () => {
  const r = parseRuleFile(`﻿${rule}`)
  expect(r).toMatchObject({ ok: true, value: {
    meta: { title: "The owner authorizes every release", when: { commands: ["npm publish*", "git tag v*"], tasks: ["release"] }, enforce: "once" },
    body: "Every release needs the owner's separate authorization. See `skill:release/npm/before-you-tag`.",
    cites: [{ kind: "skill", path: "release/npm/before-you-tag", line: 1 }],
  } })
})

it("refuses a file with no case, no text, only placeholders, or front matter that does not close or parse", () => {
  const reason = (text: string) => { const r = parseRuleFile(text); return r.ok ? "" : r.reason }
  expect(reason("Just text, no front matter.")).toContain("title")
  expect(reason("---\ntitle: x\n---\nText.")).toContain("`when` is required")
  expect(reason("---\ntitle: x\nwhen: always\n---\n\n<!-- write the rule here -->\n")).toContain("empty")
  expect(reason("---\ntitle: x\nwhen: always\nText.")).toContain("not closed")
  expect(reason("---\ntitle: [x\n---\nText.")).toContain("does not parse")
  expect(reason("---\n- a\n- b\n---\nText.")).toContain("not a set of fields")
})

it("gives one text for one content whatever the line ends and trailing spaces", () => {
  expect(normalizeText("﻿a  \r\nb\t\r\n\r\n")).toBe("a\nb")
  expect(splitFrontMatter("no front matter")).toEqual({ ok: true, value: { meta: {}, body: "no front matter" } })
})

it("reads a skill file as a host does, with MASP's own fields beside the host's", () => {
  const skill = ["---", "name: release-npm", "description: How a release is cut. Use before tagging.", "masp:", "  path: release/npm", "  when:", "    tasks: [release]", "  update: [\"rule:skills/check-before-change\"]", "---",
    "# Release to npm", "", "## Before you tag", "Ask the owner."].join("\n")
  const r = parseSkillFile(skill)
  expect(r).toMatchObject({ ok: true, value: { name: "release-npm", masp: { path: "release/npm", when: { tasks: ["release"] }, update: ["rule:skills/check-before-change"] } } })
  expect(r.ok && r.value.sections.map((s) => s.path)).toEqual(["before-you-tag"])
  const reason = (text: string) => { const x = parseSkillFile(text); return x.ok ? "" : x.reason }
  expect(reason("# No front matter")).toContain("`name` is missing")
  expect(reason("---\nname: Release NPM\ndescription: d\n---\nText.")).toContain("`name` is missing or is not")
  expect(reason("---\nname: a\n---\nText.")).toContain("`description` is missing")
  expect(reason("---\nname: a\ndescription: d\nmasp:\n  level: must\n---\nText.")).toContain("masp:")
  expect(reason("---\nname: a\ndescription: d\n---\n")).toContain("empty")
  expect(reason(`---\nname: a\ndescription: d\n---\n${"x".repeat(200_001)}`)).toContain("at most 200000")
})
