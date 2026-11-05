import { expect, it } from "vitest"
import { cpSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { cleanupHome, fixtureHome, relayState } from "../helpers/universal.js"
import { installCredentials, startServer, waitFor } from "../helpers/server.js"
import { RelayClaude } from "../claude-code/relay-fixture.js"

// Three installed releases of the adapter, as an upgrade leaves them: `old` carries a catalog that does not match the
// running server (what a relay started before an upgrade looks like to it), `next` and `newer` are the real build.
function releases(home: string, server: string) {
  const release = (name: string) => join(home, "releases", name, "node_modules", "@kfhfardin", "masp-adapter", "dist")
  for (const name of ["old", "next", "newer"]) cpSync(join(process.cwd(), "packages/adapter/dist"), release(name), { recursive: true })
  const catalog = JSON.parse(readFileSync(join(release("old"), "catalog.json"), "utf8")) as { version: string; serverVersion: string }
  writeFileSync(join(release("old"), "catalog.json"), JSON.stringify({ ...catalog, version: "0.0.9", serverVersion: "0.0.9" }))
  mkdirSync(join(home, ".masp", "install"), { recursive: true })
  return {
    relay: (name: string) => join(release(name), "relay.js"),
    install: (name: string) => writeFileSync(join(home, ".masp", "install", "state.json"), JSON.stringify({ version: "0.0.0", server, runtime: join(home, "releases", name), node: process.execPath, local: true, managedAll: false, watch: false, transport: "relay", excluded: [], hosts: {}, updatedAt: Date.now() })),
  }
}
const moves = (log: string) => (log.match(/relay moved from/g) ?? []).length
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

it("I47 [claude-code]: a relay follows an upgrade over the host's open connection and never interrupts or replays a call", async () => {
  const { home, env } = fixtureHome()
  const server = await startServer({ dataDir: join(home, ".masp") })
  let host: RelayClaude | undefined
  try {
    installCredentials(server.baseUrl, home, "claude-code")
    const releasesOf = releases(home, server.baseUrl)
    releasesOf.install("old")
    host = new RelayClaude(home, env, server.baseUrl, releasesOf.relay("old"))
    await host.start()
    await waitFor(async () => relayState(home) === "incompatible", 15_000, "relay of a mismatched release")
    const session = await host.session()
    expect(await host.call(session, "masp_whoami")).toMatchObject({ error: "INCOMPATIBLE_RELEASE" })

    releasesOf.install("next")                                                     // the upgrade installs the matching release
    await waitFor(async () => !(await host!.call(session, "masp_whoami")).error, 30_000, "relay follows the installation on the same connection")
    expect(moves(host.log)).toBe(1)

    const index = host.prompts.length                                              // a call in flight, waiting for the human
    const held = host.call(session, "masp_subspace_open", { purpose: "I47 held" })
    void held.catch(() => {})
    await waitFor(async () => host!.prompts.length > index, 15_000, "held native prompt")
    releasesOf.install("newer")                                                    // another upgrade lands meanwhile
    await sleep(7_000)                                                             // longer than the relay's check interval
    expect(moves(host.log)).toBe(1)                                                // not switched under a call in flight
    expect(host.prompts[index]!.cancelled).toBe(false)
    host.prompts[index]!.answer({ action: "decline" })
    expect((await held).subspace_id).toBeFalsy()                                   // answered once, never replayed
    await waitFor(async () => moves(host!.log) === 2, 20_000, "relay moves once it is idle")
    await waitFor(async () => !(await host!.call(session, "masp_whoami")).error, 20_000, "calls work on the newest release")
    expect((await (await fetch(server.baseUrl + "/v1/subspaces?scope=all")).json()).subspaces).toEqual([])
  } finally { await host?.close().catch(() => {}); await server.stop(); await cleanupHome(home, env) }
}, 180_000)

it("I47 [claude-code]: an installation that names the running release through an alias is not an upgrade", async () => {
  const { home, env } = fixtureHome()
  const server = await startServer({ dataDir: join(home, ".masp") })
  let host: RelayClaude | undefined
  try {
    installCredentials(server.baseUrl, home, "claude-code")
    const releasesOf = releases(home, server.baseUrl)
    symlinkSync(join(home, "releases", "next"), join(home, "releases", "alias"), "junction")   // macOS reaches its temp directory this way
    releasesOf.install("alias")
    host = new RelayClaude(home, env, server.baseUrl, releasesOf.relay("next"))
    await host.start()
    await waitFor(async () => relayState(home) === "ready", 15_000, "relay ready")
    const session = await host.session()
    await sleep(8_000)                                                            // longer than the relay's check interval
    expect(moves(host.log)).toBe(0)
    expect(await host.call(session, "masp_whoami")).not.toHaveProperty("error")
  } finally { await host?.close().catch(() => {}); await server.stop(); await cleanupHome(home, env) }
}, 120_000)

it("I47 [codex]: the Codex relay moves to the installed release's engine and binding the same way", async () => {
  const { home, env } = fixtureHome()
  const server = await startServer({ dataDir: join(home, ".masp") })
  let client: Client | undefined
  try {
    installCredentials(server.baseUrl, home, "codex")
    const releasesOf = releases(home, server.baseUrl)
    releasesOf.install("old")
    client = new Client({ name: "I47-codex-host", version: "1" }, { capabilities: {} })
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [releasesOf.relay("old")], stderr: "ignore",
      env: Object.fromEntries(Object.entries({ ...env, MASP_SERVER: server.baseUrl, MASP_RELAY_PLATFORM: "codex", MASP_CODEX_STORE: "I47" }).filter((entry): entry is [string, string] => entry[1] !== undefined)),
    }))
    const code = async () => {
      const result = await client!.callTool({ name: "masp_whoami", arguments: {} })
      return (JSON.parse((result.content as { text: string }[])[0]!.text) as { error?: string }).error
    }
    await waitFor(async () => (await code()) === "INCOMPATIBLE_RELEASE", 15_000, "Codex relay of a mismatched release")
    releasesOf.install("next")
    // Moved: the call now reaches the Codex binding, which refuses a call that carries no native thread metadata.
    await waitFor(async () => (await code()) === "CODEX_IDENTITY_UNSUPPORTED", 30_000, "Codex relay follows the installation")
  } finally { await client?.close().catch(() => {}); await server.stop(); await cleanupHome(home, env) }
}, 120_000)
