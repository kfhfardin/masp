import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"
import type { UsageSample, UsageWarningList } from "@masp/shared"
import { authHeaders, installCredentials, post, registerBody, startServer, waitFor } from "../helpers/server.js"
import { consented, ok } from "../helpers/subspaces.js"
import { ADAPTER_CLI } from "../helpers/universal.js"

// LLD 12 §6 cache_expiring and §9.6 held messages: owner channels only. Each local notice is shown once, carries no room
// content, and decides nothing. The OS facility is replaced by a recording command, as in I48.
it("I59: cache_expiring and the held-message notice are each shown once, carry no room content, and decide nothing", async () => {
  const home = mkdtempSync(join(tmpdir(), "masp-i59-"))
  const data = join(home, ".masp")
  const server = await startServer({ dataDir: data, env: { MASP_OPT_SWEEP_MS: "300", MASP_HELD_NOTICE_S: "1" } })
  try {
    installCredentials(server.baseUrl, home, "opencode")
    const base = server.baseUrl, now = Date.now()
    const add = async (id: string) => (await post(base, registerBody({ host_session_id: id, handle: "@opencode-" + id.slice(-4) }))).json.agent_id as string
    const a = await add("ses_i59_long"), owner = await add("ses_i59_ownr"), b = await add("ses_i59_held")

    // A 1-hour cache whose last request was 57 minutes ago, with a context above the compaction floor: about to expire.
    const sample: UsageSample = { at: now - 57 * 60_000, provider: "anthropic", model: "m", input: 0, cache_write: 0, cache_read: 300_000, output: 10, reasoning: 0, kind: "turn", cache_ttl_s: 3600 }
    expect((await fetch(`${base}/v1/agents/${a}/usage`, { method: "POST", headers: authHeaders(base, a, "opencode"), body: JSON.stringify({ cursor: 0, next: 1, samples: [sample] }) })).status).toBe(200)
    const warnings = async () => (await (await fetch(`${base}/v1/usage/warnings`, { headers: authHeaders(base) })).json() as UsageWarningList).warnings
    await waitFor(async () => (await warnings()).some(w => w.agent_id === a && w.rule === "cache_expiring"), 10_000, "cache_expiring from the timer")
    await new Promise(r => setTimeout(r, 1_000))                                // several more sweeps: once per idle period
    expect((await warnings()).filter(w => w.rule === "cache_expiring")).toHaveLength(1)
    expect((await ok<{ dispatches: unknown[] }>(base, `/v1/dispatches?agent_id=${a}`)).dispatches).toEqual([])   // nothing reaches the Agent

    // A room message held for a member that is not taking it.
    const purpose = "I59 room purpose that must stay private", text = "I59 message text that must stay private"
    const room = await consented<{ subspace_id: string }>(base, "/v1/subspaces", { agent_id: owner, purpose, members: [b] })
    await consented(base, `/v1/subspaces/${room.subspace_id}/invitations/answer`, { agent_id: b, answer: "accept" })
    await ok(base, `/v1/subspaces/${room.subspace_id}/messages`, { agent_id: owner, text })
    // LLD 14 §13.8: a continuous room's message that MASP delivers itself (it may wake an OpenCode session) is not announced.
    const auto = await consented<{ subspace_id: string }>(base, "/v1/subspaces", { agent_id: owner, purpose: "I59 continuous", members: [b] })
    await consented(base, `/v1/subspaces/${auto.subspace_id}/invitations/answer`, { agent_id: b, answer: "accept" })
    await ok(base, `/v1/subspaces/${auto.subspace_id}/fields/mode`, { agent_id: owner, type: "text", value: "continuous" }, "PUT")
    await ok(base, `/v1/subspaces/${auto.subspace_id}/messages`, { agent_id: owner, text: "I59 delivered by MASP itself" })
    await new Promise(r => setTimeout(r, 1_500))
    const adapter = { authorization: "Bearer " + readFileSync(join(data, "adapter-opencode.key"), "utf8").trim() }
    const held = await (await fetch(`${base}/v1/usage/held?platform=opencode`, { headers: adapter })).json() as { held: { agent_id: string; count: number }[] }
    expect(held.held).toEqual([expect.objectContaining({ agent_id: b, count: 1, ended: false })])
    expect(typeof (held.held[0] as { space?: unknown }).space).toBe("string")
    expect(JSON.stringify(held)).not.toContain(text)
    expect((await fetch(`${base}/v1/usage/held?platform=codex`, { headers: adapter })).status).toBe(403)
    expect((await fetch(`${base}/v1/usage/held?platform=opencode`, { headers: authHeaders(base, b, "opencode") })).status).toBe(403)

    const shown = join(home, "notices.jsonl"), recorder = join(home, "record-notice.mjs")
    writeFileSync(recorder, `import { appendFileSync } from "node:fs"\nappendFileSync(${JSON.stringify(shown)}, JSON.stringify(process.argv.slice(2)) + "\\n")\n`)
    const notify = () => {
      const run = spawnSync(process.execPath, [ADAPTER_CLI, "notify", "--server", base], { encoding: "utf8", timeout: 30000,
        env: { ...process.env, HOME: home, USERPROFILE: home, MASP_DATA_DIR: data, MASP_NOTIFY_COMMAND: JSON.stringify([process.execPath, recorder]) } })
      expect(run.status, run.stderr).toBe(0)
      return JSON.parse(run.stdout.trim()) as { shown: number }
    }
    const notices = () => existsSync(shown) ? readFileSync(shown, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l) as [string, string]) : []
    expect(notify().shown).toBe(2)
    await waitFor(async () => notices().length === 2, 10_000, "two recorded notices")
    const all = JSON.stringify(notices())
    expect(notices().map(n => n[0]).sort()).toEqual(["MASP room messages waiting", "MASP usage warning"])
    expect(all).toContain("@opencode-long")
    expect(all).toContain("expires in about")
    expect(all).toContain("1 room message is waiting for @opencode-held")
    expect(all).not.toContain(text)
    expect(all).not.toContain(purpose)
    expect(notify().shown).toBe(0)                                              // each once
    // LLD 14 §13.8: after the host ended the session its notice is shown once more, naming where to go, and then not repeated.
    expect((await fetch(`${base}/v1/agents/${b}/activity`, { method: "POST", headers: authHeaders(base, b, "opencode"), body: JSON.stringify({ ended: true }) })).status).toBe(200)
    const ended = await (await fetch(`${base}/v1/usage/held?platform=opencode`, { headers: adapter })).json() as { held: { ended?: boolean }[] }
    expect(ended.held).toEqual([expect.objectContaining({ ended: true })])
    expect(notify().shown).toBe(1)
    await waitFor(async () => notices().length === 3, 10_000, "the ended session's notice")
    expect(notices()[2]![1]).toContain("(OpenCode")
    expect(notify().shown).toBe(0)
    // It decided nothing: the message is still waiting for the member's next turn.
    expect((await ok<{ dispatches: { delivered_at: number | null; kind: string; subspace_id: string | null }[] }>(base, `/v1/dispatches?state=pending&agent_id=${b}`)).dispatches.filter(d => d.kind === "message" && d.subspace_id === room.subspace_id)).toHaveLength(1)
  } finally { await server.stop(); rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) }
}, 90000)
