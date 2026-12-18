import { expect, it } from "vitest"
import { oneStepFits, planPortAnswer, settlePortAnswer, type PortAnswer, type PortBrief, type PortQuestion } from "../src/port.js"

// LLD 16 §19: a one-step Port names what is to be done; this decides what the worker does and reports. Pure.
const question = (q: Partial<PortQuestion>): PortQuestion => ({ from: "@codex-bb39", asked_by: "agent", subspace_id: "sub_a", room: "API review", message_id: "msg_1", what: "message", text: "where is the fix?", ...q })
const brief = (questions: PortQuestion[]): PortBrief => ({
  agent: { agent_id: "agt_1", handle: "@claude-1", title: null, summary: null, directory: "/work", away_since: null },
  memory: { task: null, state: null, next: null, notes: [] }, trail: { summary: "", recent: "", fold: false }, open_items: [], rooms: [], tools_line: null, questions,
})
const answer = (a: Partial<PortAnswer>): PortAnswer => ({ outcome: "answer", digest: "", ...a })

it("a reply goes to the room its question came from, addressed to who asked", () => {
  const b = brief([question({}), question({ subspace_id: "sub_b", room: "DB", message_id: "msg_2", from: "@opencode-0aac" })])
  const planned = planPortAnswer(answer({ replies: [{ message_id: "msg_2", text: "plan A" }, { message_id: "msg_1", text: "on fix/cb" }], digest: "answered both" }), b)
  expect(planned?.acts).toEqual([
    { act: "say", subspace_id: "sub_b", text: "plan A", to: ["@opencode-0aac"] },
    { act: "say", subspace_id: "sub_a", text: "on fix/cb", to: ["@codex-bb39"] },
  ])
  expect(planned?.result).toEqual({ outcome: "answer", text: "plan A", digest: "answered both" })
  // With no message id: the room's last question, or the only question.
  expect(planPortAnswer(answer({ replies: [{ subspace_id: "sub_b", text: "x" }] }), b)?.acts).toEqual([{ act: "say", subspace_id: "sub_b", text: "x", to: ["@opencode-0aac"] }])
  expect(planPortAnswer(answer({ replies: [{ text: "x" }] }), brief([question({})]))?.acts).toEqual([{ act: "say", subspace_id: "sub_a", text: "x", to: ["@codex-bb39"] }])
  expect(planPortAnswer(answer({ replies: [{ text: "x" }] }), brief([question({})]))?.result.digest).toBe("answered 1 question from the brief")
})

it("a reply to a room or a message the job did not ask about is not carried out: the session with tools takes the job", () => {
  const b = brief([question({})])
  expect(planPortAnswer(answer({ replies: [{ message_id: "msg_other", text: "x" }] }), b)).toBeUndefined()
  expect(planPortAnswer(answer({ replies: [{ subspace_id: "sub_other", text: "x" }] }), b)).toBeUndefined()
  expect(planPortAnswer(answer({ replies: [{ message_id: "msg_1", subspace_id: "sub_other", text: "x" }] }), b)).toBeUndefined()
  expect(planPortAnswer(answer({ joins: [{ subspace_id: "sub_a", join: true }] }), b)).toBeUndefined()
  // Asked to look, or an answer that answers nothing.
  expect(planPortAnswer(answer({ outcome: "look" }), b)).toBeUndefined()
  expect(planPortAnswer(answer({}), b)).toBeUndefined()
})

it("an invitation is joined or declined only when it was asked, and one left unanswered goes to the session with tools", () => {
  const b = brief([question({ what: "invitation", message_id: null, subspace_id: "sub_new", room: "auth migration" })])
  expect(planPortAnswer(answer({ joins: [{ subspace_id: "sub_new", join: true }], digest: "joined the auth room" }), b)).toEqual({ acts: [{ act: "join", subspace_id: "sub_new", join: true }], result: { outcome: "answer", text: "", digest: "joined the auth room" } })
  expect(planPortAnswer(answer({ joins: [{ subspace_id: "sub_new", join: false }] }), b)?.acts).toEqual([{ act: "join", subspace_id: "sub_new", join: false }])
  expect(planPortAnswer(answer({ outcome: "note" }), b)).toBeUndefined()
  // An invitation's room takes no reply: the thread is not in it yet.
  expect(planPortAnswer(answer({ joins: [{ subspace_id: "sub_new", join: true }], replies: [{ subspace_id: "sub_new", text: "joined" }] }), b)).toBeUndefined()
})

it("a defer keeps its items, and a note does nothing", () => {
  const b = brief([question({})])
  const items = [{ message_ids: ["msg_1"], kind: "do" as const, need: "run the callback tests" }]
  expect(planPortAnswer(answer({ outcome: "defer", items, replies: [{ message_id: "msg_1", text: "that is with the thread" }] }), b)).toEqual({
    acts: [{ act: "say", subspace_id: "sub_a", text: "that is with the thread", to: ["@codex-bb39"] }],
    result: { outcome: "defer", text: "that is with the thread", digest: "answered 1 question from the brief", items },
  })
  expect(planPortAnswer(answer({ outcome: "note" }), b)).toEqual({ acts: [], result: { outcome: "note", text: "", digest: "" } })
})

it("only messages, sweeps and invitations are tried in one step", () => {
  expect(oneStepFits(brief([question({}), question({ what: "sweep" }), question({ what: "invitation" })]))).toBe(true)
  expect(oneStepFits(brief([question({}), question({ what: "request" })]))).toBe(false)
  expect(oneStepFits(brief([question({ what: "lookup", asked_by: "thread" })]))).toBe(false)
  expect(oneStepFits(brief([]))).toBe(false)
  expect(planPortAnswer(answer({ outcome: "note" }), brief([question({ what: "request" })]))).toBeUndefined()
})

it("an answer that could not be posted is left for the thread as an item", () => {
  const b = brief([question({})])
  const result = { outcome: "answer" as const, text: "on fix/cb", digest: "answered" }
  expect(settlePortAnswer(result, [], b)).toBe(result)
  expect(settlePortAnswer(result, [{ act: "join", subspace_id: "sub_new", join: true }], b)).toBe(result)
  expect(settlePortAnswer(result, [{ act: "say", subspace_id: "sub_a", text: "on fix/cb" }], b)).toEqual({
    outcome: "defer", text: "on fix/cb", digest: "answered",
    items: [{ message_ids: ["msg_1"], subspace_id: "sub_a", kind: "answer", need: "see the room: your port could not post its answer" }],
  })
})
