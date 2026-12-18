import { expect, it } from "vitest"
import { stepFrom } from "../src/steps.js"

// LLD 16 §7.3: one OpenCode tool call as a step of the trail, from the tool's name and its input text. Pure.
it("names the kind and takes the path or the start of the command from the input, whatever does not parse aside", () => {
  expect(stepFrom("read", JSON.stringify({ filePath: "src/retry.ts" }))).toEqual({ kind: "read", target: "src/retry.ts" })
  expect(stepFrom("edit", JSON.stringify({ filePath: "src/retry.ts", oldString: "secret-old", newString: "secret-new" }))).toEqual({ kind: "edit", target: "src/retry.ts" })
  expect(stepFrom("bash", JSON.stringify({ command: "npm test -- retry" }))).toEqual({ kind: "command", target: "npm test -- retry" })
  expect(stepFrom("masp.masp_subspace_say", JSON.stringify({ text: "hello" }))).toEqual({ kind: "masp" })
  expect(stepFrom("grep", "{not json")).toEqual({ kind: "search" })
  expect(stepFrom("todowrite", undefined)).toEqual({ kind: "other" })
})
