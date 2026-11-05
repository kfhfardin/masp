import { expect, it } from "vitest"
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fixtureHome, localRegistry, configureRegistry, executionCopy, installedCli, installedServer, cleanupHome, runNode, VERSION } from "../helpers/universal.js"
import { freePort, startServer, waitFor, type RunningServer } from "../helpers/server.js"
import { universalOpenCode } from "../harness/opencode.js"
import { universalClaude } from "../harness/claude-code.js"
import { findOpenCode } from "../helpers/opencode.js"

it.skipIf(!findOpenCode())("I36: one durable installation detects, activates and reconciles both supported hosts", async () => {
  const { home, env } = fixtureHome()
  const registry = await localRegistry(home)
  configureRegistry(home, env, registry.url)
  const bootstrap = executionCopy(home)
  const oc = universalOpenCode(home, env)
  let cc: ReturnType<typeof universalClaude> | undefined
  const port = await freePort(), origin = `http://127.0.0.1:${port}`
  let foreground: RunningServer | undefined
  const native = process.platform === "win32" || process.env.MASP_NATIVE_SERVICES === "1"
  const call = (file: string, args: string[]) => runNode(file, args, env, home)
  const setupArgs = ["setup", "--server", origin, "--no-watch", ...(native ? [] : ["--no-service"])]
  try {
    const plan = await call(bootstrap, [...setupArgs, "--plan"])
    expect(plan, plan.err).toMatchObject({ code: 0 })
    expect(existsSync(join(home, ".masp"))).toBe(false)
    if (!native) foreground = await startServer({ port, dataDir: join(home, ".masp") })
    const installed = await call(bootstrap, setupArgs)
    expect(installed, installed.err + "\nRegistry requests: " + JSON.stringify(registry.requests)).toMatchObject({ code: 0 })
    expect(registry.requests).toContain("@kfhfardin/masp")
    expect(registry.requests).toContain("@kfhfardin/masp-adapter")
    expect((await (await fetch(origin + "/healthz")).json()).version).toBe(VERSION)
    const initial = readFileSync(oc.configFile, "utf8")
    expect(initial).toContain("keep me")
    expect(initial).toContain("runtime/releases")
    expect(initial).not.toContain("execution-cache")
    expect(existsSync(join(home, ".masp/runtime/releases", VERSION, "node_modules/@kfhfardin/masp/dist/adapters"))).toBe(false)
    expect((await call(installedCli(home), ["setup", "--no-watch", "--no-service"])).code).toBe(0)
    expect(readFileSync(oc.configFile, "utf8")).toBe(initial)

    rmSync(dirname(dirname(bootstrap)), { recursive: true, force: true })
    rmSync(join(home, "npm-cache"), { recursive: true, force: true })
    expect(existsSync(bootstrap)).toBe(false)
    expect(await call(installedServer(home), ["verify-state", "--runtime-only"])).toMatchObject({ code: 0 })
    if (native) {
      expect((await call(installedServer(home), ["service", "uninstall"])).code).toBe(0)
      await waitFor(() => fetch(origin + "/healthz").then(() => false).catch(() => true), 10_000, "isolated service stop")
      expect((await call(installedServer(home), ["service", "install", "--port", String(port)])).code).toBe(0)
      await waitFor(() => fetch(origin + "/healthz").then(r => r.ok).catch(() => false), 15_000, "cache-independent service start")
    }

    if (native) expect((await call(installedCli(home), ["setup", "--watch", "--no-service"])).code).toBe(0)
    cc = universalClaude(home, env)
    if (native) {
      await waitFor(async () => {
        const state = JSON.parse(readFileSync(join(home, ".masp/install/state.json"), "utf8")) as { hosts: Record<string, { status: string }> }
        return state.hosts["claude-code"]?.status === "configured_pending_activation"
      }, 80_000, "watcher to detect newly installed Claude")
    } else {
      const reconcile = await call(installedCli(home), ["reconcile", "--no-watch", "--no-service"])
      expect(reconcile, reconcile.err).toMatchObject({ code: 0 })
    }
    expect((await call(installedCli(home), ["setup", "--no-watch", "--no-service"])).code).toBe(0)
    expect(readFileSync(cc.configFile, "utf8")).toContain("keep me")
    expect(readFileSync(cc.configFile, "utf8")).toContain("adapter-launcher.cjs")
    const ids = [await oc.activate(), await cc.activate()]
    await waitFor(async () => {
      const { agents } = await (await fetch(origin + "/v1/agents?limit=100")).json() as { agents: { host_session_id: string }[] }
      return ids.every(id => agents.some(agent => agent.host_session_id === id))
    }, 20_000, "both installed adapters to register")
    await oc.close()

    // The native harness added its local model configuration. An explicit setup adopts
    // that preimage; subsequent timer reconciliation must preserve an external edit. A foreign
    // edit (hosts rewrite their own files) is not a conflict; a changed MASP entry is, and is
    // reported rather than repaired.
    expect((await call(installedCli(home), ["setup", "--no-watch", "--no-service"])).code).toBe(0)
    writeFileSync(oc.configFile, readFileSync(oc.configFile, "utf8") + "\n// user edited after setup\n")
    const changed = readFileSync(oc.configFile, "utf8")
    const foreign = await call(installedCli(home), ["reconcile", "--no-watch", "--no-service"])
    expect(foreign.code).toBe(0)
    expect(foreign.out).not.toContain("config_conflict")
    expect(readFileSync(oc.configFile, "utf8")).toBe(changed)
    const edited = changed.replace(origin, "http://127.0.0.1:1")
    expect(edited).not.toBe(changed)
    writeFileSync(oc.configFile, edited)
    const conflict = await call(installedCli(home), ["reconcile", "--no-watch", "--no-service"])
    expect(conflict.code).toBe(3)
    expect(conflict.out).toContain("config_conflict")
    expect(readFileSync(oc.configFile, "utf8")).toBe(edited)
    expect((await call(installedCli(home), ["setup", "--no-watch", "--no-service"])).code).toBe(0)
    expect(readFileSync(oc.configFile, "utf8")).toContain(origin)
    expect(readFileSync(oc.configFile, "utf8")).not.toContain("http://127.0.0.1:1\"")
    expect((await call(installedCli(home), ["disable", "opencode"])).code).toBe(0)
    const disabled = readFileSync(oc.configFile, "utf8")
    expect((await call(installedCli(home), ["reconcile", "--no-watch", "--no-service"])).code).toBe(0)
    expect(readFileSync(oc.configFile, "utf8")).toBe(disabled)
    expect((await call(installedCli(home), ["enable", "opencode", "--no-watch", "--no-service"])).code).toBe(0)
    writeFileSync(oc.versionFile, "2.0.28")
    const incompatible = await call(installedCli(home), ["reconcile", "--no-watch", "--no-service"])
    expect(incompatible.code).toBe(3)
    expect(incompatible.out).toContain("incompatible")
    rmSync(oc.bin)
    const unknown = await call(installedCli(home), ["reconcile", "--no-watch", "--no-service"])
    expect(unknown.code).toBe(3)
    expect(unknown.out).toContain("version_unknown")
    expect(readFileSync(cc.configFile, "utf8")).toContain("keep me")
  } finally {
    await oc.close()
    await cc?.close()
    await foreground?.stop()
    await registry.close()
    await cleanupHome(home, env)
  }
}, 300_000)
