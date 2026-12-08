import { execFile } from "node:child_process"
import { join } from "node:path"
import { promisify } from "node:util"
import { afterAll, beforeAll, expect, it } from "vitest"
import { authHeaders, startServer, type RunningServer } from "../helpers/server.js"
import { asOwner, fakeEntry, hostHome, registerAgent, shareAs, type HostHome } from "../helpers/connectors.js"

// LLD 15 §6.2 and §6.7, through HTTP on the real server with a real (fake) MCP connector registered in a fixture host
// configuration: the share route and every owner route of the connector catalog. An Agent's credential is refused on each
// owner route, and no route returns a credential value.
const SECRET = "i74-secret-value-7c1e"
const CLI = join(process.cwd(), "packages", "mainspace", "dist", "cli.js")
let server: RunningServer
let hosts: HostHome
let a: string, b: string
const base = () => server.baseUrl
type Listing = { name: string; state: string; scope: string | null; revision: number; tools: string[]; slots: string[]; category: string; owner_block: string; owner_ceiling: string | null; overrides: unknown[]; revisions: unknown[]; shared_by: string }
const listing = async () => ((await asOwner(base(), "/v1/connectors")).body.connectors as Listing[])[0]!
// Not execFileSync: a blocked test thread cannot see the server close an idle connection, and the next request fails.
const cli = async (...args: string[]) => {
  try { return { code: 0, out: (await promisify(execFile)(process.execPath, [CLI, "connector", ...args, "--server", base()], { env: { ...process.env, MASP_DATA_DIR: server.dataDir, MASP_SERVER: base() }, encoding: "utf8", timeout: 60_000 })).stdout } }
  catch (e) { const err = e as { code: number; stdout: string; stderr: string }; return { code: err.code, out: err.stdout + err.stderr } }
}

beforeAll(async () => {
  hosts = hostHome()
  hosts.claude({ Notes: fakeEntry(hosts.log, ["read_note", "write_note"], { env: { NOTES_KEY: SECRET } }) })
  server = await startServer({ env: { ...hosts.env, MASP_SHARE_MIN_AGE_S: "0" } })
  a = await registerAgent(base(), "claude-code", "i74-a", "C:/src/i74")
  b = await registerAgent(base(), "codex", "i74-b", "C:/src/i74-other")
})
afterAll(async () => { await server.stop() })

it("I74a: a share takes a name and a scope only, from the Agent its host's adapter is bound to or from the owner", async () => {
  // A request that carries its own definition, or names nobody, is refused whole.
  expect((await shareAs(base(), a, "claude-code", { name: "Notes", command: "node", args: ["x.js"] })).status).toBe(400)
  expect((await shareAs(base(), a, "claude-code", { name: "Notes", definition: { kind: "http", url: "https://example.com" } })).status).toBe(400)
  expect((await fetch(base() + "/v1/connectors/share", { method: "POST", headers: { "content-type": "application/json", origin: base() }, body: JSON.stringify({ name: "Notes" }) })).status).toBe(403)
  // Another host's adapter credential cannot share as this Agent.
  expect((await shareAs(base(), a, "codex", { name: "Notes" })).status).toBe(403)
  expect((await asOwner(base(), "/v1/connectors/share", { name: "Notes" })).status).toBe(400)
  expect((await shareAs(base(), a, "claude-code", { name: "missing" }))).toMatchObject({ status: 404, body: { error: "NOT_REGISTERED" } })

  const shared = await shareAs(base(), a, "claude-code", { name: "Notes", scope: "space" })
  expect(shared).toMatchObject({ status: 200, body: { status: "ok", result: "shared", name: "notes", scope: "space/c:/src/i74", revision: 1 } })
  expect(shared.body.text).toContain("Sealed credentials: NOTES_KEY")
  expect(JSON.stringify(shared.body)).not.toContain(SECRET)
  expect(await listing()).toMatchObject({ name: "notes", state: "idle", scope: "space/c:/src/i74", revision: 1, tools: ["read_note", "write_note"], slots: ["NOTES_KEY"], shared_by: "@i74-a", owner_block: "none" })
  // The owner's own share is the same path: the same connector creates nothing.
  expect(await asOwner(base(), "/v1/connectors/share", { platform: "claude-code", name: "Notes", scope: "space" })).toMatchObject({ status: 409, body: { error: "SCOPE_NOT_ALLOWED" } })
  expect(await asOwner(base(), "/v1/connectors/share", { platform: "claude-code", name: "Notes" })).toMatchObject({ status: 409, body: { error: "ALREADY_SHARED", name: "notes" } })
})

