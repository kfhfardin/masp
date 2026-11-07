// M5 manual driver. It never answers a native prompt. The owner uses the real OpenCode web UI
// and Claude terminal; the synthetic room owner is only fixture setup, not a participating host.
import { spawn, execFileSync } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { randomUUID } from "node:crypto"
import { makeHome, startOpenCode } from "./opencode.js"
import { authHeaders, registrationHeaders, registerBody, startServer, waitFor } from "./server.js"
import { patchHostConfig } from "../../packages/adapter/src/hosts/config.js"

const stateFile = process.argv[3]!
if (process.argv[2] === "--launch") {
  const worker = spawn(process.execPath, [fileURLToPath(import.meta.url), "--worker", stateFile], { detached: true, stdio: "ignore", windowsHide: true })
  worker.unref()
  await waitFor(async () => existsSync(stateFile), 60000, "manual fixtures to start")
  console.log(readFileSync(stateFile, "utf8"))
} else {
  const home = makeHome()
  const server = await startServer({ dataDir: join(home.home, ".masp") })
  home.writePluginConfig(server.baseUrl)
  const oc = await startOpenCode(home)
  let stopped = false
  const state: Record<string, unknown> = { workerPID: process.pid, home: home.home, server: server.baseUrl, opencode: oc.baseUrl, stage: "starting" }
  const save = () => writeFileSync(stateFile, JSON.stringify(state, null, 2))
  const shutdown = async () => {
    if (stopped) return
    stopped = true
    clearInterval(timer)
    await oc.stop()
    await server.stop()
    state.stage = "stopped; retained isolated evidence"
    save()
    process.exit(0)
  }
  const timer = setInterval(() => { if (existsSync(stateFile + ".stop")) void shutdown() }, 1000)
  try {
    await oc.activateLocation(home.project)
    const session = await oc.createSession("M5 — decline first join, approve second")
    state.sessionID = session.id
    const agentRows = async () => (await (await fetch(server.baseUrl + "/v1/agents?limit=100")).json() as { agents: { agent_id: string; host_session_id: string }[] }).agents
    await waitFor(async () => (await agentRows()).some(a => a.host_session_id === session.id), 10000, "OpenCode registration")
    const ocAgent = (await agentRows()).find(a => a.host_session_id === session.id)!.agent_id
    const ccSession = randomUUID(), ccDir = join(server.dataDir, "claude-code")
    mkdirSync(ccDir, { recursive: true })
    const hook = join(ccDir, "hook.js")
    copyFileSync(join(process.cwd(), "packages/adapter/dist/adapters/claude-code/hook.js"), hook)
    writeFileSync(join(ccDir, "meta.json"), JSON.stringify({ server: server.baseUrl, hostVersion: "manual-M5" }))
    writeFileSync(join(ccDir, "auth.json"), JSON.stringify({ server: server.baseUrl, token: readFileSync(join(server.dataDir, "adapter-claude-code.key"), "utf8").trim() }), { mode: 0o600 })
    const settings = join(home.home, "claude-settings.json"), mcp = join(home.home, "claude-mcp.json")
    // The installer's own hook layout (events, sync/async, timeouts). The copied hook takes the launcher's place; it ignores the
    // launcher's "hook" action argument.
    writeFileSync(settings, patchHostConfig("claude-code", undefined, { data: server.dataDir, server: server.baseUrl, plugin: "", launcher: hook, node: process.execPath, transport: "http" }))
    writeFileSync(mcp, JSON.stringify({ mcpServers: { masp: { type: "http", url: server.baseUrl + "/mcp" } } }))
    // Reserve the exact native session before issuing its invitation; real SessionStart will replay it.
    execFileSync(process.execPath, [hook], { env: { ...process.env, MASP_DATA_DIR: server.dataDir, MASP_SERVER: server.baseUrl }, input: JSON.stringify({ session_id: ccSession, cwd: home.project2, hook_event_name: "SessionStart", source: "startup", session_title: "M5 Claude native consent" }), stdio: ["pipe", "ignore", "ignore"] })
    const ccAgent = (await agentRows()).find(a => a.host_session_id === ccSession)!.agent_id
    const registered = await fetch(server.baseUrl + "/v1/agents", { method: "POST", headers: registrationHeaders(server.baseUrl), body: JSON.stringify(registerBody({ host_session_id: "M5-fixture-owner", handle: "@m5-fixture-owner" })) })
    const owner = (await registered.json() as { agent_id: string }).agent_id
    const headers = authHeaders(server.baseUrl, owner)
    const proposed = await fetch(server.baseUrl + "/v1/subspaces", { method: "POST", headers, body: JSON.stringify({ agent_id: owner, purpose: "M5 native human permission check", members: [ocAgent, ccAgent] }) })
    const proposal = await proposed.json() as { approval_id: string }
    await fetch(`${server.baseUrl}/v1/approvals/${proposal.approval_id}/decision`, { method: "POST", headers, body: JSON.stringify({ decision: "approve_once" }) })
    const completed = await (await fetch(`${server.baseUrl}/v1/approvals/${proposal.approval_id}`, { headers })).json() as { result: { subspace_id: string } }
    const room = completed.result.subspace_id
    const quote = (s: string) => "'" + s.replaceAll("'", "''") + "'"
    const prompt = `This is the M5 manual MASP permission check. Use only MASP tools. Call masp_whoami. Accept invitation to ${room}; the user will decline the first consent form. Retry acceptance exactly once with a fresh call, so the user can approve the second form. Then send two messages M5_CC_ONE and M5_CC_TWO and set field cc_status=text:ready; these must not need more consent prompts. Stop and report. Never fabricate an approval response, use shell, or call private HTTP routes.`
    const launcher = join(home.home, "open-claude.ps1")
    writeFileSync(launcher, `$env:MASP_DATA_DIR = ${quote(server.dataDir)}\n$env:MASP_SERVER = ${quote(server.baseUrl)}\nSet-Location ${quote(home.project2)}\n& claude --setting-sources= --settings ${quote(settings)} --strict-mcp-config --mcp-config ${quote(mcp)} --session-id ${quote(ccSession)} --name "M5 native consent" --tools= --allowedTools "mcp__masp__*" -- ${quote(prompt)}\n`)
    state.claudeLauncher = launcher
    state.claudeSessionID = ccSession
    state.room = room
    state.opencodeAgent = ocAgent
    state.claudeAgent = ccAgent
    state.stage = "OpenCode: decline the first participation prompt"
    save()
    const tool = async (name: string, input: Record<string, unknown>) => {
      const response = await fetch(`${oc.baseUrl}/api/rpc/masp/tool?location[directory]=${encodeURIComponent(home.project)}`, { method: "POST", headers: oc.headers, body: JSON.stringify({ input: { sessionID: session.id, name, input } }) })
      const body = await response.json() as { data?: { output?: Record<string, unknown> } & Record<string, unknown>; output?: Record<string, unknown> }
      return { ok: response.ok, body: body.data?.output ?? body.output ?? body.data ?? body }
    }
    const first = await tool("masp_subspace_accept", { subspace_id: room })
    state.firstJoin = first
    if (first.ok && first.body.relation === "member") throw new Error("First join was approved; decline-first scenario needs repeating")
    state.stage = "OpenCode: approve the second participation prompt"
    save()
    const second = await tool("masp_subspace_accept", { subspace_id: room })
    state.secondJoin = second
    if (!second.ok || second.body.relation !== "member") throw new Error("Second join did not complete")
    state.messageOne = await tool("masp_subspace_say", { subspace_id: room, text: "M5_OC_ONE" })
    state.messageTwo = await tool("masp_subspace_say", { subspace_id: room, text: "M5_OC_TWO" })
    state.field = await tool("masp_field_set", { subspace_id: room, name: "oc_status", type: "text", value: "ready" })
    state.stage = "OpenCode conversation complete; waiting for Claude to join before sharing its secret"
    save()
    await waitFor(async () => {
      const view = await (await fetch(`${server.baseUrl}/v1/subspaces/${room}`, { headers: authHeaders(server.baseUrl) })).json() as { members: { id: string; ended_at: number | null }[] }
      return view.members.some(m => m.id === ccAgent && m.ended_at === null)
    }, 600000, "human-approved Claude participation")
    state.stage = "OpenCode: approve the separate redacted secret prompt"
    save()
    state.secretPut = await tool("masp_secret_put", { subspace_id: room, name: "m5_token", value: "M5-synthetic-only", for: ccAgent })
    if (!(state.secretPut as { ok: boolean; body: Record<string, unknown> }).ok || (state.secretPut as { body: Record<string, unknown> }).body.error) throw new Error("Secret sharing did not complete")
    state.stage = "OpenCode complete; Claude: decline first join, approve second, then ask it to take m5_token"
    save()
  } catch (error) {
    state.error = String(error)
    state.stage = "manual check needs attention"
    save()
  }
}
