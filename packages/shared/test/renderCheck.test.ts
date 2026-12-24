import { expect, it } from "vitest"
import { renderCheck, renderVerify, type ActionCheck, type RuleKeyEntry, type SectionKeyEntry } from "../src/registry.js"

const rule = (path: string): RuleKeyEntry => ({ id: path, path, scope: "space", when: "always", enforce: false, verify: null })
const section = (path: string, inject = false): SectionKeyEntry => ({ skill: "skl_1", path, scope: "space", keys: {}, derived: false, required: false, inject })

it("gives a rule as its text, a skill as one line to read, and names what did not fit", () => {
  const check: ActionCheck = { rules: [rule("rules/release/owner-authorizes"), rule("rules/release/no-retag")], rulePaths: ["rules/git/any"], moreRules: 2, sections: [section("skills/release/npm/before-you-tag"), section("skills/release/notes", true)], hold: true }
  expect(renderCheck(check, { "rules/release/owner-authorizes": "Every release needs the owner's authorization.", "skills/release/notes": "## Notes\nWrite them first." })).toBe([
    "[MASP rule] rules/release/owner-authorizes: Every release needs the owner's authorization.",
    "[MASP] More rules apply to this: rules/release/no-retag, rules/git/any and 2 more. Read one: masp_tool_find {path: \"rules/release/no-retag\"}",
    "[MASP skill] skills/release/npm/before-you-tag applies to this action. Read it first: masp_tool_find {path: \"skills/release/npm/before-you-tag\"}",
    "[MASP skill] skills/release/notes:\n## Notes\nWrite them first.",
  ].join("\n"))
})

it("says nothing when nothing applies, and points to an injected section whose text did not arrive", () => {
  expect(renderCheck({ rules: [], rulePaths: [], moreRules: 0, sections: [], hold: false }, {})).toBe("")
  expect(renderCheck({ rules: [], rulePaths: [], moreRules: 0, sections: [section("skills/a/b", true)], hold: false }, {})).toBe("[MASP skill] skills/a/b applies to this action. Read it first: masp_tool_find {path: \"skills/a/b\"}")
})

it("lists what to verify before a turn ends", () => {
  expect(renderVerify({ verify: [], more: [] })).toBe("")
  expect(renderVerify({ verify: [{ path: "rules/testing/check-passes", verify: "npm run check passes." }], more: ["rules/a", "rules/b"] })).toBe(
    "[MASP] Before you finish, verify: rules/testing/check-passes: npm run check passes.\n[MASP] Also verify: rules/a, rules/b. Read one: masp_tool_find {path: \"rules/a\"}")
})
