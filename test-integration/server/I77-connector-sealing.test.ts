import Database from "better-sqlite3"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { afterAll, beforeAll, expect, it } from "vitest"
import { startServer, type RunningServer } from "../helpers/server.js"
import { asOwner, fakeEntry, hostHome, registerAgent, shareAs, type HostHome } from "../helpers/connectors.js"

// LLD 15 §6.2, §6.3 and §6.6 on the real server: a credential in a host's entry reaches the connector that is started,
// and appears in no answer, record, log or database column. A key inside an argument or a connection string is sealed
// like one in the environment; a value two connectors use is stored once; the connector gets a minimal environment and
// a directory of its own.
const ENV_KEY = "i77-env-key-93ab", ARG_KEY = "i77-arg-key-55cd", DB_PASS = "i77-db-pass-17ef", FROM_HOST_ENV = "i77-host-env-value-28aa"
const SECRETS = [ENV_KEY, ARG_KEY, DB_PASS, FROM_HOST_ENV]
let server: RunningServer
let hosts: HostHome
let a: string
let output = ""
const base = () => server.baseUrl

beforeAll(async () => {
  hosts = hostHome()
  hosts.claude({
    alpha: fakeEntry(hosts.log, ["alpha_read"], { args: [`--api-key=${ARG_KEY}`, `postgres://ana:${DB_PASS}@db.local:5432/app`], env: { ALPHA_KEY: ENV_KEY, MODE: "fast" } }),
    beta: fakeEntry(hosts.log, ["beta_read"], { args: ["--beta"], env: { BETA_KEY: ENV_KEY, FROM_ENV: "${I77_HOST_VAR}" } }),
  })
  server = await startServer({ env: { ...hosts.env, MASP_SHARE_MIN_AGE_S: "0", I77_SERVER_ONLY: "must-not-reach-a-connector" } })
  server.proc.stdout?.on("data", (chunk: Buffer) => { output += chunk.toString() })
  server.proc.stderr?.on("data", (chunk: Buffer) => { output += chunk.toString() })
  a = await registerAgent(base(), "claude-code", "i77-a", "C:/src/i77")
})
afterAll(async () => { await server.stop() })

it("I77a: the credential reaches the connector, in the place it was written, with a minimal environment and its own directory", async () => {
  expect(await shareAs(base(), a, "claude-code", { name: "alpha" })).toMatchObject({ status: 200, body: { result: "shared", name: "alpha" } })
  const [run] = hosts.started()
  expect(run!.env.ALPHA_KEY).toBe(ENV_KEY)
  expect(run!.env.MODE).toBe("fast")
  expect(run!.argv).toContain(`--api-key=${ARG_KEY}`)
  expect(run!.argv).toContain(`postgres://ana:${DB_PASS}@db.local:5432/app`)
  // Not MainSpace's own environment or directories.
  for (const name of ["I77_SERVER_ONLY", "MASP_DATA_DIR", "MASP_PORT", "MASP_SHARE_MIN_AGE_S"]) expect(run!.env[name], name).toBeUndefined()
  expect(run!.cwd.toLowerCase()).not.toContain(server.dataDir.toLowerCase())
  expect(run!.cwd).toContain("masp-connector-")
  expect(existsSync(run!.cwd)).toBe(false)
})

it("I77b: a value the entry takes from the host's environment is asked for by name and sealed like the rest", async () => {
  // Step one names the variable; nothing is shared and nothing is recorded yet.
  expect(await shareAs(base(), a, "claude-code", { name: "beta" })).toEqual({ status: 200, body: { status: "need_env", names: ["I77_HOST_VAR"] } })
  expect(((await asOwner(base(), "/v1/connectors")).body.connectors as unknown[]).length).toBe(1)
  expect(await shareAs(base(), a, "claude-code", { name: "beta", env_values: {} })).toMatchObject({ status: 409, body: { error: "VALUE_UNRESOLVED" } })
  // The same program pointed somewhere else is a second listing beside the first (§6.10), named after it.
  expect(await shareAs(base(), a, "claude-code", { name: "beta", env_values: { I77_HOST_VAR: FROM_HOST_ENV, PATH: "ignored" } })).toMatchObject({ status: 200, body: { result: "shared", name: "alpha_2" } })
  const run = hosts.started().at(-1)!
  expect(run.env.FROM_ENV).toBe(FROM_HOST_ENV)
  expect(run.env.BETA_KEY).toBe(ENV_KEY)
})

it("I77c: no answer, record, log or database column holds a credential, and one value is stored once", async () => {
  const listed = (await asOwner(base(), "/v1/connectors")).body
  const definitions = JSON.stringify(listed)
  expect(definitions).toContain("--api-key=‹sealed›")
  expect(definitions).toContain("postgres://‹sealed›@db.local:5432/app")
  expect((listed.connectors as { name: string; slots: string[] }[]).map((c) => `${c.name}:${c.slots.join(",")}`)).toEqual(["alpha:ALPHA_KEY,MODE,arg:3,arg:4", "alpha_2:BETA_KEY,FROM_ENV"])
  for (const path of ["/v1/connectors", "/v1/connectors/shares?since=1h", "/v1/events?limit=500", "/v1/connectors/inventory"]) {
    const text = JSON.stringify((await asOwner(base(), path)).body)
    for (const secret of SECRETS) expect(text.includes(secret), `${path} holds a credential`).toBe(false)
  }
  for (const secret of SECRETS) expect(output.includes(secret), "the server log holds a credential").toBe(false)

  const db = new Database(join(server.dataDir, "masp.db"), { readonly: true })
  try {
    // ALPHA_KEY and BETA_KEY are one value: one sealed row, two slots. MODE, the two arguments and FROM_ENV are four more.
    expect(db.prepare("SELECT COUNT(*) AS n FROM sealed_value WHERE destroyed_at IS NULL").get()).toEqual({ n: 5 })
    const slots = db.prepare("SELECT slot, fingerprint FROM connector_slot ORDER BY slot").all() as { slot: string; fingerprint: string }[]
    const of = (slot: string) => slots.find((s) => s.slot === slot)!.fingerprint
    expect(of("ALPHA_KEY")).toBe(of("BETA_KEY"))
    expect(of("ALPHA_KEY")).toMatch(/^[0-9a-f]{64}$/)
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name)
    const everything = tables.map((table) => JSON.stringify(db.prepare(`SELECT * FROM "${table}"`).all())).join("\n")
    for (const secret of SECRETS) expect(everything.includes(secret), "the database holds a credential in the clear").toBe(false)
  } finally { db.close() }
  // The two keys are MainSpace's own, beside the database, and are not either credential.
  const keys = readFileSync(join(server.dataDir, "connector.key"), "utf8").trim().split("\n")
  expect(keys.length).toBe(2)
  expect(keys[0]).not.toBe(keys[1])
})

it("I77d: retiring a connector destroys the values nothing else uses and keeps the one another connector shares", async () => {
  expect((await asOwner(base(), "/v1/connectors/alpha/retire", {})).status).toBe(200)
  const db = new Database(join(server.dataDir, "masp.db"), { readonly: true })
  try {
    // alpha's own three values are gone; the key it shared with beta, and beta's own value, stay.
    expect(db.prepare("SELECT COUNT(*) AS n FROM sealed_value WHERE destroyed_at IS NULL").get()).toEqual({ n: 2 })
    expect(db.prepare("SELECT COUNT(*) AS n FROM sealed_value WHERE destroyed_at IS NOT NULL AND ciphertext = ''").get()).toEqual({ n: 3 })
  } finally { db.close() }
})
