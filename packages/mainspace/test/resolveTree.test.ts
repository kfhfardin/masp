import { expect, it } from "vitest"
import { resolveTree, type TreeRow } from "../src/services/connectors.js"

const row = (name: string, scope: string, more: Partial<TreeRow> = {}): TreeRow => {
  const [kind, value = ""] = scope.split(/\/(.*)/s) as [TreeRow["scope_kind"], string?]
  return { name, scope_kind: kind, scope_value: value, state: "on", by: "agent", ...more }
}
const names = (platform: string, space: string, rows: TreeRow[]) => resolveTree({ platform, space }, rows).map((r) => `${r.name}@${r.scope_kind}${r.by === "owner" ? "!" : ""}`)

// LLD 15 §5, the table of the design: lowest level wins, as a whole entry.
const rows = [
  row("github", "all"),
  row("postgres", "space/c:/src/masp"),
  row("browser", "all"),
  row("browser", "host/codex", { by: "owner", state: "off" }),
  row("linear", "all"),
  row("linear", "space/c:/src/masp", { by: "owner" }),
]

it("gives each Agent the set its path through the tree holds", () => {
  expect(names("codex", "c:/src/masp", rows)).toEqual(["github@all", "linear@space!", "postgres@space"])
  expect(names("claude-code", "c:/src/masp", rows)).toEqual(["browser@all", "github@all", "linear@space!", "postgres@space"])
  expect(names("codex", "c:/src/other", rows)).toEqual(["github@all", "linear@all"])
})

it("offers nothing withdrawn, lets the owner's entry decide at one level, and does not depend on the order of rows", () => {
  expect(names("codex", "s", [row("a", "all", { state: "withdrawn" }), row("b", "host/opencode")])).toEqual([])
  const same = [row("a", "host/codex"), row("a", "host/codex", { by: "owner", state: "off" })]
  expect(names("codex", "s", same)).toEqual([])
  expect(names("codex", "s", [...same].reverse())).toEqual([])
  expect(names("codex", "c:/src/masp", [...rows].reverse())).toEqual(names("codex", "c:/src/masp", rows))
})
