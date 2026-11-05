// M11 manual driver (LLD 10 §10): shows one real desktop notice for an invitation, so the owner can see it with their
// own eyes. Everything is isolated: a temporary data directory, a free loopback port and the checkout's build. It never
// touches the installed MainSpace or its database, and it answers no native prompt; the only approval it records is the
// synthetic room owner opening its fixture room.
// Run from the repository root after `npm run build`:  npx tsx test-integration/helpers/manual-notice.ts
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { authHeaders, installCredentials, registerBody, registrationHeaders, startServer } from "./server.js"
import { ADAPTER_CLI } from "./universal.js"

const home = mkdtempSync(join(tmpdir(), "masp-m11-"))
const data = join(home, ".masp")
const server = await startServer({ dataDir: data })
const base = server.baseUrl
const step = (text: string) => console.log(`\n== ${text}`)
const post = async (path: string, headers: Record<string, string>, body: unknown) => {
  const res = await fetch(base + path, { method: "POST", headers, body: JSON.stringify(body) })
  return { status: res.status, body: await res.json() as Record<string, unknown> }
}
const notify = () => {
  const run = spawnSync(process.execPath, [ADAPTER_CLI, "notify", "--server", base], { encoding: "utf8", env: { ...process.env, MASP_DATA_DIR: data, MASP_NOTIFY_COMMAND: "" } })
  if (run.status !== 0) throw new Error("notify failed: " + run.stderr)
  return JSON.parse(run.stdout.trim()) as { enabled: boolean; shown: number }
}

let passed = false
try {
  for (const platform of ["opencode", "claude-code"] as const) installCredentials(base, home, platform)
  step(`Isolated MainSpace ${base} (data ${data})`)

  const owner = await post("/v1/agents", registrationHeaders(base, "opencode"), registerBody({ platform: "opencode", host_session_id: "m11-owner", handle: "@m11-owner", directory: join(home, "notice-demo") }))
  const peer = await post("/v1/agents", registrationHeaders(base, "claude-code"), registerBody({ platform: "claude-code", host_session_id: "m11-peer", handle: "@m11-peer", directory: join(home, "notice-demo"), host_version: "2.1.316" }))
  const ownerID = String(owner.body.agent_id), peerID = String(peer.body.agent_id)
  console.log(`Room owner @m11-owner (OpenCode, synthetic), invited session @m11-peer (Claude Code, synthetic): ${owner.status} ${peer.status}`)

  step("Check 1: the first check takes waiting invitations as its baseline and shows nothing")
  const first = notify()
  console.log(JSON.stringify(first))

  step("The synthetic owner opens a room and invites @m11-peer")
  const opened = await post("/v1/subspaces", authHeaders(base, ownerID, "opencode"), { agent_id: ownerID, purpose: "M11 private purpose (never shown in a notice)", members: [peerID] })
  const decided = await post(`/v1/approvals/${String(opened.body.approval_id)}/decision`, authHeaders(base, ownerID, "opencode"), { decision: "approve_once" })
  console.log(`room opened: ${decided.body.status}`)

  step("Check 2: one notice now. LOOK AT YOUR SCREEN: a small \"MASP invitation\" window in front of other windows (bottom-right on Windows) saying \"@m11-owner invited @m11-peer (Claude Code, notice-demo). Open that session to confirm.\" with only an OK button, plus the same entry in the notification list. Click OK to continue.")
  const second = notify()
  console.log(JSON.stringify(second))

  step("Check 3: the same invitation is not announced again")
  const third = notify()
  console.log(JSON.stringify(third))

  passed = first.shown === 0 && second.shown === 1 && third.shown === 0 && decided.body.status === "executed"
  step(passed
    ? "Automatic checks passed. M11 passes if exactly one MASP window appeared with that text, its only button was OK, and no second one followed."
    : "Automatic checks FAILED; see the output above.")
} finally {
  await server.stop()
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  console.log("Isolated server stopped and its temporary data removed.")
}
process.exitCode = passed ? 0 : 1
