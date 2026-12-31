import { expect, it } from "vitest"
import { matchAction, specificity, type RuleKeys } from "../src/registry.js"

const keys: RuleKeys = {
  commands: ["npm publish*", "git tag v*"],
  paths: ["packages/*/package.json", "docs/**/*.md", "**/schema.sql"],
  tools: ["masp_tool_call github/releases/*", "Write"],
  updates: ["skills/release/**"],
}

it("meets a command wherever it stands in a command line, and only that command", () => {
  expect(matchAction(keys, { kind: "command", text: "git tag v0.14.0" })).toBe("git tag v*")
  expect(matchAction(keys, { kind: "command", text: "cd repo && git   tag v1 -m 'x'" })).toBe("git tag v*")
  expect(matchAction(keys, { kind: "command", text: "npm test; npm publish --provenance" })).toBe("npm publish*")
  expect(matchAction(keys, { kind: "command", text: "git tag --list" })).toBeUndefined()
  expect(matchAction(keys, { kind: "command", text: "echo git tag v1" })).toBeUndefined()
})

it("keeps `*` inside one folder and lets `**` cross folders, with either slash", () => {
  expect(matchAction(keys, { kind: "path", path: "packages/shared/package.json" })).toBe("packages/*/package.json")
  expect(matchAction(keys, { kind: "path", path: "packages/adapters/codex/package.json" })).toBeUndefined()
  expect(matchAction(keys, { kind: "path", path: "docs\\a\\b\\c.md" })).toBe("docs/**/*.md")
  expect(matchAction(keys, { kind: "path", path: "docs/readme.md" })).toBe("docs/**/*.md")
  expect(matchAction(keys, { kind: "path", path: "./schema.sql" })).toBe("**/schema.sql")
  expect(matchAction(keys, { kind: "path", path: "docs/readme.txt" })).toBeUndefined()
})

it("meets a tool by its name, and by its target only when the pattern names one", () => {
  expect(matchAction(keys, { kind: "tool", name: "Write", target: "src/a.ts" })).toBe("Write")
  expect(matchAction(keys, { kind: "tool", name: "masp_tool_call", target: "github/releases/create" })).toBe("masp_tool_call github/releases/*")
  expect(matchAction(keys, { kind: "tool", name: "masp_tool_call", target: "github/issues/create" })).toBeUndefined()
  expect(matchAction(keys, { kind: "tool", name: "masp_tool_call" })).toBeUndefined()
})

it("meets a skill update by the skill's place in the tree, on a rule only", () => {
  expect(matchAction(keys, { kind: "update", skill: "skills/release/npm" })).toBe("skills/release/**")
  expect(matchAction(keys, { kind: "update", skill: "skills/cloud/aws/cdk" })).toBeUndefined()
  expect(matchAction({ commands: ["ls*"] }, { kind: "update", skill: "skills/release/npm" })).toBeUndefined()
  expect(matchAction(undefined, { kind: "command", text: "npm publish" })).toBeUndefined()
})

it("ranks a narrower pattern above a broader one", () => {
  expect(specificity("git tag v*")).toBeGreaterThan(specificity("git *"))
})

// The body of a heredoc or a here-string is the text a command is given, unless a shell reads it.
it("matches no command inside the text a heredoc or a here-string gives a command, unless a shell reads it", () => {
  const keys = { commands: ["git push*"] }
  const writes = ["cat > patch.mjs <<'EOF'", "const steps = ['git add -A', 'git push']", "git push --force", "EOF", "node patch.mjs"].join("\n")
  expect(matchAction(keys, { kind: "command", text: writes })).toBeUndefined()
  expect(matchAction(keys, { kind: "command", text: writes + "\ngit push" })).toBe("git push*")
  expect(matchAction(keys, { kind: "command", text: "bash <<EOF\ngit push\nEOF" })).toBe("git push*")
  expect(matchAction(keys, { kind: "command", text: "$s = @'\ngit push\n'@\nSet-Content x.txt $s" })).toBeUndefined()
  expect(matchAction(keys, { kind: "command", text: "pwsh -Command @'\ngit push\n'@" })).toBe("git push*")
})
