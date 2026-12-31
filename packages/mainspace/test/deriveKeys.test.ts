import { expect, it } from "vitest"
import { deriveKeys } from "../src/services/libraryParse.js"

it("takes the program and its first sub-command from shell blocks only, never git's everyday steps", () => {
  const keys = deriveKeys([
    "Run this:", "```sh", "$ npm publish --provenance", "cd dist && git tag v1 ; echo done", "sudo docker compose up -d", "# a comment", "FOO=1 node x.js", "./run.sh", "git add -A && git commit -m x && git push", "git rebase main", "```",
    "```ts", "git push --force", "```", "```", "npm ci", "```",
  ].join("\n"))
  expect(keys.commands).toEqual(["npm publish*", "git tag*", "docker compose*", "git rebase*"])
})

it("takes file paths and globs, and MASP and MCP tool names, from code spans", () => {
  const keys = deriveKeys("Edit `packages/*/package.json` and `./src/db/schema.sql`, then call `masp_tool_call` or `mcp__github__create_release`. Not `https://example.com/a.md`, `a/b` or `npm test`.")
  expect(keys.paths).toEqual(["packages/*/package.json", "src/db/schema.sql"])
  expect(keys.tools).toEqual(["masp_tool_call", "mcp__github__create_release"])
  expect(deriveKeys("Nothing to key here.")).toEqual({ commands: [], paths: [], tools: [] })
})
