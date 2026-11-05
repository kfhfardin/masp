import { expect, it } from "vitest"
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import { PLATFORM_LABEL } from "@masp/adapter-core"
import { Platform } from "@masp/shared"
import { harnesses } from "../harness/index.js"
import { consentedTool } from "../harness/harness.js"
import { authHeaders, startServer, waitFor } from "../helpers/server.js"
import { ADAPTER_CLI } from "../helpers/universal.js"

// LLD 10 §10: an idle Claude Code or Codex session cannot be asked when an invitation arrives, so the adapter's local
// worker tells the user. Invitations only, once each, metadata only, never a decision. The OS facility is replaced by a
// recording command so the test sees exactly what would be shown.
for (const h of harnesses) it.skipIf(!h.available())(`I48 [${h.platform}]: a new invitation shows one local notice and decides nothing`, async () => {
  const rig = await h.open()
  const data = join(rig.home, ".masp")
  const server = await startServer({ dataDir: data })
  try {
    await rig.install(server.baseUrl)
    const a = await rig.openSession("Notice owner"), b = await rig.openSession("Notice peer")
    const rows = async () => (await (await fetch(server.baseUrl + "/v1/agents?limit=100")).json() as { agents: { agent_id: string; handle: string; host_session_id: string; directory: string }[] }).agents
    await waitFor(async () => (await rows()).length >= 2, 15000, "thread registrations")
    const aRow = (await rows()).find(r => r.host_session_id === a.id)!, bRow = (await rows()).find(r => r.host_session_id === b.id)!
    for (const s of [a, b]) await rig.allowAllTools(s)

    // The route answers only this platform's own adapter credential.
    const list = (headers: Record<string, string>) => fetch(`${server.baseUrl}/v1/invitations?platform=${h.platform}`, { headers })
    const adapterKey = (p: string) => ({ authorization: "Bearer " + readFileSync(join(server.dataDir, `adapter-${p}.key`), "utf8").trim() })
    expect((await list(authHeaders(server.baseUrl))).status).toBe(403)
    expect((await list({})).status).toBe(401)
    const other = Platform.options.find(p => p !== h.platform)!
    expect((await list(adapterKey(other))).status).toBe(403)
    expect(await (await list(adapterKey(h.platform))).json()).toEqual({ invitations: [] })

    const shown = join(rig.home, "notices.jsonl"), recorder = join(rig.home, "record-notice.mjs")
    writeFileSync(recorder, `import { appendFileSync } from "node:fs"\nappendFileSync(${JSON.stringify(shown)}, JSON.stringify(process.argv.slice(2)) + "\\n")\n`)
    const notify = (...args: string[]) => {
      const run = spawnSync(process.execPath, [ADAPTER_CLI, "notify", ...args, "--server", server.baseUrl], { encoding: "utf8", timeout: 30000,
        env: { ...process.env, HOME: rig.home, USERPROFILE: rig.home, MASP_DATA_DIR: data, MASP_NOTIFY_COMMAND: JSON.stringify([process.execPath, recorder]) } })
      expect(run.status, run.stderr).toBe(0)
      return run.stdout.trim()
    }
    const notices = () => existsSync(shown) ? readFileSync(shown, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l) as [string, string]) : []

    expect(JSON.parse(notify())).toEqual({ enabled: true, shown: 0 })
    const purpose = "Notice room purpose that must stay private"
    const room = await consentedTool(rig, a, "masp_subspace_open", { purpose, members: [bRow.agent_id] })
    const subspace_id = String(room.subspace_id)
    expect(subspace_id).toMatch(/^sub_/)

    expect(JSON.parse(notify())).toEqual({ enabled: true, shown: 1 })
    // The notice is shown without the worker waiting for it, so the recording lands a moment later.
    await waitFor(async () => notices().length > 0, 10000, "the recorded notice")
    expect(notices()).toEqual([["MASP invitation", `${aRow.handle} invited ${bRow.handle} (${PLATFORM_LABEL[h.platform]}, ${basename(bRow.directory)}). Open that session to confirm.`]])
    expect(JSON.stringify(notices())).not.toContain(purpose)
    expect(JSON.parse(notify())).toEqual({ enabled: true, shown: 0 })

    // Scope: room messages and owner dispatches never produce a notice.
    await consentedTool(rig, a, "masp_subspace_say", { subspace_id, text: "a room message" })
    const sent = await fetch(`${server.baseUrl}/v1/agents/${bRow.agent_id}/dispatches`, { method: "POST", headers: authHeaders(server.baseUrl), body: JSON.stringify({ text: "an owner dispatch" }) })
    expect(sent.status).toBe(201)
    expect(JSON.parse(notify())).toEqual({ enabled: true, shown: 0 })

    // A notice decides nothing: the invitation is still waiting for the user's native confirmation.
    const view = await (await fetch(`${server.baseUrl}/v1/subspaces/${subspace_id}`, { headers: authHeaders(server.baseUrl) })).json() as { members: { id: string; ended_at: number | null }[] }
    expect(view.members.some(m => m.id === bRow.agent_id)).toBe(false)
    expect(((await (await list(adapterKey(h.platform))).json()) as { invitations: { subspace_id: string }[] }).invitations.map(i => i.subspace_id)).toEqual([subspace_id])

    // Turned off: a further invitation shows nothing.
    expect(notify("off")).toContain("off")
    await consentedTool(rig, a, "masp_subspace_open", { purpose: "Second notice room", members: [bRow.agent_id] })
    expect(JSON.parse(notify())).toEqual({ enabled: false, shown: 0 })
    await new Promise(r => setTimeout(r, 1000))
    expect(notices()).toHaveLength(1)
  } finally { await server.stop(); await rig.close() }
}, 150000)
