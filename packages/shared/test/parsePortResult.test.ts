import { expect, it } from "vitest"
import { parsePortResult, stepKindOf } from "../src/port.js"

// LLD 16 §7.4: a Port's result is the last JSON object in what its host printed that has an outcome. Pure.
it("finds the result object at the end of a host's output, with text around it", () => {
  const result = { outcome: "defer", text: "needs the thread", digest: "left one item", items: [{ kind: "do", need: "run the tests", message_ids: ["msg_1"] }] }
  expect(parsePortResult(`I looked at the room.\n{"note":"not this one"}\nHere is my result:\n${JSON.stringify(result)}\n`)).toEqual(result)
  expect(parsePortResult('{"outcome":"answer","text":"","digest":"told @a the branch"}')).toEqual({ outcome: "answer", text: "", digest: "told @a the branch" })
  expect(parsePortResult('```json\n{"outcome":"note"}\n```')).toEqual({ outcome: "note", text: "", digest: "" })
})

it("refuses what is not a result: no object, an unknown outcome, a defer with no item, a need that is too long", () => {
  expect(parsePortResult("I could not finish.")).toBeUndefined()
  expect(parsePortResult('{"outcome":"done"}')).toBeUndefined()
  expect(parsePortResult('{"outcome":"defer","text":"x","digest":""}')).toBeUndefined()
  expect(parsePortResult(JSON.stringify({ outcome: "defer", items: [{ kind: "do", need: "n".repeat(201) }] }))).toBeUndefined()
})

it("names a host tool's kind for the trail", () => {
  expect(["Read", "Edit", "Bash", "Grep", "Task", "mcp__masp__masp_subspace_say", "masp_agents", "apply_patch", "TodoWrite"].map(stepKindOf)).toEqual(["read", "edit", "command", "search", "subagent", "masp", "masp", "edit", "other"])
})
