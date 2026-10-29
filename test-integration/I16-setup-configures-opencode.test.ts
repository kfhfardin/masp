import { afterAll, beforeAll, expect, it } from "vitest"
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { parse } from "jsonc-parser"
import { findOpenCode, makeHome, removeHome, startOpenCode, type OpenCodeHome, type RunningOpenCode } from "./helpers/opencode.js"
import { freePort, get, startServer, waitFor, type RunningServer } from "./helpers/server.js"

const skip = !findOpenCode()
const CLI = join(process.cwd(), "packages", "mainspace", "dist", "cli.js")
let home: OpenCodeHome
let port: number
let env: NodeJS.ProcessEnv
let server: RunningServer
let oc: RunningOpenCode

const masp = (...args: string[]) => {
  try {
    return { code: 0, out: execFileSync(process.execPath, [CLI, ...args], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) }
  } catch (e) {
    const err = e as { status: number; stdout: string }
    return { code: err.status, out: err.stdout }
  }
}

beforeAll(async () => {
  if (skip) return
  home = makeHome()
  port = await freePort()
  env = { ...process.env, HOME: home.home, USERPROFILE: home.home, XDG_CONFIG_HOME: join(home.home, ".config"), MASP_DATA_DIR: join(home.home, ".masp") }
  // An existing config with a comment and a trailing comma, so setup has something to preserve.
  writeFileSync(join(home.configDir, "opencode.jsonc"), `{
  "$schema": "https://opencode.ai/config.json",
  // keep me
  "mcp": { "servers": { "other": { "type": "remote", "url": "https://example.invalid/mcp", }, }, },
}
`)
}, 60_000)

afterAll(async () => {
  if (skip) return
  await oc?.stop()
  await server?.stop()
  removeHome(home)
})

it.skipIf(skip)("I16a: setup installs the bundled plugin and adds exactly one entry to the existing config", () => {
  const r = masp("setup", "--port", String(port), "--no-service", "--no-restart", "--no-open")
  expect(r.code).toBe(0)
  expect(r.out).toContain("plugin installed")
  expect(existsSync(join(home.home, ".masp", "opencode", "index.js"))).toBe(true)
  expect(existsSync(join(home.home, ".masp", "opencode", "package.json"))).toBe(true)

  const text = readFileSync(join(home.configDir, "opencode.jsonc"), "utf8")
  expect(text).toContain("// keep me")
  const cfg = parse(text, [], { allowTrailingComma: true }) as { mcp: unknown; plugins: { package: string; options: { server: string } }[] }
  expect(cfg.mcp).toEqual({ servers: { other: { type: "remote", url: "https://example.invalid/mcp" } } })
  expect(cfg.plugins).toHaveLength(1)
  expect(cfg.plugins[0]!.package.replace(/\\/g, "/").toLowerCase()).toBe(join(home.home, ".masp", "opencode").replace(/\\/g, "/").toLowerCase())
  expect(cfg.plugins[0]!.options.server).toBe(`http://127.0.0.1:${port}`)
})

it.skipIf(skip)("I16b: doctor fails while MainSpace is down and passes once everything is up", async () => {
  expect(masp("doctor", "--server", `http://127.0.0.1:${port}`).code).toBe(1)
  server = await startServer({ port, dataDir: join(home.home, ".masp") })
  const r = masp("doctor", "--server", `http://127.0.0.1:${port}`)
  expect(r.code).toBe(0)
  expect(r.out).toContain("all good")
})

it.skipIf(skip)("I16c: OpenCode loads the plugin from the path setup wrote and registers a new session live", async () => {
  oc = await startOpenCode(home)
  await oc.activateLocation()
  const masp = (await oc.pluginState()).data.find((p) => p.id === "masp") as { source: { type: string; path: string }; state: { status: string } }
  expect(masp.source.type).toBe("local")
  expect(masp.source.path.replace(/\\/g, "/").toLowerCase()).toBe(join(home.home, ".masp", "opencode").replace(/\\/g, "/").toLowerCase())
  expect(masp.state.status).toBe("active")

  const s = await oc.createSession("after masp setup")
  await waitFor(
    async () => (await get(server.baseUrl, "/v1/agents")).json.agents.some((a: { host_session_id: string }) => a.host_session_id === s.id),
    5_000,
    "registration",
  )
  const row = (await get(server.baseUrl, "/v1/agents")).json.agents.find((a: { host_session_id: string }) => a.host_session_id === s.id)
  expect(row).toMatchObject({ origin: "live", presence: "online", title: "after masp setup" })
})
