// M7: three real native hosts. This driver never answers a participation prompt or trusts a hook.
import { spawn } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { randomUUID } from "node:crypto"
import { request as httpRequest } from "node:http"
import { NativeHost, codexBinary, type Json } from "../codex/native.js"
import { installedCli, runNode, VERSION } from "./universal.js"
import { findOpenCode, startOpenCode } from "./opencode.js"
import { authHeaders, startServer, waitFor } from "./server.js"
import { findExecutable } from "../../packages/adapter/src/install/process.js"

// The real Claude Code executable, as the universal installer finds it (CLAUDE_BIN, then PATH).
const findClaude = () => findExecutable("claude", process.env.CLAUDE_BIN)

const file = process.argv[3]!
if (!file) throw new Error("Supply --launch/--worker and a state file")
if (process.argv[2] === "--launch") {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--worker", file], { detached: true, stdio: "ignore", windowsHide: true })
  child.unref()
  await waitFor(async () => existsSync(file) && JSON.parse(readFileSync(file, "utf8")).stage !== "preparing", 120000, "M7 native hosts")
  console.log(readFileSync(file, "utf8"))
} else {
  const cx = new NativeHost(), home = cx.home, data = join(home, ".masp"), env = cx.env
  const state: Json = { stage: "preparing", home, version: VERSION, workerPID: process.pid }
  const save = () => writeFileSync(file, JSON.stringify(state, null, 2))
  save()
  let server = await startServer({ dataDir: data })
  let oc: Awaited<ReturnType<typeof startOpenCode>> | undefined
  let stopping = false
  const timer = setInterval(() => { if (existsSync(file + ".stop")) void shutdown() }, 1000)
  async function shutdown() {
    if (stopping) return
    stopping = true; clearInterval(timer)
    await cx.close(); await oc?.stop(); await server.stop()
    state.stage = "stopped; evidence retained"; save(); process.exit(0)
  }
  try {
    const cb = codexBinary(), cc = findClaude(), ob = findOpenCode()
    if (!cb || !cc || !ob) throw new Error("M7 needs all three installed native hosts")
    await cx.open()
    cx.disableHooks = true
    await cx.install(server.baseUrl)
    cx.onRequest = () => {}
    env.OPENCODE_BIN = ob; env.CLAUDE_BIN = cc
    for (const platform of ["opencode", "claude-code"]) {
      const setup = await runNode(installedCli(home), ["setup", "--platform", platform, "--server", server.baseUrl, "--no-service", "--no-watch"], env, home)
      if (setup.code) throw new Error(setup.err)
    }
    const project2 = join(home, "claude-project")
    mkdirSync(project2)
    oc = await startOpenCode({ home, project: cx.project, project2, configDir: join(home, ".config/opencode"), writeEmptyConfig() {}, writePluginConfig() {} }, env)
    await oc.activateLocation(cx.project)
    const os = await oc.createSession("M7 — three-host native participation", undefined, cx.project)
    const cs = randomUUID(), launcher = join(data, "runtime/adapter-launcher.cjs")
    await runNode(launcher, ["hook"], env, project2, JSON.stringify({ session_id: cs, hook_event_name: "SessionStart", source: "startup", cwd: project2, session_title: "M7 Claude" }))
    const ct = (await cx.call("thread/start", { cwd: cx.project, approvalPolicy: "on-request" })).thread as { id: string }
    const seeded = await cx.call("turn/start", { threadId: ct.id, input: [{ type: "text", text: "M7 preparation: this is the invited conversation for the manual test.", text_elements: [] }] }) as { turn: { id: string } }
    await waitFor(async () => cx.messages.some(message => message.method === "turn/completed" && ((message.params as Json).turn as Json).id === seeded.turn.id), 15000, "visible M7 history")
    await cx.call("thread/name/set", { threadId: ct.id, name: "M7 Codex native participation - INVITED THREAD" })
    await runNode(launcher, ["codex-hook", cx.storeID], env, cx.project, JSON.stringify({ session_id: ct.id, hook_event_name: "SessionStart", source: "startup", cwd: cx.project }))
    await cx.stop()
    const rows = (await (await fetch(server.baseUrl + "/v1/agents?limit=100")).json() as { agents: { agent_id: string; host_session_id: string }[] }).agents
    const cAgent = rows.find(a => a.host_session_id === cs)?.agent_id
    const xAgent = rows.find(a => a.host_session_id === `cx:${cx.storeID}:${ct.id}`)?.agent_id
    if (!cAgent || !xAgent) throw new Error("Native fixture registration missing")
    const tool = async (name: string, input: Json): Promise<Json> => {
      const body = await new Promise<{ data?: { output?: Json } & Json; output?: Json }>((resolve, reject) => {
        const request = httpRequest(`${oc!.baseUrl}/api/rpc/masp/tool?location[directory]=${encodeURIComponent(cx.project)}`, { method: "POST", headers: oc!.headers }, response => {
          let text = ""
          response.on("data", chunk => { text += chunk })
          response.on("end", () => {
            if (response.statusCode !== 200) { reject(new Error("Native OpenCode tool failed")); return }
            try { resolve(JSON.parse(text)) } catch (error) { reject(error) }
          })
        })
        request.on("error", reject)
        request.end(JSON.stringify({ input: { sessionID: os.id, name, input } }))
      })
      return body.data?.output ?? body.output ?? body.data ?? body
    }
    Object.assign(state, { stage: "OpenCode: approve creating the M7 room in its native UI", opencode: oc.baseUrl, sessionID: os.id, server: server.baseUrl, codexThread: ct.id })
    save()
    const room = await tool("masp_subspace_open", { purpose: "M7 Codex, Claude and OpenCode native acceptance", members: [cAgent, xAgent] })
    if (typeof room.subspace_id !== "string") throw new Error("OpenCode native approval did not create the room")
    state.room = room.subspace_id
    await tool("masp_subspace_say", { subspace_id: room.subspace_id, text: "M7_OC_READY" })
    await tool("masp_field_set", { subspace_id: room.subspace_id, name: "m7_oc", type: "text", value: "ready" })
    const quote = (s: string) => "'" + s.replaceAll("'", "''") + "'"
    const ccPrompt = `This is M7 native testing. Use only MASP tools. Accept the invitation to ${room.subspace_id} using your user's native form, post M7_CC_READY, set text field m7_cc=ready, and stop. After the user says M7 after restart, read this room and post M7_CC_AFTER_RESTART. Do not reconnect MCP or fabricate approval. Report any extra consent prompt after joining.`
    const ccLauncher = join(home, "open-m7-claude.ps1"), cxLauncher = join(home, "open-m7-codex.ps1")
    writeFileSync(ccLauncher, `$env:MASP_DATA_DIR=${quote(data)}\n$env:MASP_SERVER=${quote(server.baseUrl)}\nSet-Location ${quote(project2)}\n& ${quote(cc)} --setting-sources= --settings ${quote(join(home, ".claude/settings.json"))} --strict-mcp-config --mcp-config ${quote(join(home, ".claude/.claude.json"))} --session-id ${quote(cs)} --name 'M7 Claude' --tools= --allowedTools 'mcp__masp__*' -- ${quote(ccPrompt)}\n`)
    writeFileSync(cxLauncher, `$env:CODEX_HOME=${quote(cx.codexHome)}\n$env:CODEX_SQLITE_HOME=${quote(cx.codexHome)}\n$env:MASP_DATA_DIR=${quote(data)}\n$env:MASP_SERVER=${quote(server.baseUrl)}\nSet-Location ${quote(cx.project)}\n& ${quote(cb)} --no-daemon resume ${quote(ct.id)} --no-alt-screen\n`)
    let lastMessage = "", step = 0, phase = ""
    cx.responder = input => {
      const user = (input.input as Json[]).filter(i => i.role === "user").at(-1)
      const text = JSON.stringify(user?.content ?? "").toLowerCase()
      const message = String(user?.id ?? text)
      if (message !== lastMessage) {
        lastMessage = message
        if (text.includes("m7 start")) { phase = "start"; step = 0 }
        else if (text.includes("m7 after")) { phase = "after"; step = 0 }
        else if (text.includes("m7 secret")) { phase = "secret"; step = 0 }
      }
      const plans: Record<string, [string, Json][]> = {
        start: [["masp_whoami", {}], ["masp_subspace_accept", { subspace_id: room.subspace_id }], ["masp_subspace_accept", { subspace_id: room.subspace_id }], ["masp_subspace_say", { subspace_id: room.subspace_id, text: "M7_CX_READY" }], ["masp_field_set", { subspace_id: room.subspace_id, name: "m7_cx", type: "text", value: "ready" }]],
        after: [["masp_subspace_read", { subspace_id: room.subspace_id }], ["masp_subspace_say", { subspace_id: room.subspace_id, text: "M7_CX_AFTER_RESTART" }]],
        secret: [["masp_secret_take", { subspace_id: room.subspace_id, name: "m7_synthetic" }], ["masp_subspace_say", { subspace_id: room.subspace_id, text: "M7_CX_SECRET_RECEIVED" }]],
      }
      if (phase === "secret" && step === 1) {
        const output = (input.input as Json[]).filter(item => item.type === "function_call_output").at(-1)
        if (!JSON.stringify(output ?? {}).includes("M7-synthetic-only")) {
          step = plans.secret!.length
          return [{ type: "message", id: "msg_" + randomUUID(), role: "assistant", status: "completed", content: [{ type: "output_text", text: "The secret was not returned. Pending, stale or denied is not success. Send M7 secret only when you are ready to answer a fresh native form.", annotations: [] }] }]
        }
      }
      const next = plans[phase]?.[step++]
      if (!next) return [{ type: "message", id: "msg_" + randomUUID(), role: "assistant", status: "completed", content: [{ type: "output_text", text: phase ? "M7 fixture sequence finished. Pending or denied is not success; the driver verifies the room evidence." : "This isolated M7 profile uses a scripted local model. Send exactly M7 start to begin the native participation check; ordinary questions do not run the test.", annotations: [] }] }]
      return [{ type: "function_call", id: "fc_" + randomUUID(), call_id: "call_" + randomUUID(), namespace: "mcp__masp", name: next[0], arguments: JSON.stringify(next[1]) }]
    }
    Object.assign(state, { claudeLauncher: ccLauncher, codexLauncher: cxLauncher, stage: "Launch Claude and Codex. In Codex review /hooks, then type M7 start. Decline its first participation form, approve the second." }); save()
    const messages = async () => {
      const view = await (await fetch(`${server.baseUrl}/v1/subspaces/${room.subspace_id}`, { headers: authHeaders(server.baseUrl) })).json() as { messages: { text: string }[] }
      return view.messages.map(m => m.text)
    }
    await waitFor(async () => { const text = await messages(); return text.includes("M7_CC_READY") && text.includes("M7_CX_READY") }, 24 * 60 * 60_000, "three-host human participation")
    state.stage = "OpenCode: approve a separate synthetic secret for Codex"; save()
    const secret = await tool("masp_secret_put", { subspace_id: room.subspace_id, name: "m7_synthetic", value: "M7-synthetic-only", for: xAgent })
    if (secret.error || secret.status === "approval_required") throw new Error("Synthetic secret sharing remains unapproved")
    state.stage = "Codex: type M7 secret and approve its separate secret prompt"; save()
    await waitFor(async () => {
      const view = await (await fetch(`${server.baseUrl}/v1/subspaces/${room.subspace_id}`, { headers: authHeaders(server.baseUrl) })).json() as { secrets: { name: string; taken_at: number | null }[] }
      return view.secrets.some(s => s.name === "m7_synthetic" && s.taken_at !== null) && (await messages()).includes("M7_CX_SECRET_RECEIVED")
    }, 24 * 60 * 60_000, "Codex secret confirmation")
    state.stage = "Ready for recovery: create the state-file.restart signal while leaving both terminals open"; save()
    await waitFor(async () => existsSync(file + ".restart"), 24 * 60 * 60_000, "M7 recovery signal")
    const port = Number(new URL(server.baseUrl).port)
    await server.stop(); state.stage = "MainSpace outage for 15 seconds"; save()
    await new Promise(resolve => setTimeout(resolve, 15000))
    server = await startServer({ dataDir: data, port })
    await tool("masp_subspace_say", { subspace_id: room.subspace_id, text: "M7_OC_AFTER_RESTART" })
    state.stage = "Codex: M7 after. Claude: M7 after restart. Do not reconnect MCP."; save()
    await waitFor(async () => { const text = await messages(); return text.includes("M7_CC_AFTER_RESTART") && text.includes("M7_CX_AFTER_RESTART") }, 24 * 60 * 60_000, "native relay recovery")
    state.stage = "Automated observations complete; human UI, refusal and reconnect confirmation still required"
    state.messages = await messages(); save()
  } catch (error) { state.stage = "M7 needs attention"; state.error = String(error); save() }
}
