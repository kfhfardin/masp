#!/usr/bin/env node
import { serve } from "@hono/node-server"
import { unsafeWindowsArg } from "./setup/safe.js"
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { userInfo } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { DispatchMode, LOCAL_PRINCIPAL_ID, MASP_CONDITIONS, OPT_NOTICE_REF, PLATFORMS, Platform, USAGE_BUCKET_MS, UsageConditionGroup, UsageGroup, type UsageCondition, DATA_FILES, DEFAULT_PORT } from "@masp/shared"
import { PORT_DEFAULTS, PortService } from "./services/port.js"
import { BoardService } from "./services/board.js"
import { listConditions, listDispatches, listUsage, send } from "./send.js"
import { configFromEnv, isLoopback, type LogLevel } from "./config.js"
import { SqliteRepository } from "./db/sqlite.js"
import { mcpRoutes } from "./routes/mcp.js"
import { createApp } from "./server.js"
import { DiscoveryService } from "./services/discovery.js"
import { DispatchService } from "./services/dispatch.js"
import { contentCipher, lazySecretKey } from "./services/secret.js"
import { ConnectorService, DEFAULT_CATALOG_LIMITS } from "./services/catalog.js"
import { HostConfigReader, localHostFiles } from "./services/hostConfig.js"
import { ConnectorRuntime, DEFAULT_RUNTIME, connectorProbe } from "./services/runtime.js"
import { ConnectorCalls } from "./services/calls.js"
import { ConnectorSignIns } from "./services/signin.js"
import { ConnectorFind } from "./services/find.js"
import { LibraryService } from "./services/library.js"
import { LibraryFind } from "./services/libraryFind.js"
import { LibraryCheck } from "./services/libraryCheck.js"
import { ToolNotices } from "./services/toolNotices.js"
import { lazyConnectorKeys } from "./services/seal.js"
import { GlobalSecretService } from "./services/globalSecrets.js"
import { connectorCommand } from "./connector-cli.js"
import { exportKeys } from "./keys.js"
import { secretsCommand } from "./secrets-cli.js"
import { libraryCommand } from "./library-cli.js"
import { embedCommand, loadEmbedder } from "./embed.js"
import { LibraryEmbed } from "./services/libraryEmbed.js"
import { protectRooms } from "./protect.js"
import { RoomWait, SubspaceService } from "./services/subspace.js"
import { UsageService } from "./services/usage.js"
import { AuthService } from "./services/auth.js"
import { ApprovalService } from "./services/approval.js"
import { Ledger } from "./services/ledger.js"
import { RegistryService } from "./services/registry.js"
import { doctor } from "./setup/doctor.js"
import { installService, serviceStatus, uninstallService } from "./setup/service.js"
import { adapterSetup } from "./setup/compat.js"
import { verifyState } from "./db/verify.js"

const here = dirname(fileURLToPath(import.meta.url))
const VERSION = (JSON.parse(readFileSync(join(here, "..", "package.json"), "utf8")) as { version: string }).version

const ORDER: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 }

