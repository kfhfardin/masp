import { expect, it } from "vitest"
import { toolChangeNotice, type CurrentTool } from "../src/services/connectors.js"

const tool = (revision = 1, more: Partial<CurrentTool> = {}): CurrentTool => ({ revision, by: "@claude-fd6a", reach: "all agents", called: false, ...more })

// LLD 15 §6.11: one line for what changed since the Agent's last update, and the set to remember.
it("owes nothing when the set is unchanged, and remembers the resolved set", () => {
  expect(toolChangeNotice({ github: 1 }, { github: tool() }, 0)).toEqual({ line: undefined, next: { github: 1 } })
  expect(toolChangeNotice({}, {}, 0)).toEqual({ line: undefined, next: {} })
})

it("tells of one added connector with who shared it and its reach", () => {
  expect(toolChangeNotice({}, { github: tool() }, 0)).toEqual({
    line: "[MASP] Common tool added: github (shared by @claude-fd6a for all agents). Find its tools with masp_tool_find.",
    next: { github: 1 },
  })
})

it("puts several changes in one line, with at most five names", () => {
  const current = Object.fromEntries(["a", "b", "c", "d", "e", "f", "g"].map((name) => [name, tool(1, { by: "@x", reach: "this space" })]))
  const { line, next } = toolChangeNotice({ old: 3 }, current, 0)
  expect(line).toBe("[MASP] Common tools added: a (shared by @x for this space), b (shared by @x for this space), c (shared by @x for this space), d (shared by @x for this space), e (shared by @x for this space) and 2 more. Find their tools with masp_tool_find.")
  expect(next).toEqual({ a: 1, b: 1, c: 1, d: 1, e: 1, f: 1, g: 1 })
  expect(toolChangeNotice({ gone: 1, kept: 1 }, { kept: tool(1), fresh: tool(1, { by: "@codex-bb39", reach: "codex agents" }) }, 0).line).toBe(
    "[MASP] Common tool added: fresh (shared by @codex-bb39 for codex agents); removed: gone. Find its tools with masp_tool_find.",
  )
})

it("tells of an update only to an Agent that called the connector, and of a removal to everyone", () => {
  expect(toolChangeNotice({ github: 1 }, { github: tool(2, { by: "@codex-bb39" }) }, 0)).toEqual({ line: undefined, next: { github: 2 } })
  expect(toolChangeNotice({ github: 1 }, { github: tool(2, { by: "@codex-bb39", called: true }) }, 0).line).toBe("[MASP] Updated: github (by @codex-bb39).")
  expect(toolChangeNotice({ github: 1 }, {}, 0)).toEqual({ line: "[MASP] Removed: github.", next: {} })
})

it("never mentions something added and removed in between, and falls back to a count past the daily cap", () => {
  // The Agent's mark never held `brief`, and it is not in the set now: nothing to say.
  expect(toolChangeNotice({ github: 1 }, { github: tool(1) }, 0).line).toBeUndefined()
  expect(toolChangeNotice({}, { github: tool(), linear: tool() }, 5)).toEqual({ line: "[MASP] 2 more common-tool changes today. masp_tool_find shows the catalog.", next: { github: 1, linear: 1 } })
  expect(toolChangeNotice({}, { github: tool() }, 5).line).toBe("[MASP] 1 more common-tool change today. masp_tool_find shows the catalog.")
})
