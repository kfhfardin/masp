// LLD 16 tests: what stands in for a model inside a Port session, and inside a thread resumed for a work order.
//
// No test may depend on what a real model would say, so a test writes what the model is to do into the text it sends:
//   [[port:call TOOL {json}]]   the Port calls that MASP tool ("$room" is the room the directive was asked in)
//   [[port:item KIND|NEED]]     the Port leaves an item for the thread (answer, decide, do or review)
//   [[port:digest TEXT]]        the one line the thread is told
//   [[port:fail]]               the Port ends with no result
//   [[port:reply TEXT]]         a one-step Port's reply to the question the directive stands in (LLD 16 §19)
//   [[port:join yes|no]]        a one-step Port's answer to the invitation the directive stands in
//   [[port:answer {json}]]      a one-step Port's whole answer, as written ("$room" as above)
//   [[port:item-if HANDLE KIND|NEED]]  the same, only in the Port of that Agent
//   <<thread:call TOOL {json}>> a woken or resumed thread calls that MASP tool
//   <<thread:step KIND TARGET>> a woken or resumed thread takes one step (read, edit, command …)
// (a thread's directives use other brackets so one can stand inside an item's need)
// The fake `claude -p` of the Claude Code harness runs these itself; the Codex and OpenCode harnesses turn the same plan
// into the replies of their loopback models, so the real engines make the calls.
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"

const DIRECTIVE = /\[\[(port):(call|item-if|item|digest|fail|reply|join|answer)(?: ((?:[^\]]|\](?!\]))*?))?\]\]|<<(thread):(call|step)(?: ((?:[^>]|>(?!>))*?))?>>/g

// The nearest room and message named before a position in the text (the brief names both with each question).
function placeOf(text, at) {
  const before = text.slice(0, at)
  const rooms = [...before.matchAll(/(?:in room |"subspace_id":")(sub_[\w-]+)/g)]
  const messages = [...before.matchAll(/\(message (msg_[\w-]+)\)/g)]
  return { room: rooms.at(-1)?.[1], message: messages.at(-1)?.[1] }
}

// What a text asks the stand-in to do. Pure.
export function plan(text, who = "port") {
  // A brief shows a question twice, in its room and under its questions: only the questions are what was asked.
  const me = /You are the port of (@[\w-]+)\./.exec(text)?.[1]
  const asked = text.lastIndexOf("## Questions")
  if (who === "port" && asked >= 0) text = text.slice(asked)
  // A work order carries a need as JSON text: its quotes are escaped there.
  if (who === "thread") text = text.replaceAll('\\"', '"')
  const calls = [], items = [], steps = [], replies = [], joins = []
  let digest, fail = false, whole
  for (const found of text.matchAll(DIRECTIVE)) {
    const m = found[1] ? [found[0], found[1], found[2], found[3]] : [found[0], found[4], found[5], found[6]]
    if (m[1] !== who) continue
    const place = placeOf(text, found.index)
    let body = (m[3] ?? "").trim()
    if (m[2] === "item-if") { const space = body.indexOf(" "); if (body.slice(0, space) !== me) continue; body = body.slice(space + 1); m[2] = "item" }
    if (m[2] === "fail") fail = true
    else if (m[2] === "digest") digest = body
    else if (m[2] === "reply") replies.push({ ...(place.message ? { message_id: place.message } : {}), ...(place.room ? { subspace_id: place.room } : {}), text: body })
    else if (m[2] === "join") { if (!joins.some((j) => j.subspace_id === (place.room ?? ""))) joins.push({ subspace_id: place.room ?? "", join: body !== "no" }) }
    else if (m[2] === "answer") whole = body.replaceAll("$room", place.room ?? "")
    else if (m[2] === "step") { const [kind, ...target] = body.split(" "); steps.push({ kind, target: target.join(" ") }) }
    else if (m[2] === "item") { const [kind, ...need] = body.split("|"); items.push({ kind, need: need.join("|").trim(), ...(place.message ? { message_ids: [place.message] } : {}), ...(place.room ? { subspace_id: place.room } : {}) }) }
    else {
      const space = body.indexOf(" ")
      const tool = space < 0 ? body : body.slice(0, space)
      const args = JSON.parse((space < 0 ? "{}" : body.slice(space + 1)).replaceAll("$room", place.room ?? ""))
      calls.push({ tool, args })
    }
  }
  const said = calls.some((c) => c.tool === "masp_subspace_say")
  const result = fail ? undefined : { outcome: items.length ? "defer" : calls.length ? "answer" : "note", text: items.length ? "left for the thread" : "", digest: digest ?? (said ? "answered what was asked" : calls.length ? "handled what was asked" : ""), ...(items.length ? { items } : {}) }
  return { calls, items, steps, replies, joins, digest, whole, result, fail }
}

// LLD 16 §19: what the stand-in returns for a one-step Port, which has no tool. A plan that calls a tool cannot be done in
// one step, so it asks to look and the session with tools takes the job, as a model would. Undefined: no result.
export const ONE_STEP_MARK = "You have no tools here"
export function oneStepAnswer(text) {
  const p = plan(text, "port")
  if (p.fail) return undefined
  if (p.whole) return p.whole
  if (p.calls.length) return JSON.stringify({ outcome: "look" })
  const outcome = p.items.length ? "defer" : p.replies.length || p.joins.length ? "answer" : "note"
  return JSON.stringify({ outcome, ...(p.replies.length ? { replies: p.replies } : {}), ...(p.joins.length ? { joins: p.joins } : {}), ...(p.items.length ? { items: p.items } : {}), digest: p.digest ?? "" })
}
// Whether that answer settles the job in its one step (anything but a look or no result).
export const oneStepSettles = (answer) => answer !== undefined && JSON.parse(answer).outcome !== "look"

async function mcp(url, headers) {
  const client = new Client({ name: "fake-host", version: "1.0.0" })
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }))
  return client
}
const answerOf = (r) => r.structuredContent ?? (() => { try { return JSON.parse(r.content?.[0]?.text ?? "null") } catch { return { text: r.content?.[0]?.text } } })()

