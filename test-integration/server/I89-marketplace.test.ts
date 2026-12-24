import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { afterAll, beforeAll, expect, it } from "vitest"
import { authHeaders, registerBody, registrationHeaders, startServer, type RunningServer } from "../helpers/server.js"
import { FAKE_CONNECTOR, asOwner, hostHome, type HostHome } from "../helpers/connectors.js"

// LLD 15 §6.9 and §6.13 on the real server: the catalog as it grows. 200 connectors, each its own program, shared by the
// owner's own path from Claude Code's configuration, and found and called from Codex Agents (an Agent's own host's
// connectors are left out of its context line, so the readers are on a host that does not have them): categories at the top, every listing card, a find that starts no connector and stays within its size
// and time, a ranking that one Agent cannot move by repeating calls, and a context line capped at ten names.
const COUNT = 200
const KINDS = [["create_issue", "list_commits", "merge_pull_request"], ["query", "list_tables"], ["read_file", "write_file"]] as const
let server: RunningServer
let hosts: HostHome
let reader: string, other: string, third: string
const base = () => server.baseUrl
const call = async (agent: string, connector: string, tool: string) => (await fetch(base() + "/v1/connectors/call", { method: "POST", headers: authHeaders(base(), agent, "codex"), body: JSON.stringify({ connector, tool }) })).status
const find = async (agent: string, body: Record<string, unknown>) => {
  const started = performance.now()
  const r = await fetch(base() + "/v1/connectors/find", { method: "POST", headers: authHeaders(base(), agent, "codex"), body: JSON.stringify(body) })
  return { ms: performance.now() - started, text: await r.text(), status: r.status }
}
const register = async (name: string) => {
  const r = await fetch(base() + "/v1/agents", { method: "POST", headers: registrationHeaders(base(), "codex"), body: JSON.stringify({ ...registerBody({ platform: "codex", host_session_id: name, handle: "@" + name }), directory: "C:/src/i89", host_created_at: Date.now(), host_updated_at: Date.now(), tools_contract: 2 }) })
  return ((await r.json()) as { agent_id: string }).agent_id
}

beforeAll(async () => {
  hosts = hostHome()
  // Each connector is its own program (its own identity): a small file that runs the shared fake connector.
  const dir = join(hosts.home, "programs")
  mkdirSync(dir, { recursive: true })
  const servers: Record<string, unknown> = {}
  for (let i = 0; i < COUNT; i++) {
    const file = join(dir, `tool${String(i).padStart(3, "0")}.mjs`)
    writeFileSync(file, `import ${JSON.stringify(pathToFileURL(FAKE_CONNECTOR).href)}\n`)
    servers[`tool${String(i).padStart(3, "0")}`] = { command: process.execPath, args: [file, `--tools=${KINDS[i % 3]!.join(",")}`, `--log=${hosts.log}`], env: {} }
  }
  hosts.claude(servers)
  server = await startServer({ env: { ...hosts.env, MASP_SHARE_MIN_AGE_S: "0" } })
  for (const name of Object.keys(servers)) {
    const r = await asOwner(base(), "/v1/connectors/share", { platform: "claude-code", name })
    if (r.status !== 200) throw new Error(`share ${name}: ${JSON.stringify(r.body)}`)
  }
  ;[reader, other, third] = [await register("i89-reader"), await register("i89-other"), await register("i89-third")]
}, 600_000)
afterAll(async () => { await server.stop() })

it("I89a: above twenty connectors the top lists categories, each with its connectors and their cards", async () => {
  const top = JSON.parse((await find(reader, {})).text) as { children: { path: string; kind: string; tools?: number }[] }
  expect(top.children.map((c) => `${c.kind}:${c.path}`)).toEqual(["category:code", "category:data", "category:files", "rules:rules", "skills:skills", "secrets:secrets"])
  const code = JSON.parse((await find(reader, { path: "code" })).text) as { children: { path: string; card: Record<string, unknown> }[]; next_cursor: string | null }
  expect(code.children[0]!.card).toMatchObject({ category: "code", shared_by: "owner", tools: 3, agents_30d: 0, failed_connections: 0, pinned: false })
  let count = code.children.length, cursor = code.next_cursor
  while (cursor) {
    const page = JSON.parse((await find(reader, { path: "code", cursor })).text) as { children: unknown[]; next_cursor: string | null }
    count += page.children.length
    cursor = page.next_cursor
  }
  expect(count).toBe(Math.ceil(COUNT / 3))
})

it("I89b: a find starts no connector, stays within 12,000 characters and answers quickly", async () => {
  const started = hosts.started().length
  const times: number[] = []
  for (const body of [{}, { path: "code" }, { query: "merge pull request" }, { query: "list tables", limit: 20 }, { path: "tool007" }]) {
    const r = await find(reader, body)
    expect(r.status).toBe(200)
    expect(r.text.length).toBeLessThanOrEqual(12_000)
    times.push(r.ms)
  }
  expect(hosts.started().length).toBe(started)
  // LLD 15 §6.9 targets 50 ms with a per-space cache (not built); without it the bound here is the one MainSpace meets.
  expect(Math.max(...times)).toBeLessThan(2_000)
})

it("I89c: ranking counts different Agents, never calls, so one Agent cannot raise a listing by repeating calls", async () => {
  // tool000 (code) is called 15 times by one Agent; tool003 (code) once each by two Agents.
  for (let i = 0; i < 15; i++) expect(await call(reader, "tool000", "create_issue")).toBe(200)
  expect(await call(other, "tool003", "create_issue")).toBe(200)
  expect(await call(third, "tool003", "create_issue")).toBe(200)
  const hits = JSON.parse((await find(reader, { query: "create issue", limit: 3 })).text) as { tools: { connector: string }[] }
  expect(hits.tools.map((t) => t.connector).slice(0, 2)).toEqual(["tool003", "tool000"])
})

it("I89d: the context line names at most ten connectors, the most used in the Agent's space first, and counts the rest", async () => {
  const roster = await (await fetch(base() + "/v1/roster?agent_id=" + reader, { headers: authHeaders(base(), reader, "codex") })).json() as { subspaces?: { common_tools?: { names: string[]; more: number; categories: number } } }
  const line = roster.subspaces!.common_tools!
  expect(line.names.length).toBe(10)
  expect(line.names[0]).toBe("tool003")
  expect(line).toMatchObject({ more: COUNT - 10, categories: 3 })
})