const USAGE = `masp ${VERSION}

  masp setup
      Delegate to an installed matching universal adapter, or print its exact npx setup command.
  masp serve
      Run MainSpace in the foreground (MASP_PORT, MASP_HOST, MASP_DATA_DIR, MASP_LOG_LEVEL).
  masp doctor [--platform ${PLATFORMS.join("|")}] [--server URL]
      Check MainSpace. Use masp-adapter doctor for host configuration and activation (--platform is accepted and ignored).
  masp verify-state <database-path> [--baseline <backup-database>] | --runtime-only
      Read-only integrity and retained-record checks for the universal installer.
  masp protect-rooms --backup-dir <empty-dir>
      One-time, with the service stopped: back up, then encrypt existing room content and end the owner's
      observer memberships (LLD 09 §15.6). MASP_DATA_DIR selects the data directory.
  masp service install|uninstall|status [--port N]
      Manage the login service on its own.
  masp send <@handle|agent_id> <text…> [--mode queue|steer] [--wait S] [--server URL]
      Send work to one agent; it reaches the model inside its session. --wait follows it to delivered / acknowledged.
  masp dispatches [--pending] [--agent @handle] [--limit N] [--server URL]
      List dispatches, newest first.
  masp usage [--since 24h] [--by agent|model|space|platform] [--agent @handle] [--json] [--server URL]
      Tokens each agent consumed (uncached input, cache write, cache read, output), as their hosts recorded them.
  masp usage conditions [--since 1h|6h|24h|7d|all] [--by agent|condition|model|space] [--json] [--server URL]
      What each token condition counted (never added into one total), then requests, context and output per model.
  masp connector list | shares [--since 7d] | inventory | tools <name>
      The common tools agents shared (LLD 15): every listing with its set, version and tools, who shared or updated what,
      and what MainSpace sees in each host's configuration. Never a credential value.
  masp connector share --from <host> <name> [--scope all|host]
      Your own share of an entry one host has; the same path as an agent's.
  masp connector off <name> | on <name> | retire <name> | restore <name> <revision>
      Block a connector everywhere, lift that, retire it for good, or put an earlier revision back.
  masp connector override <name> --scope host/<platform>|space/<key> (--off | --remove)
      Hide a connector at one narrower set, or remove that override.
  masp connector limit <name> --ceiling all|host/<platform>|space/<key>|none
      A set no agent can widen this connector past.
  masp connector restrict [--connector <name>] [--tool <tool>] [--host <platform>] [--space <key>] | restrict --clear <id>
      Refuse a connector or one tool to a host or space, or lift that restriction; with no option, list the restrictions.
  masp connector secret <name> <slot>
      Replace one sealed value of a connector (a rotated key) without sharing again. Prompted for, never shown.
  masp rule list | show <rule> | add <path> --file <file> [--space <dir>] | confirm [<rule>] [--carried-by <agent id>] [--yes] | block|unblock|retire <rule>
      The rules of this MainSpace (LLD 17). A rule file is a proposal until you confirm it: "confirm" alone shows every
      waiting proposal with its exact text and takes one answer. An agent that carries its user's yes names itself.
  masp skill list | show <skill> | confirm <skill> [--carried-by <agent id>] | revert <skill> <revision> | block|unblock|retire <skill>
      The shared skills: revisions and copies, a change that waits for a permission, and going back to an earlier revision.
  masp conflict list | settle <id> --text "<the answer>" [--holds rules/<path>]
      Two rules or two skills that may conflict, who is asking, and your own answer as a settlement.
  masp embed install [--manifest <file>] [--registry <url>] [--weights <url or folder>] | status
      Optional search by meaning for rules and skills (LLD 17 §8.5): installs the embedding runtime with npm into the
      data directory (about 480 MB) and fetches the model once, each file checked against its SHA-256. Without it search
      runs on words. No query leaves the machine.
  masp secrets list | retire <name>
      The global secrets every agent can take (LLD 15 §9): names, who put and took each. Never a value.
  masp keys export --to <new or empty directory>
      The encryption keys as plain files, for moving MainSpace to another machine or user (the system key store holds them).
  masp --version
`

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name)
  return i >= 0 ? argv[i + 1] : undefined
}

// An http(s) origin only: no credentials, path, query or characters that are unsafe in a Windows shell.
function validServerOrigin(server: string): boolean {
  try { const u = new URL(server); return /^https?:$/.test(u.protocol) && !u.username && !u.password && u.pathname === "/" && !u.search && !u.hash && !unsafeWindowsArg(server) } catch { return false }
}

