import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterAll, beforeAll, expect, it } from "vitest"
import { authHeaders, post, registerBody, startServer, type RunningServer } from "../helpers/server.js"

// `masp-adapter dashboard`: the built adapter CLI asks the real server for a one-time sign-in code with owner.key, and the
// dashboard page trades it once for the owner cookie. No other caller can mint a code, a code works once, a foreign page
// cannot redeem one, and a machine without owner.key gets nothing.
const ADAPTER = resolve(__dirname, "../../packages/adapter/dist/cli.js")
let server: RunningServer

const dashboard = (dataDir: string) => spawnSync(process.execPath, [ADAPTER, "dashboard", "--no-open", "--server", server.baseUrl], { env: { ...process.env, MASP_DATA_DIR: dataDir, CI: "1" }, encoding: "utf8", timeout: 20_000 })
const redeem = (code: string, origin = server.baseUrl) => fetch(server.baseUrl + "/v1/auth/link/redeem", { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify({ code }) })

beforeAll(async () => { server = await startServer() })
afterAll(async () => { await server.stop() })

it("I53: the dashboard command opens a one-time owner sign-in that works once, for the owner only", async () => {
  const run = dashboard(server.dataDir)
  expect(run.status, run.stderr).toBe(0)
  const url = /(http:\/\/127\.0\.0\.1:\d+\/#login=([A-Za-z0-9_-]{20,100}))/.exec(run.stdout)
  expect(url, run.stdout).not.toBeNull()
  const code = url![2]!

  // A page on another origin cannot spend it.
  expect((await redeem(code, "http://evil.example")).status).toBe(403)

  const signedIn = await redeem(code)
  expect(signedIn.status).toBe(200)
  const cookie = /masp_owner=[^;]+/.exec(signedIn.headers.get("set-cookie") ?? "")?.[0]
  expect(signedIn.headers.get("set-cookie")).toMatch(/HttpOnly/i)
  expect(signedIn.headers.get("set-cookie")).toMatch(/Max-Age=34560000/)               // signed in for 400 days
  expect((await fetch(server.baseUrl + "/v1/events?limit=1", { headers: { cookie: cookie! } })).status).toBe(200)
  expect((await redeem(code)).status).toBe(401)                                         // once only

  // Only the owner mints codes: not an Agent, not an adapter, not an anonymous local process.
  const agent = (await post(server.baseUrl, registerBody({ host_session_id: "ses_i53" }))).json.agent_id as string
  const link = (headers: Record<string, string>) => fetch(server.baseUrl + "/v1/auth/link", { method: "POST", headers: { origin: server.baseUrl, ...headers } })
  expect((await link({ authorization: authHeaders(server.baseUrl, agent).authorization!, "x-masp-agent": agent })).status).toBe(403)
  expect((await link({ authorization: authHeaders(server.baseUrl, "adapter").authorization! })).status).toBe(403)
  expect((await link({})).status).toBe(403)

  // A data directory without owner.key gets no link and says why.
  const empty = mkdtempSync(join(tmpdir(), "masp-i53-"))
  try {
    const none = dashboard(empty)
    expect(none.status).toBe(1)
    expect(none.stdout).toContain("No owner key")
    expect(none.stdout).not.toContain("#login=")
  } finally { rmSync(empty, { recursive: true, force: true }) }

  // The page carries the sign-in step and its script parses.
  const html = await (await fetch(server.baseUrl + "/")).text()
  const script = /<script>([\s\S]*)<\/script>/.exec(html)?.[1] ?? ""
  expect(script).toContain("/v1/auth/link/redeem")
  expect(html).toContain("npx --yes @kfhfardin/masp-adapter dashboard")                 // the page says how to sign in
  expect(() => new Function(script)).not.toThrow()
})
