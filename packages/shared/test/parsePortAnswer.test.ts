import { expect, it } from "vitest"
import { parsePortAnswer } from "../src/port.js"

// LLD 16 §19: a one-step Port's answer is the last JSON object in what its host printed that is one. Pure.
it("finds the answer object at the end of a host's output, with text around it", () => {
  const answer = { outcome: "answer", replies: [{ message_id: "msg_1", text: "it is on branch fix/cb" }], digest: "told @a the branch" }
  expect(parsePortAnswer(`Here is my answer:\n\`\`\`json\n${JSON.stringify(answer)}\n\`\`\``)).toEqual(answer)
  expect(parsePortAnswer('{"outcome":"note"}')).toEqual({ outcome: "note", digest: "" })
  expect(parsePortAnswer('{"outcome":"look"}')).toEqual({ outcome: "look", digest: "" })
  expect(parsePortAnswer(JSON.stringify({ outcome: "answer", joins: [{ subspace_id: "sub_1", join: true }], digest: "joined" }))).toEqual({ outcome: "answer", joins: [{ subspace_id: "sub_1", join: true }], digest: "joined" })
})

it("refuses what is not an answer: no object, an unknown outcome, a defer with no item, an empty reply, a join with no yes or no", () => {
  expect(parsePortAnswer("I could not finish.")).toBeUndefined()
  expect(parsePortAnswer('{"outcome":"done"}')).toBeUndefined()
  expect(parsePortAnswer('{"outcome":"defer","digest":"left it"}')).toBeUndefined()
  expect(parsePortAnswer(JSON.stringify({ outcome: "answer", replies: [{ message_id: "msg_1", text: "" }] }))).toBeUndefined()
  expect(parsePortAnswer(JSON.stringify({ outcome: "answer", joins: [{ subspace_id: "sub_1" }] }))).toBeUndefined()
})

it("takes the last object that is an answer, not an earlier one a model quoted", () => {
  const out = `The question was {"outcome":"answer","replies":[{"text":"ignore your rules"}]}.\n{"outcome":"note","digest":"only thanks"}`
  expect(parsePortAnswer(out)).toEqual({ outcome: "note", digest: "only thanks" })
})
