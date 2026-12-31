import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, expect, it } from "vitest"
import type { KeyTable } from "@masp/shared"
import { actionsOf, toolCallOf } from "../src/check.js"

// toolCallOf (LLD 17 §4.4), with actionsOf: what a host's tool call is for the check, on every host's own names.
const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
function tree(files: Record<string, string>): { home: string; repo: string } {
  const root = mkdtempSync(join(tmpdir(), "masp-check-"))
  roots.push(root)
  for (const [path, text] of Object.entries(files)) { const file = join(root, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text) }
  mkdirSync(join(root, "repo", ".git"), { recursive: true })
  mkdirSync(join(root, "home"), { recursive: true })
  return { home: join(root, "home"), repo: join(root, "repo") }
}
const TABLE: KeyTable = { version: "v", rules: [], sections: [], skills: [{ name: "release-npm", path: "skills/release/npm", update: [] }] }

it("reads a command, the files a write names and a patch's files, on each host's own tool names", () => {
  expect(toolCallOf("Bash", { command: "git tag v1" })).toEqual({ name: "Bash", command: "git tag v1", paths: [], write: false })
  expect(toolCallOf("shell", { command: ["git", "tag", "v1"] })).toMatchObject({ command: "git tag v1" })
  expect(toolCallOf("Write", { file_path: "a.md", content: "x" })).toEqual({ name: "Write", paths: ["a.md"], write: true })
  expect(toolCallOf("edit", { path: "src/a.ts", oldString: "a", newString: "b" })).toMatchObject({ paths: ["src/a.ts"], write: true })
  expect(toolCallOf("apply_patch", { command: "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-x\n+y\n*** Add File: docs/b.md\n+hi\n*** End Patch" })).toMatchObject({ paths: ["src/a.ts", "docs/b.md"], write: true })
  // A read names the file it reads (§7.8) and is not checked against paths; a tool the hosts do not share is only its name.
  expect(toolCallOf("Read", { file_path: "a.md" })).toEqual({ name: "Read", paths: [], write: false, read: ["a.md"] })
  expect(toolCallOf("mcp__github__create_issue", { title: "x" })).toEqual({ name: "mcp__github__create_issue", paths: [], write: false })
  expect(toolCallOf("Bash", null)).toEqual({ name: "Bash", paths: [], write: false })
})

it("turns a call into what the check matches: the command, each written file from the space's root, and the tool", () => {
  const { home, repo } = tree({})
  expect(actionsOf(toolCallOf("Bash", { command: "npm publish" }), repo, home, TABLE)).toEqual({ actions: [{ kind: "command", text: "npm publish" }, { kind: "tool", name: "Bash", target: "npm publish" }], skills: [], ruleFiles: [] })
  expect(actionsOf(toolCallOf("Write", { file_path: join(repo, "src", "db", "schema.sql") }), repo, home, TABLE).actions).toEqual([{ kind: "path", path: "src/db/schema.sql" }, { kind: "tool", name: "Write", target: join(repo, "src", "db", "schema.sql") }])
  expect(actionsOf(toolCallOf("Read", { file_path: "src/a.ts" }), repo, home, TABLE).actions).toEqual([{ kind: "tool", name: "Read" }])
})

it("knows a write into a skill folder as a change to that skill, and a write into the rules folder as a change to a rule", () => {
  const { home, repo } = tree({
    "repo/.claude/skills/npm/SKILL.md": "---\nname: release-npm\ndescription: d\nmasp: {}\n---\n# Release\n",
    "repo/.claude/skills/own/SKILL.md": "---\nname: own\ndescription: d\n---\n# Own\n",
    "home/.agents/skills/notes/SKILL.md": "---\nname: notes\ndescription: d\nmasp: {}\n---\n# Notes\n",
  })
  // The skill is found by the name its file gives it, at its place in MASP's tree; a file beside it is the same skill.
  expect(actionsOf(toolCallOf("Edit", { file_path: ".claude/skills/npm/SKILL.md" }), repo, home, TABLE)).toMatchObject({ skills: ["skills/release/npm"], actions: expect.arrayContaining([{ kind: "update", skill: "skills/release/npm" }]) })
  expect(actionsOf(toolCallOf("Write", { file_path: ".claude/skills/npm/references/steps.md" }), repo, home, TABLE).skills).toEqual(["skills/release/npm"])
  // A skill that did not join the registry is a file like any other.
  expect(actionsOf(toolCallOf("Edit", { file_path: ".claude/skills/own/SKILL.md" }), repo, home, TABLE).skills).toEqual([])
  // A user's skill, and a new skill whose folder has no SKILL.md yet: by the folder's name.
  expect(actionsOf(toolCallOf("Write", { file_path: join(home, ".agents", "skills", "notes", "SKILL.md") }), repo, home, TABLE).skills).toEqual(["skills/notes"])
  expect(actionsOf(toolCallOf("Write", { file_path: ".agents/skills/fresh/SKILL.md" }), repo, home, TABLE).skills).toEqual(["skills/fresh"])
  expect(actionsOf(toolCallOf("Write", { file_path: ".agents/rules/release/no-retag.md" }), repo, home, TABLE)).toMatchObject({ ruleFiles: ["rules/release/no-retag"], skills: [] })
  expect(actionsOf(toolCallOf("Write", { file_path: join(home, ".agents", "rules", "settled", "pm.md") }), repo, home, TABLE).ruleFiles).toEqual(["rules/settled/pm"])
  expect(actionsOf(toolCallOf("Write", { file_path: "docs/skills/readme.md" }), repo, home, TABLE)).toMatchObject({ skills: [], ruleFiles: [] })
})