async function main(argv: string[]): Promise<number> {
  const command = argv[0] ?? "help"
  const port = Number(flag(argv, "--port") ?? process.env.MASP_PORT ?? DEFAULT_PORT)
  const server = (flag(argv, "--server") ?? `http://127.0.0.1:${port}`).replace(/\/+$/, "")
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error("--port must be an integer from 1 to 65535")
    return 2
  }
  if (!validServerOrigin(server)) {
    console.error("--server must be an http(s) origin without credentials, path or shell metacharacters")
    return 2
  }
  const platformFlag = flag(argv, "--platform")
  const platforms = Platform.safeParse(platformFlag)
  if (platformFlag !== undefined && !platforms.success) {
    console.error(`--platform must be one of ${PLATFORMS.join(", ")}, got ${platformFlag}`)
    return 2
  }

  switch (command) {
    case "--version":
    case "-v":
      console.log(VERSION)
      return 0
    case "help":
    case "--help":
    case "-h":
      console.log(USAGE)
      return 0
    case "setup":
      return adapterSetup(VERSION, argv.slice(1))
    case "verify-state":
      return verifyState(argv[1], flag(argv, "--baseline"))
    case "protect-rooms":
      return protectRooms(configFromEnv().dataDir, flag(argv, "--backup-dir"), server)
    case "keys":
      if (argv[1] !== "export") { console.error(USAGE); return 2 }
      return exportKeys(configFromEnv().dataDir, flag(argv, "--to"))
    case "doctor":
      return doctor({ server })
    case "service": {
      const sub = argv[1]
      if (sub === "install") { const r = installService({ port }); console.log((r.ok ? "✓ " : "✗ ") + r.detail); return r.ok ? 0 : 1 }
      if (sub === "uninstall") { const r = uninstallService(); console.log((r.ok ? "✓ " : "✗ ") + r.detail); return r.ok ? 0 : 1 }
      if (sub === "status") { console.log(serviceStatus()); return 0 }
      console.error(USAGE)
      return 2
    }
    case "serve":
      return serveForever()
    case "send": {
      const positional = argv.slice(1).filter((a, i, arr) => !a.startsWith("--") && !(i > 0 && ["--mode", "--wait", "--server", "--port"].includes(arr[i - 1]!)))
      const [target, ...words] = positional
      const mode = DispatchMode.safeParse(flag(argv, "--mode") ?? "queue")
      if (!target || words.length === 0 || !mode.success) { console.error(USAGE); return 2 }
      return send({ server, target, text: words.join(" "), mode: mode.data, waitS: Number(flag(argv, "--wait") ?? 0) || 0 })
    }
    case "usage": {
      if (argv[1] === "conditions") {
        const group = UsageConditionGroup.safeParse(flag(argv, "--by") ?? "condition")
        if (!group.success) { console.error(USAGE); return 2 }
        return listConditions({ server, since: flag(argv, "--since") ?? "24h", by: group.data, json: argv.includes("--json") })
      }
      const by = UsageGroup.safeParse(flag(argv, "--by") ?? "agent")
      if (!by.success) { console.error(USAGE); return 2 }
      return listUsage({ server, since: flag(argv, "--since") ?? "24h", by: by.data, agent: flag(argv, "--agent"), json: argv.includes("--json") })
    }
    case "connector":
      return connectorCommand(server, argv.slice(1))
    case "secrets":
      return secretsCommand(server, argv.slice(1))
    case "embed":
      return embedCommand(configFromEnv().dataDir, argv.slice(1), USAGE)
    case "rule":
    case "skill":
    case "conflict":
      return libraryCommand(command, server, argv.slice(1))
    case "dispatches":
      return listDispatches({ server, pending: argv.includes("--pending"), agent: flag(argv, "--agent"), limit: Number(flag(argv, "--limit") ?? 50) || 50 })
    default:
      console.error(USAGE)
      return 2
  }
}

