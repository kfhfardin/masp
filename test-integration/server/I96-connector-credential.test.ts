import { spawn } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterAll, beforeAll, expect, it } from "vitest"
import { authHeaders, startServer, type RunningServer } from "../helpers/server.js"
import { asOwner, fakeEntry, hostHome, registerAgent, shareAs, type HostHome } from "../helpers/connectors.js"

// LLD 15 §16 phase 2 step 2 (owner 2026-12-10, "Replace a connector key", I96 approved): the owner replaces a shared
// connector's key without sharing it again, by `masp connector secret` and by the route the dashboard uses. The next
// call uses the new key; a value the connector does not come up with changes nothing; the host's old key does not come
// back by a share; an Agent cannot replace one; no route, page, log or ledger row has a value.
const OLD = "i96-old-key-3b7d", NEW = "i96-new-key-91ac", BAD = "i96-bad-key-5e20"
const CLI = join(process.cwd(), "packages", "mainspace", "dist", "cli.js")
let server: RunningServer
let hosts: HostHome
let agent: string
let output = ""
const base = () => server.baseUrl
const failFile = () => join(hosts.home, "fail-key")

const where = async () => {
  const r = await fetch(base() + "/v1/connectors/call", { method: "POST", headers: authHeaders(base(), agent, "claude-code"), body: JSON.stringify({ connector: "notes", tool: "where" }) })
  const body = await r.json() as { content: { text: string }[] }
  return (JSON.parse(body.content.at(-1)!.text) as { key: string }).key
}
// `masp connector secret` with the value on stdin, as a pipe gives it: never an argument.
const secretCli = (slot: string, value: string) => new Promise<{ code: number | null; out: string }>((resolve) => {
  const child = spawn(process.execPath, [CLI, "connector", "secret", "notes", slot, "--server", base()], { env: { ...process.env, MASP_DATA_DIR: server.dataDir, MASP_SERVER: base() } })
  let out = ""
  child.stdout.on("data", (d) => { out += String(d) })
  child.stderr.on("data", (d) => { out += String(d) })
  child.on("close", (code) => resolve({ code, out }))
  child.stdin.end(value + "\n")
})

beforeAll(async () => {
  hosts = hostHome()
  hosts.claude({ Notes: fakeEntry(hosts.log, ["where", "echo"], { env: { FAKE_KEY: OLD }, args: [`--fail-key-file=${join(hosts.home, "fail-key")}`] }) })
  writeFileSync(failFile(), BAD)
  server = await startServer({ env: { ...hosts.env, MASP_SHARE_MIN_AGE_S: "0" } })
  server.proc.stdout?.on("data", (d) => { output += String(d) })
  server.proc.stderr?.on("data", (d) => { output += String(d) })
  agent = await registerAgent(base(), "claude-code", "i96-a", "C:/src/i96")
  expect(await shareAs(base(), agent, "claude-code", { name: "Notes" })).toMatchObject({ status: 200, body: { result: "shared", name: "notes", revision: 1 } })
}, 120_000)
afterAll(async () => { await server.stop() })

it("I96: the owner replaces a connector's key without sharing again; the next call uses it and no surface shows it", async () => {
  expect(await where()).toBe(OLD)

  // By the command line: prompted for (here on stdin), never an argument.
  const replaced = await secretCli("FAKE_KEY", NEW)
  expect(replaced).toMatchObject({ code: 0 })
  expect(replaced.out).toContain("FAKE_KEY replaced; revision 2")
  expect(replaced.out).not.toContain(NEW)
  expect(await where()).toBe(NEW)
  expect((await secretCli("FAKE_KEY", NEW)).out).toContain("already holds that value")

  // By the route the dashboard uses: a value the connector does not come up with changes nothing.
  const put = (slot: string, value: unknown, headers = authHeaders(base())) => fetch(`${base()}/v1/connectors/notes/credentials/${encodeURIComponent(slot)}`, { method: "PUT", headers, body: JSON.stringify({ value }) })
  const bad = await put("FAKE_KEY", BAD)
  expect(bad.status).toBe(502)
  expect(await bad.json()).toEqual({ error: "CONNECTOR_UNAVAILABLE" })
  expect(await where()).toBe(NEW)
  expect((await put("OTHER", NEW)).status).toBe(400)
  expect((await put("FAKE_KEY", 7)).status).toBe(400)
  expect((await put("oauth:access_token", NEW)).status).toBe(409)
  // An Agent's credential, or none, cannot replace a key.
  expect((await put("FAKE_KEY", OLD, authHeaders(base(), agent, "claude-code"))).status).toBeGreaterThanOrEqual(401)
  expect((await put("FAKE_KEY", OLD, { "content-type": "application/json", origin: base() })).status).toBeGreaterThanOrEqual(401)
  expect(await where()).toBe(NEW)

  // The host's entry still holds the old key: a share does not put it back over the owner's.
  expect(await shareAs(base(), agent, "claude-code", { name: "Notes" })).toMatchObject({ status: 409, body: { error: "OWNER_DISABLED" } })
  expect(await where()).toBe(NEW)

  // Recorded by slot name; the dashboard offers it; no route, page, log or ledger row holds a value, and the database only sealed copies.
  const events = (await asOwner(base(), "/v1/events?limit=500")).body as { events: { type: string; payload: Record<string, unknown> }[] }
  expect(events.events.filter((e) => e.type === "connector.credential_replaced").map((e) => e.payload.slot)).toEqual(["FAKE_KEY"])
  const page = await (await fetch(base() + "/", { headers: authHeaders(base()) })).text()
  expect(page).toContain("Replace key")
  const everything = JSON.stringify([events, (await asOwner(base(), "/v1/connectors")).body, (await asOwner(base(), "/v1/connectors/shares?since=1h")).body]) + page + output
    + readFileSync(join(server.dataDir, "masp.db")).toString("latin1")
  for (const value of [OLD, NEW, BAD]) expect(everything).not.toContain(value)
}, 180_000)
