// Resume M6's retained sessions after a test-host exit; never answers native prompts.
import { readFileSync, writeFileSync, existsSync } from "node:fs"
import { join } from "node:path"
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { startOpenCode } from "./opencode.js"
import { startServer, waitFor } from "./server.js"

const file = process.argv[3]!
if (process.argv[2] === "--launch") {
  const initial = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>
  initial.interruptedAttempt = { stage: initial.stage, error: initial.error }
  delete initial.error
  initial.stage = "recovery starting"
  writeFileSync(file, JSON.stringify(initial, null, 2))
  const child = spawn(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), "--worker", file], { detached: true, stdio: "ignore", windowsHide: true })
  child.unref()
  await waitFor(async () => String((JSON.parse(readFileSync(file, "utf8")) as { stage: string }).stage).startsWith("Server recovered"), 120000, "recovered M6 hosts")
  console.log(readFileSync(file, "utf8"))
} else {
const state = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>
const home = String(state.home), data = join(home, ".masp"), base = String(state.server)
const prior = { stage: state.stage, error: state.error, endedAt: Date.now() }
state.interruptedAttempt ??= prior
delete state.error
state.workerPID = process.pid
const save = () => writeFileSync(file, JSON.stringify(state, null, 2))
const project = join(home, "project"), project2 = join(home, "project2"), configDir = join(home, ".config/opencode")
const oc = await startOpenCode({ home, project, project2, configDir, writeEmptyConfig() {}, writePluginConfig() {} }, { MASP_DATA_DIR: data, MASP_SERVER: base })
oc.proc.stderr?.on("data", data => { state.lastHostStderr = String(data).slice(-2000) })
oc.proc.stdout?.on("data", () => {})
oc.proc.on("exit", (code, signal) => { state.hostExit = { code, signal, at: Date.now() }; save() })
await oc.activateLocation(project)
state.opencode = oc.baseUrl
state.stage = "Recovered test OpenCode; repeating the 45-second backend outage"
save()
const ownedPID = Number(readFileSync(join(data, "masp.pid"), "utf8"))
try { process.kill(ownedPID) } catch { /* Already stopped with the interrupted driver. */ }
await waitFor(() => fetch(base + "/healthz").then(() => false).catch(() => true), 10000, "old test server stop")
await new Promise(resolve => setTimeout(resolve, 45000))
const server = await startServer({ dataDir: data, port: Number(new URL(base).port) })
const response = await fetch(`${oc.baseUrl}/api/rpc/masp/tool?location[directory]=${encodeURIComponent(project)}`, { method: "POST", headers: oc.headers, body: JSON.stringify({ input: { sessionID: state.sessionID, name: "masp_subspace_say", input: { subspace_id: state.room, text: "M6_OC_AFTER_RESTART" } } }) })
state.ocAfter = await response.json()
if (!response.ok || !JSON.stringify(state.ocAfter).includes("message_id")) throw new Error("OpenCode post-restart write failed")
state.stage = "Server recovered; tell Claude continue M6 without using /mcp"
save()
console.log(JSON.stringify({ stage: state.stage, opencode: oc.baseUrl }))
const timer = setInterval(() => {
  if (existsSync(file + ".stop")) void (async () => { clearInterval(timer); await oc.stop(); await server.stop(); state.stage = "stopped; evidence retained"; save(); process.exit(0) })()
}, 1000)
const headers = { authorization: "Bearer " + readFileSync(join(data, "owner.key"), "utf8").trim(), origin: base }
await waitFor(async () => {
  const view = await (await fetch(`${base}/v1/subspaces/${state.room}`, { headers })).json() as { messages: { text: string }[] }
  state.messages = view.messages.map(message => message.text)
  return view.messages.some(message => message.text === "M6_CC_AFTER_RESTART")
}, 24 * 60 * 60_000, "Claude after-outage message")
state.stage = "Evidence complete; awaiting human confirmation of native UI and no manual reconnect"
save()
console.log(JSON.stringify({ stage: state.stage, messages: state.messages }))
}
