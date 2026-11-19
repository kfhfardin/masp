import { spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"
import type { UsageSample, UsageWarningList } from "@masp/shared"
import { authHeaders, installCredentials, post, registerBody, startServer, waitFor } from "../helpers/server.js"
import { ok } from "../helpers/subspaces.js"
import { ADAPTER_CLI } from "../helpers/universal.js"

// LLD 13 §7.2 Codex step 5: a large turn followed by a stop longer than the warm window (shortened to 2 s) raises one
// `long_stop` warning and one local notice per idle period, in tokens only; nothing reaches the Agent. A conversation the host
// already compacted, and a one-hour cache (which gets cache_expiring instead), get none. The OS facility is replaced by a
// recording command, as in I48 and I59.
it("I67: a long stop after a large Codex turn gives one notice per idle period, in tokens only, and decides nothing", async () => {
  const home = mkdtempSync(join(tmpdir(), "masp-i67-"))
  const data = join(home, ".masp")
  const server = await startServer({ dataDir: data, env: { MASP_OPT_SWEEP_MS: "300", MASP_WARM_WINDOW_S: "2" } })
  try {
    installCredentials(server.baseUrl, home, "codex")
    const base = server.baseUrl, now = Date.now()
    const add = async (tag: string) => (await post(base, registerBody({ platform: "codex", host_session_id: `cx:${randomUUID()}:${randomUUID()}`, handle: "@codex-" + tag, model: { providerID: "openai", id: "gpt" }, host_version: "0.167.0" }))).json.agent_id as string
    const report = async (id: string, over: Partial<UsageSample>) => {
      const sample: UsageSample = { at: now - 3_000, provider: "openai", model: "gpt", input: 2_000, cache_write: 0, cache_read: 300_000, output: 50, reasoning: 0, kind: "turn", ...over }
      expect((await fetch(`${base}/v1/agents/${id}/usage`, { method: "POST", headers: authHeaders(base, id, "codex"), body: JSON.stringify({ cursor: 0, next: 1, samples: [sample] }) })).status).toBe(200)
    }
    const stopped = await add("i67s"), compacted = await add("i67c"), hour = await add("i67h")
    await report(stopped, {})
    await report(compacted, { kind: "compaction" })
    await report(hour, { cache_ttl_s: 3600 })

    const warnings = async () => (await (await fetch(`${base}/v1/usage/warnings`, { headers: authHeaders(base) })).json() as UsageWarningList).warnings.filter(w => w.rule === "long_stop")
    await waitFor(async () => (await warnings()).length > 0, 10_000, "long_stop from the timer")
    await new Promise(r => setTimeout(r, 1_500))                                // several more sweeps: once per idle period
    expect((await warnings()).map(w => w.agent_id)).toEqual([stopped])
    expect((await warnings())[0]!.detail).toMatchObject({ context: 302_000 })
    expect((await ok<{ dispatches: unknown[] }>(base, `/v1/dispatches?agent_id=${stopped}`)).dispatches).toEqual([])   // nothing reaches the Agent

    const shown = join(home, "notices.jsonl"), recorder = join(home, "record-notice.mjs")
    writeFileSync(recorder, `import { appendFileSync } from "node:fs"\nappendFileSync(${JSON.stringify(shown)}, JSON.stringify(process.argv.slice(2)) + "\\n")\n`)
    const notify = () => {
      const run = spawnSync(process.execPath, [ADAPTER_CLI, "notify", "--server", base], { encoding: "utf8", timeout: 30000,
        env: { ...process.env, HOME: home, USERPROFILE: home, MASP_DATA_DIR: data, MASP_NOTIFY_COMMAND: JSON.stringify([process.execPath, recorder]) } })
      expect(run.status, run.stderr).toBe(0)
      return JSON.parse(run.stdout.trim()) as { shown: number }
    }
    // The large context also raises LLD 12 large_context warnings, shown alongside; only the long stop is judged here.
    const notices = () => (existsSync(shown) ? readFileSync(shown, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l) as [string, string]) : []).filter(n => n[1].includes("has been idle"))
    expect(notify().shown).toBeGreaterThanOrEqual(1)
    await waitFor(async () => notices().length === 1, 10_000, "one recorded long-stop notice")
    const [title, body] = notices()[0]!
    expect(title).toBe("MASP usage warning")
    expect(body).toContain("@codex-i67s has been idle for")
    expect(body).toContain("302k-token conversation")
    expect(body).not.toMatch(/\$|USD|cost/i)                                     // tokens only, never prices
    expect(notify().shown).toBe(0)                                              // once
    expect(notices()).toHaveLength(1)

    // A new turn starts a new idle period, which gets its own notice.
    await fetch(`${base}/v1/agents/${stopped}/usage`, { method: "POST", headers: authHeaders(base, stopped, "codex"), body: JSON.stringify({ cursor: 1, next: 2, samples: [{ at: Date.now() - 2_500, provider: "openai", model: "gpt", input: 1_000, cache_write: 0, cache_read: 310_000, output: 50, reasoning: 0, kind: "turn" }] }) })
    await waitFor(async () => (await warnings()).length === 2, 10_000, "a second idle period")
  } finally { await server.stop(); rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) }
}, 90000)
