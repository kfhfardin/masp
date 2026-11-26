import { expect, it } from "vitest"
import { appendFileSync, cpSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { cleanupHome, fixtureHome, relayState } from "../helpers/universal.js"
import { installCredentials, startServer, waitFor } from "../helpers/server.js"
import { agents, ok } from "../helpers/subspaces.js"
import { RelayClaude } from "../claude-code/relay-fixture.js"

// Installed releases of the adapter under the managed runtime, as upgrades leave them: `old` is a package of an earlier
// version whose catalog does not match the running server (what a relay started before an upgrade looks like to it);
// `next` and `newer` are the real build; `tampered` is `newer` with one byte changed in its engine after staging; and
// `outside` is the real build placed beside the managed runtime, where no installer would put it.
function releases(home: string, server: string) {
  const managed = join(home, ".masp", "runtime", "releases")
  const root = (name: string) => join(name === "outside" ? join(home, "elsewhere") : managed, name, "node_modules", "@kfhfardin", "masp-adapter")
  const release = (name: string) => join(root(name), "dist")
  const pkg = JSON.parse(readFileSync(join(process.cwd(), "packages/adapter/package.json"), "utf8")) as { name: string; version: string }
  for (const name of ["old", "next", "newer", "tampered", "outside"]) {
    cpSync(join(process.cwd(), "packages/adapter/dist"), release(name), { recursive: true })
    writeFileSync(join(root(name), "package.json"), JSON.stringify({ name: pkg.name, version: name === "old" ? "0.0.9" : pkg.version }))
  }
  const catalog = JSON.parse(readFileSync(join(release("old"), "catalog.json"), "utf8")) as { version: string; serverVersion: string }
  writeFileSync(join(release("old"), "catalog.json"), JSON.stringify({ ...catalog, version: "0.0.9", serverVersion: "0.0.9" }))
  appendFileSync(join(release("tampered"), "relay-engine.js"), "\n")
  mkdirSync(join(home, ".masp", "install"), { recursive: true })
  return {
    relay: (name: string) => join(release(name), "relay.js"),
    install: (name: string) => writeFileSync(join(home, ".masp", "install", "state.json"), JSON.stringify({ version: "0.0.0", server, runtime: join(name === "outside" ? join(home, "elsewhere") : managed, name), node: process.execPath, local: true, managedAll: false, watch: false, transport: "relay", excluded: [], hosts: {}, updatedAt: Date.now() })),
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

    // LLD 14 §4.9: no tool waits for the human any more, so the call in flight is a read waiting in turn (LLD 12 §9.4) until
    // another member speaks.
    const [peer] = await agents(server.baseUrl, ["i47-peer"])
    const room = await host.call(session, "masp_subspace_open", { purpose: "I47 held", members: [peer] })   // LLD 14 §3: no prompt to open
    await ok(server.baseUrl, `/v1/subspaces/${room.subspace_id}/invitations/answer`, { agent_id: peer, answer: "accept" })
    await host.call(session, "masp_subspace_read", { subspace_id: room.subspace_id })   // nothing left unread
    let settled = false
    const held = host.call(session, "masp_subspace_read", { subspace_id: room.subspace_id, wait_s: 30 }).finally(() => { settled = true })
    void held.catch(() => {})
    await sleep(3_000)                                                             // the held call's own hook has bound it and it is sent
    await waitFor(async () => JSON.stringify(await host!.client.callTool({ name: "masp_agents", arguments: {} })).includes("RELAY_BUSY"), 15_000, "held call in flight")
    releasesOf.install("newer")                                                  // another upgrade lands meanwhile
    await sleep(7_000)                                                             // longer than the relay's check interval
    expect(moves(host.log)).toBe(1)                                                // not switched under a call in flight
    expect(settled).toBe(false)
    await ok(server.baseUrl, `/v1/subspaces/${room.subspace_id}/messages`, { agent_id: peer, text: "I47 arrival" })
    expect(((await held).messages as { text: string }[]).map(m => m.text)).toEqual(["I47 arrival"])   // answered once
    await waitFor(async () => moves(host!.log) === 2, 20_000, "relay moves once it is idle")
    await waitFor(async () => !(await host!.call(session, "masp_whoami")).error, 20_000, "calls work on the newest release")
    expect(JSON.stringify(await host.call(session, "masp_subspace_read", { subspace_id: room.subspace_id }))).not.toContain("I47 arrival")   // never replayed
  } finally { await host?.close().catch(() => {}); await server.stop(); await cleanupHome(home, env) }
}, 180_000)

it("I47 [claude-code]: an installation that names the running release through an alias is not an upgrade", async () => {
  const { home, env } = fixtureHome()
  const server = await startServer({ dataDir: join(home, ".masp") })
  let host: RelayClaude | undefined
  try {
    installCredentials(server.baseUrl, home, "claude-code")
    const releasesOf = releases(home, server.baseUrl)
    const managed = join(home, ".masp", "runtime", "releases")
    symlinkSync(join(managed, "next"), join(managed, "alias"), "junction")   // macOS reaches its temp directory this way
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

it("I47 [claude-code]: a release the installer did not commit is never loaded: tampered files, a path outside the managed runtime, an older release", async () => {
  const { home, env } = fixtureHome()
  const server = await startServer({ dataDir: join(home, ".masp") })
  let host: RelayClaude | undefined
  try {
    installCredentials(server.baseUrl, home, "claude-code")
    const releasesOf = releases(home, server.baseUrl)
    releasesOf.install("next")
    host = new RelayClaude(home, env, server.baseUrl, releasesOf.relay("next"))
    await host.start()
    await waitFor(async () => relayState(home) === "ready", 15_000, "relay ready")
    const session = await host.session()
    const refused = async (name: string, reason: string) => {
      const before = host!.log.length
      releasesOf.install(name)
      await sleep(7_000)                                                          // longer than the relay's check interval
      expect(moves(host!.log), name).toBe(0)
      expect(host!.log.slice(before), name).toContain(reason)
      expect(await host!.call(session, "masp_whoami"), name).not.toHaveProperty("error")
    }
    await refused("tampered", "hash mismatch")                                    // one byte changed in the engine after staging
    await refused("old", "older than the running")                                // the state names a retained earlier release
    const before = host.log.length
    releasesOf.install("outside")                                                 // a real build, but not under the managed runtime
    await sleep(7_000)
    expect(moves(host.log)).toBe(0)
    expect(host.log.slice(before)).not.toContain("could not load")                // not a candidate at all, so nothing to report
    expect(await host.call(session, "masp_whoami")).not.toHaveProperty("error")
    releasesOf.install("newer")                                                   // the real one still moves
    await waitFor(async () => moves(host!.log) === 1, 20_000, "relay moves to the committed release")
    expect(await host.call(session, "masp_whoami")).not.toHaveProperty("error")
  } finally { await host?.close().catch(() => {}); await server.stop(); await cleanupHome(home, env) }
}, 150_000)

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
