import { expect, it } from "vitest"
import { checkRule, checkSkillMasp, unknownTasks } from "../src/registry.js"

const body = "Every release needs the owner's separate authorization."

it("accepts a rule that names its case, a rule for everything and a settlement", () => {
  expect(checkRule({ title: "Owner authorizes", when: { commands: ["git tag v*"], tasks: ["release"] }, enforce: "once", verify: "The owner said yes in this session." }, body).ok).toBe(true)
  expect(checkRule({ title: "No credentials in messages", when: "always" }, body).ok).toBe(true)
  expect(checkRule({ title: "Check a skill", when: { updates: ["skills/**"] } }, body).ok).toBe(true)
  expect(checkRule({ title: "Package manager", settles: ["rules/tools/use-npm", "rules/tools/use-pnpm"], holds: "rules/tools/use-pnpm" }, body).ok).toBe(true)
})

it("refuses a rule with no case, a pattern for everything, a level, and enforce where no action is held", () => {
  const reason = (meta: unknown, text = body) => { const r = checkRule(meta, text); return r.ok ? "" : r.reason }
  expect(reason({ title: "x" })).toContain("`when` is required")
  expect(reason({ title: "x", when: {} })).toContain("names no case")
  expect(reason({ title: "x", when: { commands: ["*"] } })).toContain("matches everything")
  expect(reason({ title: "x", when: { updates: ["release/**"] } })).toContain("starts with `skills/`")
  expect(reason({ title: "x", when: "always", level: "should" })).toContain("level")
  expect(reason({ title: "x", when: "always", enforce: "once" })).toContain("holds back one action")
  expect(reason({ title: "x", when: { tasks: ["release"] }, enforce: "once" })).toContain("holds back one action")
  expect(reason({ title: "x", settles: ["rules/a", "rules/b"], holds: "rules/c" })).toContain("`holds` names one of")
})

it("refuses a body that is empty, too long, or more than one statement", () => {
  const meta = { title: "x", when: "always" }
  expect(checkRule(meta, "  \n").ok).toBe(false)
  expect(checkRule(meta, "a".repeat(601))).toEqual({ ok: false, reason: "a rule is at most 600 characters; this one has 601" })
  expect(checkRule(meta, "Do this.\n\n## And that\nMore.").ok).toBe(false)
})

it("checks a skill's MASP fields, and reports a task that is not listed without refusing it", () => {
  expect(checkSkillMasp(undefined)).toEqual({ ok: true, value: {} })
  expect(checkSkillMasp({ path: "release/npm", also: ["deploy/npm"], when: { tasks: ["release", "shipping"] }, required: true, update: ["rule:skills/check-before-change"] }).ok).toBe(true)
  expect(checkSkillMasp({ when: { updates: ["skills/**"] } }).ok).toBe(false)
  expect(checkSkillMasp({ update: ["skill:release/npm"] }).ok).toBe(false)
  expect(checkSkillMasp({ path: "Release/NPM" }).ok).toBe(false)
  expect(unknownTasks(["release", "shipping"])).toEqual(["shipping"])
  expect(unknownTasks(["shipping"], ["shipping"])).toEqual([])
})
