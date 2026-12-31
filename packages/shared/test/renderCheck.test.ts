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

it("renders what a new context is told: the rules for everything, how many more there are, and the skill index", async () => {
  const { renderRegistryStart, ruleWriteLine, skillNotCurrentLine } = await import("../src/registry.js")
  expect(renderRegistryStart({ rules: [{ path: "rules/secrets/never-in-messages", title: "No credentials\nin messages", text: "Never put a credential\nin a message." }], more_rules: 312, skills: 5012, ideas: ["cloud", "data", "release", "testing", "web"], more_ideas: 9, lines: [{ path: "skills/release/npm", line: "How a MASP release is cut and published." }], more_lines: 2 })).toEqual([
    "Rules that apply to everything you do here (MASP rules, set by this MainSpace's owner):",
    "- rules/secrets/never-in-messages (No credentials in messages): Never put a credential in a message.",
    '312 more rules apply to specific cases. MASP gives you each one when its case comes up. At the start of each new task: masp_tool_find {task: "<the task in one sentence>", keywords: [<words its skills would hold>]}',
    'skills: 5,012 under cloud, data, release, testing, web and 9 more. List: masp_tool_find {path: "skills"}',
    'skill release/npm: How a MASP release is cut and published. Read: masp_tool_find {path: "skills/release/npm"}',
    '2 more required skills: masp_tool_find {path: "skills"}',
  ])
  // An empty registry adds nothing, and one rule is counted in the singular.
  expect(renderRegistryStart({ rules: [], more_rules: 0, skills: 0, ideas: [], more_ideas: 0, lines: [], more_lines: 0 })).toEqual([])
  expect(renderRegistryStart({ rules: [], more_rules: 1, skills: 0, ideas: [], more_ideas: 0, lines: [], more_lines: 0 })[0]).toMatch(/^1 more rule applies to specific cases/)
  expect(ruleWriteLine("rules/release/no-retag")).toContain("masp rule confirm rules/release/no-retag")
  expect(skillNotCurrentLine("skills/release/npm", "it drops a rule")).toBe("[MASP] Your change to skills/release/npm was not made current: it drops a rule. The earlier revision stays in force. Fix the file and write it again; if the change is meant to loosen the skill, ask your user first and on a yes run: masp skill confirm skills/release/npm")
})

it("words a conflict of equal standing: ask your user, or wait for the agent that is asking", async () => {
  const { conflictLine } = await import("../src/registry.js")
  expect(conflictLine("rules", "rules/tools/use-npm", "rules/tools/use-pnpm", null)).toBe('[MASP] rules/tools/use-npm and rules/tools/use-pnpm may conflict. If they do for what you are about to do, do not choose: ask your user which holds, then write the answer as a rule in .agents/rules/settled/ with "settles: [rules/tools/use-npm, rules/tools/use-pnpm]".')
  expect(conflictLine("skills", "skills/a", "skills/b", null)).toBe("[MASP] skills/a and skills/b may conflict. If they do for what you are about to do, do not choose: ask your user which holds, then change the skills to say so.")
  expect(conflictLine("rules", "rules/a", "rules/b", "@claude-1234")).toBe("[MASP] rules/a and rules/b may conflict. @claude-1234 is asking its user about this; until it is settled, do what both allow.")
})
