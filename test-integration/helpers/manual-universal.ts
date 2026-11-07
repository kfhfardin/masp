// M6: real host UI only. This driver never answers a native permission/elicitation request.
import { spawn } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { randomUUID } from "node:crypto"
import { fixtureHome, configureRegistry, executionCopy, localRegistry, runNode, VERSION } from "./universal.js"
import { findOpenCode, startOpenCode } from "./opencode.js"
import { authHeaders, freePort, startServer, waitFor } from "./server.js"
import { findExecutable } from "../../packages/adapter/src/install/process.js"

// The real Claude Code executable, as the universal installer finds it (CLAUDE_BIN, then PATH).
const findClaude = () => findExecutable("claude", process.env.CLAUDE_BIN)

const stateFile = process.argv[3]!
if (!stateFile) throw new Error("Supply --launch/--worker and a state-file path")
if (process.argv[2] === "--launch") {
  const child = spawn(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), "--worker", stateFile], { detached: true, stdio: "ignore", windowsHide: true })
  child.unref()
  await waitFor(async () => existsSync(stateFile) && (JSON.parse(readFileSync(stateFile, "utf8")) as { stage: string }).stage !== "installing", 240_000, "M6 native host readiness")
  console.log(readFileSync(stateFile, "utf8"))
} else {
  const { home, env } = fixtureHome()
  const state: Record<string, unknown> = { stage: "installing", home, version: VERSION, workerPID: process.pid }
  const save = () => writeFileSync(stateFile, JSON.stringify(state, null, 2))
  save()
  const port = await freePort(), base = `http://127.0.0.1:${port}`, data = join(home, ".masp")
  let server = await startServer({ port, dataDir: data })
  const registry = await localRegistry(home)
  configureRegistry(home, env, registry.url)
  let oc: Awaited<ReturnType<typeof startOpenCode>> | undefined
  let stopped = false
  const timer = setInterval(() => { if (existsSync(stateFile + ".stop")) void shutdown() }, 1000)
  async function shutdown() {
    if (stopped) return
    stopped = true
    clearInterval(timer)
    await oc?.stop()
    await server.stop()
    await registry.close()
    state.stage = "stopped; evidence retained"
    save()
    process.exit(0)
  }
  try {
    const openCodeBin = findOpenCode(), claudeBin = findClaude()
    if (!openCodeBin || !claudeBin) throw new Error("Both real host binaries are required")
    env.OPENCODE_BIN = openCodeBin
    env.CLAUDE_BIN = claudeBin
    const setup = await runNode(executionCopy(home), ["setup", "--server", base, "--no-service", "--no-watch", "--claude-transport", "relay"], env, home)
    if (setup.code !== 0) throw new Error(setup.err + setup.out)
    state.setup = JSON.parse(setup.out)
    const project = join(home, "project"), project2 = join(home, "project2"), configDir = join(home, ".config/opencode")
    for (const dir of [project, project2]) mkdirSync(dir, { recursive: true })
    oc = await startOpenCode({ home, project, project2, configDir, writeEmptyConfig() {}, writePluginConfig() {} }, env)
    await oc.activateLocation(project)
    const session = await oc.createSession("M6 universal installation — human confirmation", undefined, project)
    const ccSession = randomUUID(), launcher = join(data, "runtime/adapter-launcher.cjs")
    const registered = await runNode(launcher, ["hook"], { ...env, MASP_SERVER: base }, project2, JSON.stringify({ session_id: ccSession, hook_event_name: "SessionStart", source: "startup", cwd: project2, session_title: "M6 Claude relay" }))
    if (registered.code !== 0) throw new Error("Claude identity preparation failed")
    const rows = (await (await fetch(base + "/v1/agents?limit=100")).json() as { agents: { agent_id: string; host_session_id: string }[] }).agents
    const ccAgent = rows.find(row => row.host_session_id === ccSession)?.agent_id
    if (!ccAgent) throw new Error("Claude identity missing")
    const call = async (name: string, input: Record<string, unknown>): Promise<Record<string, unknown>> => {
      const response = await fetch(`${oc!.baseUrl}/api/rpc/masp/tool?location[directory]=${encodeURIComponent(project)}`, { method: "POST", headers: oc!.headers, body: JSON.stringify({ input: { sessionID: session.id, name, input } }) })
      const body = await response.json() as { data?: { output?: Record<string, unknown> } & Record<string, unknown>; output?: Record<string, unknown> }
      if (!response.ok) throw new Error(`Native tool failed: ${response.status}`)
      return (body.data?.output ?? body.output ?? body.data ?? body) as Record<string, unknown>
    }
    state.opencode = oc.baseUrl
    state.sessionID = session.id
    state.server = base
    state.stage = "OpenCode: approve creating the M6 room in the native UI"
    save()
    const room = await call("masp_subspace_open", { purpose: "M6 universal installer and Claude relay recovery", members: [ccAgent] })
    if (typeof room.subspace_id !== "string") throw new Error("OpenCode native creation did not complete")
    state.room = room.subspace_id
    state.ocBefore = await call("masp_subspace_say", { subspace_id: room.subspace_id, text: "M6_OC_READY" })
    state.ocField = await call("masp_field_set", { subspace_id: room.subspace_id, name: "m6_oc", type: "text", value: "ready" })
    const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'"
    const prompt = `This is approved M6 human testing. Use only MASP tools. Call masp_whoami, accept the invitation to ${room.subspace_id} using the native confirmation the user answers, then post M6_CC_READY and set text field m6_cc=ready. Stop. When the user later says continue M6 after the server restart, read this same room and post M6_CC_AFTER_RESTART without reconnecting MCP. Do not fabricate approval decisions or use shell/HTTP. Report whether you needed a new participation prompt after joining.`
    const terminal = join(home, "open-claude.ps1")
    writeFileSync(terminal, `$env:MASP_DATA_DIR=${quote(data)}\n$env:MASP_SERVER=${quote(base)}\nSet-Location ${quote(project2)}\n& ${quote(claudeBin)} --setting-sources= --settings ${quote(join(home, ".claude/settings.json"))} --strict-mcp-config --mcp-config ${quote(join(home, ".claude/.claude.json"))} --session-id ${quote(ccSession)} --name 'M6 Claude relay' --tools= --allowedTools 'mcp__masp__*' -- ${quote(prompt)}\n`)
    state.claudeLauncher = terminal
    state.claudeSessionID = ccSession
    state.stage = "Claude: launch terminal and approve joining through its native form"
    save()
    const messages = async () => {
      const view = await (await fetch(`${base}/v1/subspaces/${room.subspace_id}`, { headers: authHeaders(base) })).json() as { messages: { text: string }[] }
      return view.messages.map(message => message.text)
    }
    await waitFor(async () => (await messages()).includes("M6_CC_READY"), 24 * 60 * 60_000, "Claude human-approved message")
    state.stage = "Both hosts ready; create state-file.restart to test 45-second outage"
    save()
    await waitFor(async () => existsSync(stateFile + ".restart"), 24 * 60 * 60_000, "outage authorization")
    await server.stop()
    state.stage = "MainSpace stopped for 45 seconds; leave Claude and its MCP connection open"
    save()
    await new Promise(resolve => setTimeout(resolve, 45_000))
    server = await startServer({ port, dataDir: data })
    state.ocAfter = await call("masp_subspace_say", { subspace_id: room.subspace_id, text: "M6_OC_AFTER_RESTART" })
    state.stage = "Server recovered; tell Claude continue M6 without using /mcp"
    save()
    await waitFor(async () => (await messages()).includes("M6_CC_AFTER_RESTART"), 24 * 60 * 60_000, "Claude automatic relay recovery")
    state.messages = await messages()
    state.stage = "Evidence complete; awaiting human confirmation of native UI and no manual reconnect"
    save()
  } catch (error) {
    state.error = String(error)
    state.stage = "M6 needs attention"
    save()
  }
}