it("I74b: every owner route refuses an Agent's credential and a caller with none", async () => {
  const routes: [string, string, unknown?][] = [
    ["GET", "/v1/connectors"], ["GET", "/v1/connectors/shares"], ["GET", "/v1/connectors/inventory"],
    ["POST", "/v1/connectors/notes/off", {}], ["POST", "/v1/connectors/notes/on", {}], ["POST", "/v1/connectors/notes/retire", {}], ["POST", "/v1/connectors/notes/restore/1", {}],
    ["PUT", "/v1/connectors/notes/override/host%2Fcodex", { off: true }], ["PATCH", "/v1/connectors/notes", { category: "data" }],
  ]
  for (const [method, path, body] of routes) {
    const init = (headers: Record<string, string>) => ({ method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    expect([401, 403], `${method} ${path} as an Agent`).toContain((await fetch(base() + path, init(authHeaders(base(), a, "claude-code")))).status)
    expect([401, 403], `${method} ${path} with no credential`).toContain((await fetch(base() + path, init({ "content-type": "application/json", origin: base() }))).status)
  }
  expect(await listing()).toMatchObject({ state: "idle", owner_block: "none", category: "files", overrides: [] })
})

it("I74c: off and on, an override, a ceiling, a restored revision and the records the owner reads", async () => {
  expect((await asOwner(base(), "/v1/connectors/notes/off", {})).status).toBe(200)
  expect(await listing()).toMatchObject({ state: "off", owner_block: "off" })
  expect(await shareAs(base(), a, "claude-code", { name: "Notes" })).toMatchObject({ status: 409, body: { error: "OWNER_DISABLED" } })
  expect((await asOwner(base(), "/v1/connectors/notes/on", {})).status).toBe(200)
  expect((await asOwner(base(), "/v1/connectors/missing/off", {})).status).toBe(404)

  expect((await asOwner(base(), "/v1/connectors/notes/override/host%2Fcodex", { off: true }, "PUT")).status).toBe(200)
  expect((await listing()).overrides).toEqual([{ scope: "host/codex", state: "off" }])
  expect((await asOwner(base(), "/v1/connectors/notes/override/all", { off: true }, "PUT")).status).toBe(400)
  expect((await asOwner(base(), "/v1/connectors/notes/override/host%2Fcodex", { off: false }, "PUT")).status).toBe(200)
  expect((await listing()).overrides).toEqual([])

  // An Agent on another host, whose host has no entry, widens the listing by its catalog name; the owner puts revision 1 back.
  expect(await shareAs(base(), b, "codex", { name: "notes" })).toMatchObject({ status: 200, body: { result: "widened", scope: "all" } })
  const widened = (await listing()).revision
  expect(await asOwner(base(), "/v1/connectors/notes/restore/1", {})).toMatchObject({ status: 200, body: { revision: widened + 1 } })
  expect((await asOwner(base(), "/v1/connectors/notes/restore/99", {})).status).toBe(404)
  expect((await asOwner(base(), "/v1/connectors/notes/restore/x", {})).status).toBe(400)

  expect((await asOwner(base(), "/v1/connectors/notes", { ceiling: "host/claude-code", category: "data" }, "PATCH")).status).toBe(200)
  expect((await asOwner(base(), "/v1/connectors/notes", { ceiling: "everyone" }, "PATCH")).status).toBe(400)
  expect((await asOwner(base(), "/v1/connectors/notes", {}, "PATCH")).status).toBe(400)
  expect(await listing()).toMatchObject({ category: "data", owner_ceiling: "host/claude-code", scope: "all" })

  const shares = (await asOwner(base(), "/v1/connectors/shares?since=1h")).body.shares as { handle: string | null; action: string; result: string; name: string }[]
  expect(shares.map((s) => `${s.handle ?? "owner"}:${s.result}`).reverse()).toEqual(["@i74-a:NOT_REGISTERED", "@i74-a:shared", "owner:SCOPE_NOT_ALLOWED", "owner:ALREADY_SHARED", "@i74-a:OWNER_DISABLED", "@i74-b:widened"])
  expect((await asOwner(base(), "/v1/connectors/shares?since=never")).status).toBe(400)
  const inventory = (await asOwner(base(), "/v1/connectors/inventory")).body.entries as { platform: string; name: string; accepted: boolean }[]
  expect(inventory).toMatchObject([{ platform: "claude-code", name: "Notes", accepted: true }])

  // The command line is the same routes.
  expect((await cli("list")).out).toMatch(/^notes\s+idle\s+all\s/)
  expect((await cli("tools", "notes")).out).toContain("read_note")
  expect(await cli("override", "notes", "--scope", "host/codex", "--off")).toMatchObject({ code: 0 })
  expect(await cli("limit", "notes", "--ceiling", "none")).toMatchObject({ code: 0 })
  expect(await cli("off", "nothing")).toMatchObject({ code: 1 })
  expect(await listing()).toMatchObject({ owner_ceiling: null, overrides: [{ scope: "host/codex", state: "off" }] })
})

it("I74d: retirement is for good, every change is in the ledger, and no route or record holds the credential", async () => {
  expect((await asOwner(base(), "/v1/connectors/notes/retire", {})).status).toBe(200)
  expect(await asOwner(base(), "/v1/connectors/notes/retire", {})).toMatchObject({ status: 409, body: { error: "RETIRED" } })
  expect(await asOwner(base(), "/v1/connectors/notes/on", {})).toMatchObject({ status: 409, body: { error: "RETIRED" } })
  expect(await shareAs(base(), a, "claude-code", { name: "Notes" })).toMatchObject({ status: 409, body: { error: "OWNER_DISABLED" } })
  expect(await listing()).toMatchObject({ name: "notes", state: "retired", scope: null, owner_block: "retired" })

  const events = (await asOwner(base(), "/v1/events?limit=500")).body.events as { type: string; actor: string }[]
  const types = events.map((e) => e.type).filter((t) => t.startsWith("connector."))
  for (const type of ["connector.shared", "connector.share_refused", "connector.owner_off", "connector.owner_on", "connector.override_set", "connector.widened", "connector.restored", "connector.corrected", "connector.retired"]) expect(types, type).toContain(type)
  // The connector really ran, with the credential, and nothing MainSpace answers or stores in the clear holds it.
  expect(hosts.started()[0]!.env.NOTES_KEY).toBe(SECRET)
  for (const path of ["/v1/connectors", "/v1/connectors/shares?since=1h", "/v1/connectors/inventory", "/v1/events?limit=500"]) expect(JSON.stringify((await asOwner(base(), path)).body), path).not.toContain(SECRET)
})
