import { expect, it } from "vitest"
import type { KeyTable } from "@masp/shared"
import { skillsLoaded, toolCallOf } from "../src/check.js"

// skillsLoaded (LLD 17 §7.8): the registry skills a host's own route loads, so a skill read that way counts.
const TABLE: KeyTable = { version: "v", rules: [], sections: [], skills: [{ name: "release-npm", path: "skills/release/npm", update: [] }] }

it("names a skill its host's skill tool loads, and a SKILL.md a call reads", () => {
  expect(skillsLoaded(toolCallOf("Skill", { skill: "release-npm" }), TABLE)).toEqual(["skills/release/npm"])
  expect(skillsLoaded({ name: "skill", paths: [], write: false, skill: "release-npm" }, TABLE)).toEqual(["skills/release/npm"])
  expect(skillsLoaded(toolCallOf("Read", { file_path: "C:\\Users\\me\\.agents\\skills\\release-npm\\SKILL.md" }), TABLE)).toEqual(["skills/release/npm"])
  expect(skillsLoaded(toolCallOf("exec_command", { cmd: "cat ~/.agents/skills/release-npm/SKILL.md" }), TABLE)).toEqual(["skills/release/npm"])
})

it("names nothing for a skill outside the registry or any other read", () => {
  expect(skillsLoaded(toolCallOf("Skill", { skill: "other" }), TABLE)).toEqual([])
  expect(skillsLoaded(toolCallOf("Read", { file_path: "src/index.ts" }), TABLE)).toEqual([])
})
