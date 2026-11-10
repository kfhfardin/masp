import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { CallToolRequestSchema, ElicitResultSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js"
import { existsSync, realpathSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { dist } from "../catalog.js"
import { releasesDir, verifyAdapterRelease } from "../install/runtime.js"
import { dataDir, readState, type InstallState } from "../install/state.js"
import { RELAY_ENGINE_API, type RelayEngine } from "./engine.js"
import { planUpgrade } from "./upgrade.js"

async function loadEngine(root: string, origin: string): Promise<RelayEngine> {
  const mod = await import(pathToFileURL(join(root, "relay-engine.js")).href) as { RELAY_ENGINE_API?: number; createEngine?: (opts: { origin: string }) => Promise<RelayEngine> }
  if (mod.RELAY_ENGINE_API !== RELAY_ENGINE_API || !mod.createEngine) throw new Error("Unsupported relay engine")
  return mod.createEngine({ origin })
}

// A release's code runs the moment it is imported, so the checks come first: every shipped file matches the release's
// own catalog, the catalog lists the engine, and the release is not older than the engine running now.
// `<runtime>/node_modules/@kfhfardin/masp-adapter/dist` is the engine's directory.
const verifyRelease = (engineDist: string, atLeast: string) => verifyAdapterRelease(dirname(dirname(dirname(dirname(engineDist)))), { atLeast, files: ["relay-engine.js"] })

// A temp or home directory can be reached through a symlink (macOS /var is /private/var): compare real paths.
const canonical = (path: string): string => { try { return realpathSync.native(path) } catch { return resolve(path) } }

// The installation's state as data: parsed against its schema or ignored. It never names code to load unverified.
function installState(): InstallState | undefined {
  try { return readState(dataDir()) } catch { return undefined }
}

// The stdio MCP server the host talks to. It owns that connection for the life of the process and holds no release logic:
// every tool call goes to the engine of the installed release. When an upgrade installs a newer release, the shell loads
// that release's engine and carries on over the same connection, so an open host session never has to reconnect. A call
// that is in flight is never interrupted or replayed; the switch waits until the relay is idle.
export async function runShell(origin: string): Promise<void> {
  let engine = await loadEngine(dist, origin)
  const downstream = new Server({ name: "masp", version: engine.version }, { capabilities: { tools: {} } })
  let canElicit = false
  let initialized = false
  let swap: Promise<void> | undefined
  // A release is loaded at most once per process: whatever its path looks like, it never causes a swap loop.
  const loaded = new Set<string>([canonical(engine.root)])
  const failed = new Map<string, number>()   // a release that would not load is retried after a minute, not every check

  const switchEngine = async (): Promise<void> => {
    if (!initialized || engine.busy()) return
    const plan = planUpgrade({ currentDist: engine.root, state: installState(), releases: releasesDir(dataDir()), exists: existsSync, canonical })
    if (!plan || loaded.has(canonical(plan.dist)) || Date.now() - (failed.get(plan.dist) ?? 0) < 60_000) return
    let next: RelayEngine
    try { verifyRelease(plan.dist, engine.version); next = await loadEngine(plan.dist, origin) }
    catch (error) { failed.set(plan.dist, Date.now()); console.error(`[masp] relay could not load the installed release: ${error instanceof Error ? error.message : String(error)}`); return }
    if (engine.busy()) return
    loaded.add(canonical(plan.dist))
    const previous = engine
    engine = next
    await previous.stop()
    engine.start(canElicit)
    console.error(`[masp] relay moved from ${previous.version} to ${engine.version}`)
    // The host is not told when the new release's tool definitions differ: tools lead every request, so a changed list
    // would void the cache of every open conversation. Open sessions keep the list they have (calls still reach the new
    // engine); a new session gets the new one.
  }
  const maybeSwitch = (): Promise<void> => {
    swap ??= switchEngine().catch(() => {}).finally(() => { swap = undefined })
    return swap
  }

  downstream.setRequestHandler(ListToolsRequestSchema, () => ({ tools: engine.tools() }))
  downstream.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    await maybeSwitch()
    const progressToken = extra._meta?.progressToken
    return await engine.call({ name: request.params.name, arguments: request.params.arguments, _meta: request.params._meta }, {
      signal: extra.signal,
      elicit: (elicitation, signal) => extra.sendRequest(elicitation as Parameters<typeof extra.sendRequest>[0], ElicitResultSchema, { signal, timeout: 600_000 }),
      progress: progress => {
        if (progressToken !== undefined) void extra.sendNotification({ method: "notifications/progress", params: { ...progress, progressToken } } as Parameters<typeof extra.sendNotification>[0]).catch(() => {})
      },
    })
  })
  downstream.oninitialized = () => {
    const caps = downstream.getClientCapabilities()
    canElicit = caps?.elicitation !== undefined && (caps.elicitation.form !== undefined || Object.keys(caps.elicitation).length === 0)
    initialized = true
    engine.start(canElicit)
  }
  downstream.onclose = () => { void engine.stop() }
  // An idle session makes no calls, so the installation is also checked on a timer.
  const watch = setInterval(() => { void maybeSwitch() }, 5_000)
  watch.unref()
  await downstream.connect(new StdioServerTransport())
  process.stdin.once("end", () => { void downstream.close() })
}