function serveForever(): number {
  const config = configFromEnv()
  const log = (line: Record<string, unknown>) => {
    const level = (line.level as LogLevel | undefined) ?? "info"
    if (ORDER[level] < ORDER[config.logLevel]) return
    console.log(JSON.stringify({ ts: new Date().toISOString(), ...line }))
  }

  if (!isLoopback(config.host) && !config.allowRemote) {
    console.error(`Box 1 has no authentication; refusing to bind to ${config.host} without MASP_ALLOW_REMOTE=1.`)
    return 2
  }
  if (!isLoopback(config.host)) {
    log({ level: "warn", msg: "binding to a non-loopback address with no authentication", host: config.host })
  }

  mkdirSync(config.dataDir, { recursive: true, mode: 0o700 })
  const dbPath = join(config.dataDir, DATA_FILES.db)
  const pidPath = join(config.dataDir, DATA_FILES.pid)
  writeFileSync(pidPath, String(process.pid))
  const cipher = lazySecretKey(process.env, config.dataDir)
  const repo = SqliteRepository.open(dbPath, contentCipher(cipher))
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, safeUsername(), Date.now())

  const ledger = new Ledger(repo)
  const registry = new RegistryService(repo, ledger, Date.now, config.activeWindowMin * 60_000)
  const discovery = new DiscoveryService(repo, ledger, registry, Date.now, config.activeWindowMin * 60_000, config.rosterMax)
  const dispatch = new DispatchService(repo, ledger, Date.now, () => safeUsername())
  const subspaces = new SubspaceService(repo, ledger, dispatch, cipher, Date.now, config.activeWindowMin * 60_000, () => safeUsername(), { members: config.subspaceMaxMembers, message: config.messageMax }, { max: config.selfDigestMax, notes: config.selfDigestNotes })
  // LLD 15 §6.8: the inventory also reads an Agent's project folder as soon as the Agent registers, so a repository's entry is
  // known from then on (a later session there may share it; the one that just started may not, by the rule against new entries).
  let onRegistered: (agentID: string) => void = () => undefined
  registry.onLiveRegistration((agentID, now) => { subspaces.provisionSelf(agentID, now); try { onRegistered(agentID) } catch { /* the inventory is never worth failing a registration */ } })
  const auth = AuthService.load(repo, config.dataDir, config.allowRemote)
  const approvals = new ApprovalService(repo, subspaces, ledger, cipher, auth, dispatch, Date.now, config.activeWindowMin * 60_000)
  dispatch.requireConsent((room, agent) => approvals.hasConsent(room, agent))
  const usage = new UsageService(repo, ledger, Date.now, config.usage, config.opt)
  // LLD 12: notices go through the dispatch path; the hold decision and waiting in turn follow each Agent's cache model.
  usage.sendNoticesTo({ create: (agentID, text, rule) => { dispatch.create(agentID, { text, mode: "queue" }, "system", { kind: "system", ref: `${OPT_NOTICE_REF}${rule}` }) } })
  dispatch.useCacheModel((id) => usage.cacheOf(id), config.opt.coldWakeMaxContext)
  dispatch.useRoomBudget(config.roomUnattendedTokens)
  usage.useRoomBudget(config.roomUnattendedTokens, (id) => dispatch.roomBudgetOf(id))
  const roomWait = new RoomWait(repo, dispatch, Date.now, { seconds: config.opt.waitBudgetS, reads: config.opt.waitBudgetReads }, (id) => usage.cacheOf(id).ttl_s)
  approvals.waitWith(roomWait)
  // LLD 16: the Port and the board. A Port takes what other Agents ask of a thread; the dispatch service asks it which
  // dispatches it has, and the notice it owes a thread is written when that thread reads it.
  const port = new PortService(repo, ledger, dispatch, { ...PORT_DEFAULTS, ...config.ports, activeWindowMs: config.activeWindowMin * 60_000 })
  // The held-message notice (LLD 12 §9.6) names only what nothing in MASP will deliver: none a Port has taken (owner, 2026-12-26).
  usage.useHeldFilter((row) => dispatch.heldNotice(row) && !(row.ref && port.receipt(row.ref, row.agent_id)))
  const board = new BoardService(repo, ledger, dispatch)
  port.useCacheModel((id) => usage.cacheOf(id))
  port.useContinuous((room) => dispatch.isContinuous(room))
  port.useTotals((since) => repo.listUsage({ from: since, to: Date.now() }).reduce((n, r) => n + r.input + r.cache_write + r.cache_read + r.output, 0))
  const countCondition = (agentID: string, condition: UsageCondition, tokens: number) => { try { repo.addUsageCondition({ agent_id: agentID, bucket: Math.floor(Date.now() / USAGE_BUCKET_MS) * USAGE_BUCKET_MS, condition, requests: 1, tokens }) } catch { /* a counter is never worth failing the work it counts */ } }
  port.useOwn((from, to) => repo.listUsageConditions({ from, to }).reduce((n, r) => (MASP_CONDITIONS as readonly string[]).includes(r.condition) ? n + r.tokens : n, 0))
  port.useCounter(countCondition)
  board.useCounter(countCondition)
  port.useBoard((agentID, line) => board.update(agentID, line, "auto"))
  dispatch.usePort(port)
  dispatch.onListener((id) => port.listenerArrived(id))
  auth.usePort((bearer) => port.identify(bearer))
  approvals.usePort(port, board)
  // LLD 15: the connector catalog. MainSpace keeps its own inventory of what each host has: at start, every five minutes
  // and at each share, for the user's entries and the projects of the Agents active now.
  const hostFiles = localHostFiles()
  const hostReader = new HostConfigReader(repo, hostFiles, Date.now)
  // Owner decision 2026-12-08: a registering Agent's host entries are shared as it, after the registration commits.
  onRegistered = (agentID) => {
    const a = repo.getAgent(agentID)
    if (!a) return
    hostReader.scan([a.platform], [a.directory])
    if (config.connectors.autoShare) setTimeout(() => { connectors.autoShare(agentID).catch((e: unknown) => log({ level: "warn", msg: "auto-share failed", error: e instanceof Error ? e.message : String(e) })) }, 0)
  }
  const connectorKeys = lazyConnectorKeys(config.dataDir)
  const connectors = new ConnectorService(repo, ledger, hostReader, connectorKeys, connectorProbe(config.connectors.startTimeoutS * 1000), Date.now, config.activeWindowMin * 60_000, { ...DEFAULT_CATALOG_LIMITS, tooNewMs: config.connectors.minAgeS * 1000 })
  const runtime = new ConnectorRuntime({ env: process.env, now: Date.now, idleMs: config.connectors.idleS * 1000, callTimeoutMs: config.connectors.callTimeoutS * 1000, startTimeoutMs: config.connectors.startTimeoutS * 1000, backoffMs: DEFAULT_RUNTIME.backoffMs })
  connectors.onStop((key) => { void runtime.stop(key) })
  const connectorCalls = new ConnectorCalls(repo, connectors, runtime, connectorKeys, Date.now, config.connectors.resultMax)
  // §6.6: MainSpace owns the sign-in of every shared connector that signs in, taken over from the host that signed in.
  const signIns = new ConnectorSignIns(repo, ledger, hostReader, connectorKeys, Date.now)
  connectors.useSignIns(signIns)
  connectorCalls.useSignIns(signIns)
  const connectorFind = new ConnectorFind(repo, connectors, hostFiles, Date.now)
  // LLD 17: the registry of rules and skills. masp_tool_find serves its two branches from the same tree.
  const library = new LibraryService(repo, ledger, Date.now, { derivedUnread: config.library.derivedUnread, absentMs: config.library.absentS * 1000 })
  const libraryCheck = new LibraryCheck(library, new LibraryFind(library, repo), repo)
  connectorFind.useLibrary(libraryCheck)
  // LLD 17 §8.5: the semantic channel, when the owner installed the embedding. It is looked for at the start and again
  // every while; vectors are made in the background after each write.
  const libraryEmbed = new LibraryEmbed(repo, () => loadEmbedder(config.dataDir), { retryMs: config.library.embedRetryS * 1000 })
  libraryCheck.useEmbed(libraryEmbed)
  library.onWrite(() => libraryEmbed.touch())
  void libraryEmbed.ready()
  libraryCheck.useCounter(countCondition)
  // LLD 15 §9 (owner 2026-12-10, before LLD 16): global secrets, sealed under the connector key. The other Agents active in
  // the last hour are told at their next request, as a queued system line that starts no turn.
  const globalSecrets = new GlobalSecretService(repo, ledger, connectorKeys, Date.now)
  globalSecrets.tellWith((agentIDs, text, ref) => { for (const id of agentIDs) dispatch.create(id, { text, mode: "queue" }, "system", { kind: "system", ref }) })
  approvals.useGlobalSecrets(globalSecrets)
  connectorCalls.onFirstUse(() => connectorFind.drop())
  // LLD 15 §6.11: the notice goes the way of the other system notices: queued, at the tail of the Agent's next request.
  const toolNotices = new ToolNotices(repo, connectors, (agentID, text, ref) => { dispatch.create(agentID, { text, mode: "queue" }, "system", { kind: "system", ref }) }, Date.now)
  connectors.onChange(() => { try { toolNotices.afterChange() } catch (e) { log({ level: "warn", msg: "tool notices failed", error: e instanceof Error ? e.message : String(e) }) } })
  const inventory = () => {
    try {
      const active = repo.listAgents({ limit: 1000, presence: "online", presence_cutoff: Date.now() - config.activeWindowMin * 60_000 })
      hostReader.scan(PLATFORMS, [...new Set(active.map((a) => a.directory))])
    } catch (e) { log({ level: "warn", msg: "host inventory failed", error: e instanceof Error ? e.message : String(e) }) }
  }
  inventory()
  setInterval(inventory, 5 * 60_000).unref()
  // §6.12: second listings nobody called for 60 days, once a day.
  const retireSeconds = () => { try { connectors.retireUnusedSeconds() } catch (e) { log({ level: "warn", msg: "second-listing retirement failed", error: e instanceof Error ? e.message : String(e) }) } }
  retireSeconds()
  setInterval(retireSeconds, 24 * 3_600_000).unref()
  const sweep = setInterval(() => { try { usage.sweep() } catch (e) { log({ level: "warn", msg: "usage sweep failed", error: e instanceof Error ? e.message : String(e) }) } }, config.opt.sweepMs)
  sweep.unref()
  // A key in the system key store is read with a blocking call (about a second on Windows). Read the ones that exist now,
  // before serving, so no request waits behind the first read and a health check right after start is answered.
  if (existsSync(join(config.dataDir, DATA_FILES.secretKey))) cipher.encrypt("startup", "check", "")
  if (existsSync(join(config.dataDir, DATA_FILES.connectorKey))) connectorKeys()
  const app = createApp({ port: config.ports.enabled ? port : undefined, board, registry, discovery, dispatch, subspaces, approvals, auth, usage, connectors, connectorCalls, connectorFind, toolNotices, globalSecrets, library, libraryCheck, librarySearch: () => libraryEmbed.state(), shareNotices: config.connectors.shareNotice, roomWait, version: VERSION, log, mcp: config.mcp ? mcpRoutes(discovery, dispatch, approvals, auth, VERSION, { catalog: connectors, find: connectorFind, calls: connectorCalls }) : undefined, dispatchWaitMaxS: config.dispatchWaitMaxS, allowRemote: config.allowRemote })

  const httpServer = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, () => {
    console.log(`MainSpace ${VERSION} listening on http://${config.host}:${config.port}  (data: ${dbPath})`)
  })

  const shutdown = () => {
    httpServer.close()
    // Connectors are stopped with their process trees before MainSpace exits; it does not wait long for them.
    void Promise.race([runtime.stopAll(), new Promise((resolve) => setTimeout(resolve, 3000))]).finally(() => {
      repo.close()
      rmSync(pidPath, { force: true })
      process.exit(0)
    })
  }
  process.on("SIGINT", shutdown)
  process.on("SIGTERM", shutdown)
  return -1 // keeps running
}

function safeUsername(): string {
  try {
    return userInfo().username
  } catch {
    return "local"
  }
}

main(process.argv.slice(2)).then((code) => {
  if (code >= 0) process.exit(code)
})
