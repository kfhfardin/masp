import { execFileSync } from "node:child_process"
import { join } from "node:path"
import { afterAll, beforeAll, expect, it } from "vitest"
import { fixtureFetch as fetch, authHeaders } from "../helpers/server.js"
import { get, post, registerBody, startServer, type RunningServer } from "../helpers/server.js"

const CLI = join(process.cwd(), "packages", "mainspace", "dist", "cli.js")
let server: RunningServer
let a: string, b: string

const masp = (...args: string[]) => {
  try {
    return { code: 0, out: execFileSync(process.execPath, [CLI, ...args, "--server", server.baseUrl], { env: { ...process.env, MASP_DATA_DIR: server.dataDir, MASP_SERVER: server.baseUrl }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30_000 }) }
  } catch (e) {
    const err = e as { status: number; stdout: string; stderr: string }
    return { code: err.status, out: err.stdout + err.stderr }
  }
}

beforeAll(async () => {
  server = await startServer()
  a = (await post(server.baseUrl, registerBody({ host_session_id: "ses_a", handle: "@opencode-aaa0", title: "A" }))).json.agent_id
  b = (await post(server.baseUrl, registerBody({ host_session_id: "ses_b", handle: "@opencode-bbb0", title: "B" }))).json.agent_id
})
afterAll(() => server.stop())

it("I27: masp send resolves a handle or id, creates the dispatch and can follow it; masp dispatches lists; ambiguity and unknown targets are errors", async () => {
  const sent = masp("send", "@opencode-aaa0", "move the OAuth callback", "to /auth/cb")
  expect(sent.code).toBe(0)
  expect(sent.out).toMatch(/^dsp_[0-9a-f-]+ → @opencode-aaa0 \(opencode\) · pending/)
  const id = sent.out.match(/^(dsp_[0-9a-f-]+)/)![1]!
  expect((await get(server.baseUrl, `/v1/dispatches/${id}`)).json).toMatchObject({ agent_id: a, text: "move the OAuth callback to /auth/cb", mode: "queue", sender: "prn_local" })

  const byID = masp("send", b, "for b", "--mode", "steer")
  expect(byID.code).toBe(0)
  expect(byID.out).toContain("@opencode-bbb0")
  expect((await get(server.baseUrl, `/v1/agents/${b}/dispatches`)).json.dispatches[0].mode).toBe("steer")

  expect(masp("send", "@nobody", "x").code).toBe(1)
  expect(masp("send", "@opencode-aaa0").code).toBe(2)                       // no text

  // Two inactive agents once shared a handle: ambiguous.
  const c = (await post(server.baseUrl, registerBody({ host_session_id: "ses_c", handle: "@opencode-ccc0", origin: "backfill", host_updated_at: 1_700_000_000_000 }))).json.agent_id
  const d = (await post(server.baseUrl, registerBody({ host_session_id: "ses_d", handle: "@opencode-ddd0", origin: "backfill", host_updated_at: 1_700_000_000_000 }))).json.agent_id
  for (const id of [c, d]) await fetch(`${server.baseUrl}/v1/agents/${id}/describe`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ handle: "@shared" }) })
  const amb = masp("send", "@shared", "who?")
  expect(amb.code).toBe(1)
  expect(amb.out).toContain("2 agents have used @shared")
  expect(amb.out).toContain(c)

  const list = masp("dispatches")
  expect(list.code).toBe(0)
  expect(list.out.split("\n").filter((l) => l.startsWith("dsp_"))).toHaveLength(2)
  expect(list.out.indexOf("@opencode-bbb0")).toBeLessThan(list.out.indexOf("@opencode-aaa0"))     // newest first
  expect(masp("dispatches", "--agent", "@opencode-aaa0").out.split("\n").filter((l) => l.startsWith("dsp_"))).toHaveLength(1)

  // --wait follows the dispatch to delivered and acknowledged. execFileSync blocks this thread, so the "adapter"
  // is a detached node process that delivers and acks the newest dispatch for A after a moment.
  const actor = `
    const b = ${JSON.stringify(server.baseUrl)}, a = ${JSON.stringify(a)}
    const headers = ${JSON.stringify(authHeaders(server.baseUrl, a))}
    await new Promise((r) => setTimeout(r, 2000))
    const { dispatches } = await (await fetch(b + "/v1/dispatches?state=pending&agent_id=" + a, { headers })).json()
    const id = dispatches[0].dispatch_id
    const post = (p, body) => fetch(b + p, { method: "POST", headers, body: JSON.stringify(body) })
    await post("/v1/dispatches/" + id + "/delivered", { agent_id: a, via: "opencode.synthetic" })
    await new Promise((r) => setTimeout(r, 1200))
    await post("/v1/dispatches/" + id + "/ack", { agent_id: a, note: "done by the fake adapter" })
  `
  const { spawn } = await import("node:child_process")
  const child = spawn(process.execPath, ["--input-type=module", "-e", actor], { detached: true, stdio: "ignore" })
  child.unref()
  const followed = masp("send", "@opencode-aaa0", "second one", "--wait", "15")
  expect(followed.code).toBe(0)
  expect(followed.out).toContain("delivered via opencode.synthetic")
  expect(followed.out).toContain("acknowledged: done by the fake adapter")
  const pending = masp("dispatches", "--pending").out
  expect(pending.split("\n").filter((l) => l.startsWith("dsp_"))).toHaveLength(2)   // the first one to A and B's steer one
  expect(pending).not.toContain("second one")
})
