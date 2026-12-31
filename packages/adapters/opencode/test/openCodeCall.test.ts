import { expect, it } from "vitest"
import { openCodeCall } from "../src/library.js"

// openCodeCall (LLD 17 §10): the tool call an OpenCode permission step is about, as measured on OpenCode 2.2.
it("reads a shell step as its command and a write or an edit as the files it names", () => {
  expect(openCodeCall("shell", ["git tag v1.2.3"])).toEqual({ name: "shell", command: "git tag v1.2.3", paths: [], write: false })
  expect(openCodeCall("edit", [".claude/skills/demo/SKILL.md"])).toEqual({ name: "edit", paths: [".claude/skills/demo/SKILL.md"], write: true })
  expect(openCodeCall("write", ["a.md", "b.md"])).toMatchObject({ paths: ["a.md", "b.md"], write: true })
  expect(openCodeCall("read", ["src/a.ts"])).toEqual({ name: "read", paths: [], write: false, read: ["src/a.ts"] })
  expect(openCodeCall("skill", ["release-npm"])).toEqual({ name: "skill", paths: [], write: false, skill: "release-npm" })
})

it("leaves MASP's own steps and a step that names nothing unchecked", () => {
  expect(openCodeCall("masp.consent", ["x"])).toBeUndefined()
  expect(openCodeCall("masp_tool_find", [])).toBeUndefined()
  expect(openCodeCall("shell", ["*"])).toBeUndefined()
  expect(openCodeCall("", ["x"])).toBeUndefined()
})
