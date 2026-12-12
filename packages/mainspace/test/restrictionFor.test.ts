import { expect, it } from "vitest"
import { restrictionFor, type Restriction } from "../src/services/connectors.js"

// LLD 15 §8.1 (D16): restrictions are the user's, not the standard. Each field narrows one.
const r = (id: number, more: Partial<Restriction>): Restriction => ({ id, connector: null, tool: null, platform: null, space: null, ...more })
const call = { connector: "github", tool: "delete_repository", platform: "codex", space: "c:/src/app" }

it("refuses nothing when the user set nothing", () => {
  expect(restrictionFor([], call)).toBeUndefined()
})

it("matches by connector, tool, host and space, each narrowing the others", () => {
  expect(restrictionFor([r(1, { connector: "github" })], call)?.id).toBe(1)
  expect(restrictionFor([r(1, { connector: "github", tool: "create_issue" })], call)).toBeUndefined()
  expect(restrictionFor([r(2, { tool: "delete_repository" })], call)?.id).toBe(2)
  expect(restrictionFor([r(3, { platform: "claude-code" })], call)).toBeUndefined()
  expect(restrictionFor([r(3, { platform: "codex", space: "c:/src/other" })], call)).toBeUndefined()
  expect(restrictionFor([r(4, { platform: "codex", space: "c:/src/app" })], call)?.id).toBe(4)
})
