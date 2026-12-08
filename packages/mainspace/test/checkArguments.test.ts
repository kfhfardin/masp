import { expect, it } from "vitest"
import { checkArguments } from "../src/services/connectors.js"

// LLD 15 §6.4: arguments are checked against the stored input schema before a connector is started for them.
const schema = { type: "object", required: ["repo", "state"], properties: { repo: { type: "string" }, state: { type: "string", enum: ["open", "closed"] }, limit: { type: "integer" }, ratio: { type: "number" }, labels: { type: ["array", "null"] } } }

it("passes arguments that fit, and a schema that says nothing", () => {
  expect(checkArguments(schema, { repo: "masp", state: "open", limit: 5, ratio: 2, labels: null, extra: true })).toEqual([])
  expect(checkArguments(undefined, { anything: 1 })).toEqual([])
  expect(checkArguments({ type: "object" }, {})).toEqual([])
})

it("names a missing required field, a wrong type, a value outside an enum and a field a closed schema lacks, in a fixed order", () => {
  expect(checkArguments({ ...schema, additionalProperties: false }, { state: "merged", limit: 1.5, ratio: "x", labels: {}, zeta: 1 })).toEqual([
    "repo: required",
    "labels: expected array or null, got object",
    "limit: expected integer, got number",
    "ratio: expected number, got string",
    "state: not one of the allowed values",
    "zeta: not a field of this tool",
  ])
})