// A Port session: the plan's calls over MCP with the Port's key, then the result object as the final message.
export async function runPort(prompt, mcpConfigFile, log) {
  const p = plan(prompt, "port")
  const server = JSON.parse(readFileSync(mcpConfigFile, "utf8")).mcpServers.masp
  const client = await mcp(server.url, server.headers)
  const answers = []
  try {
    for (const call of p.calls) answers.push({ tool: call.tool, answer: answerOf(await client.callTool({ name: call.tool, arguments: call.args })) })
  } finally { await client.close().catch(() => undefined) }
  log?.({ kind: "port", calls: p.calls, answers, cwd: process.cwd(), prompt })
  return p.fail ? undefined : JSON.stringify(p.result)
}

// A thread given a work order as its prompt, as Claude Code would run it: its own hooks fire around what the plan says it
// does. `resumed` is a closed session started again; otherwise the open session was sent the order and woke.
export async function runResume(sessionID, prompt, env, serverOrigin, log, resumed = true) {
  const launcher = join(env.MASP_DATA_DIR, "runtime", "adapter-launcher.cjs")
  const base = { session_id: sessionID, transcript_path: join(env.CLAUDE_CONFIG_DIR ?? "", "projects", "resumed", sessionID + ".jsonl"), cwd: process.cwd() }
  const hook = (payload) => execFileSync(process.execPath, [launcher, "hook"], { input: JSON.stringify({ ...base, ...payload }), env, encoding: "utf8", stdio: ["pipe", "pipe", "ignore"], timeout: 30_000 })
  const p = plan(prompt, "thread")
  if (resumed) hook({ hook_event_name: "SessionStart", source: "resume", model: "claude-opus-5", session_title: "resumed" })
  hook({ hook_event_name: "UserPromptSubmit", prompt })
  for (const step of p.steps) hook({ hook_event_name: "PostToolUse", tool_name: step.kind === "edit" ? "Edit" : step.kind === "command" ? "Bash" : "Read", tool_input: step.kind === "command" ? { command: step.target } : { file_path: step.target }, tool_response: {} })
  const answers = []
  if (p.calls.length) {
    const auth = JSON.parse(readFileSync(join(env.MASP_DATA_DIR, "claude-code", "auth.json"), "utf8"))
    const client = await mcp((serverOrigin || auth.server) + "/mcp", { authorization: `Bearer ${auth.token}` })
    try {
      for (const call of p.calls) {
        const out = hook({ hook_event_name: "PreToolUse", tool_name: "mcp__masp__" + call.tool, tool_input: call.args, permission_mode: "default" })
        const bound = JSON.parse(out.split("\n").find((l) => l.startsWith("{")) ?? "{}").hookSpecificOutput?.updatedInput
        if (!bound) { answers.push({ tool: call.tool, answer: { error: "UNBOUND" } }); continue }
        answers.push({ tool: call.tool, answer: answerOf(await client.callTool({ name: call.tool, arguments: bound })) })
      }
    } finally { await client.close().catch(() => undefined) }
  }
  hook({ hook_event_name: "Stop", stop_hook_active: false, last_assistant_message: "Done with the work order." })
  log?.({ kind: "resume", live: !resumed, session: sessionID, calls: p.calls, steps: p.steps, answers, prompt })
  return "Done with the work order."
}
