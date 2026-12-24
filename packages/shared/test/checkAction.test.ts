import { expect, it } from "vitest"
import { checkAction, checkPrompt, checkTurnEnd, type KeyTable, type RuleKeyEntry, type SectionKeyEntry, type Seen } from "../src/registry.js"

const rule = (path: string, when: RuleKeyEntry["when"], more: Partial<RuleKeyEntry> = {}): RuleKeyEntry => ({ id: path, path: `rules/${path}`, scope: "space", when, enforce: false, verify: null, ...more })
const section = (path: string, keys: SectionKeyEntry["keys"], more: Partial<SectionKeyEntry> = {}): SectionKeyEntry => ({ skill: "skl_1", path: `skills/${path}`, scope: "space", keys, derived: false, required: false, inject: false, ...more })
const seen = (rules: string[] = [], sections: string[] = []): Seen => ({ rules: new Set(rules), sections: new Set(sections) })
const tag = { kind: "command" as const, text: "git tag v0.14.0" }

const table: KeyTable = {
  version: "v1",
  rules: [
    rule("git/any", { commands: ["git *"] }, { scope: "all" }),
    rule("git/tags-are-signed", { commands: ["git tag*"] }),
    rule("release/no-retag", { commands: ["git tag v*"] }, { scope: "all" }),
    rule("release/owner-authorizes", { commands: ["git tag v*"], words: ["release*", "publish"] }, { enforce: true, verify: "The owner said yes in this session." }),
    rule("secrets/never-in-messages", "always"),
    rule("skills/check-before-change", { updates: ["skills/**"] }, { scope: "all", verify: "Each command was run." }),
    rule("release/commands-are-run", { updates: ["skills/release/**"] }),
  ],
  sections: [
    section("release/npm/before-you-tag", { commands: ["git tag v*"], words: ["release"] }, { required: true }),
    section("git/tagging", { commands: ["git tag*"] }, { derived: true, required: true }),
    section("release/notes", { commands: ["git tag v*"] }, { scope: "all" }),
  ],
}

it("hands over what meets the action: the held-back rule first, a space's rule before a rule of every space, the narrower pattern before the broader", () => {
  const check = checkAction(table, tag, seen())
  expect(check.rules.map((r) => r.path)).toEqual(["rules/release/owner-authorizes", "rules/git/tags-are-signed", "rules/release/no-retag"])
  expect(check.rulePaths).toEqual(["rules/git/any"])
  expect(check.sections.map((s) => s.path)).toEqual(["skills/release/npm/before-you-tag", "skills/release/notes"])
  expect(check.hold).toBe(true)
})

it("adds nothing for an action nothing applies to, and nothing twice in one context", () => {
  expect(checkAction(table, { kind: "command", text: "npm test" }, seen())).toEqual({ rules: [], rulePaths: [], moreRules: 0, sections: [], hold: false })
  const again = checkAction(table, tag, seen(["rules/release/owner-authorizes", "rules/git/tags-are-signed", "rules/release/no-retag", "rules/git/any"], ["skills/release/npm/before-you-tag", "skills/release/notes"]))
  expect(again.rules).toEqual([])
  expect(again.sections.map((s) => s.path)).toEqual(["skills/git/tagging"])
  expect(again.hold).toBe(false)
})

it("always holds a write to a skill back once with its update rules, the specific one first, and points to no skill", () => {
  const check = checkAction(table, { kind: "update", skill: "skills/release/npm" }, seen())
  expect(check.rules.map((r) => r.path)).toEqual(["rules/release/commands-are-run", "rules/skills/check-before-change"])
  expect(check).toMatchObject({ sections: [], hold: true })
  expect(checkAction(table, { kind: "update", skill: "skills/cloud/aws" }, seen()).rules.map((r) => r.path)).toEqual(["rules/skills/check-before-change"])
})

it("puts a settlement in front of the rules it settles and leaves out the one it sets aside", () => {
  const settled: KeyTable = { version: "v2", sections: [], rules: [
    rule("tools/use-npm", { commands: ["npm install*"] }), rule("tools/use-pnpm", { commands: ["npm install*"] }),
    rule("settled/package-manager", null, { settles: ["rules/tools/use-npm", "rules/tools/use-pnpm"], holds: "rules/tools/use-pnpm" }),
  ] }
  expect(checkAction(settled, { kind: "command", text: "npm install left-pad" }, seen()).rules.map((r) => r.path)).toEqual(["rules/settled/package-manager", "rules/tools/use-pnpm"])
  expect(checkAction(settled, { kind: "command", text: "npm test" }, seen()).rules).toEqual([])
})

it("counts what does not fit: three as text, five by path, and the rest as a number", () => {
  const many: KeyTable = { version: "v3", sections: [], rules: Array.from({ length: 11 }, (_, i) => rule(`r/${String(i).padStart(2, "0")}`, { tools: ["Write"] })) }
  const check = checkAction(many, { kind: "tool", name: "Write" }, seen())
  expect([check.rules.length, check.rulePaths.length, check.moreRules]).toEqual([3, 5, 3])
})

it("meets a prompt by its words, with at most two rules and two skill lines, and never holds a prompt back", () => {
  const check = checkPrompt(table, "Please cut the Release and publish it", seen())
  expect(check.rules.map((r) => r.path)).toEqual(["rules/release/owner-authorizes"])
  expect(check.sections.map((s) => s.path)).toEqual(["skills/release/npm/before-you-tag"])
  expect(check.hold).toBe(false)
  expect(checkPrompt(table, "prerelease notes for unpublished work", seen()).rules).toEqual([])
  expect(checkPrompt(table, "releases", seen()).rules).toHaveLength(1)
  expect(checkPrompt(table, "publish", seen(["rules/release/owner-authorizes"])).rules).toEqual([])
})

it("asks at a turn's end for what the rules delivered in that turn say must be true", () => {
  expect(checkTurnEnd(table, new Set(["rules/release/owner-authorizes", "rules/git/any"]))).toEqual({ verify: [{ path: "rules/release/owner-authorizes", verify: "The owner said yes in this session." }], more: [] })
  expect(checkTurnEnd(table, new Set())).toEqual({ verify: [], more: [] })
  const many: KeyTable = { version: "v4", sections: [], rules: Array.from({ length: 7 }, (_, i) => rule(`v/${i}`, "always", { verify: `check ${i}` })) }
  const end = checkTurnEnd(many, new Set(many.rules.map((r) => r.path)))
  expect([end.verify.length, end.more]).toEqual([5, ["rules/v/5", "rules/v/6"]])
})
