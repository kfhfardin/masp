import { isLoopbackHost } from "@masp/shared"
import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { agentsRoutes } from "./routes/agents.js"
import { eventsRoutes } from "./routes/events.js"
import { healthRoutes } from "./routes/health.js"
import { principalRoutes } from "./routes/principal.js"
import { dispatchesRoutes } from "./routes/dispatches.js"
import { directoryRoutes, rosterRoutes } from "./routes/roster.js"
import { invitationsRoutes, subspacesRoutes } from "./routes/subspaces.js"
import { uiRoutes } from "./routes/ui.js"
import { approvalsRoutes } from "./routes/approvals.js"
import { usageRoutes } from "./routes/usage.js"
import { connectorsRoutes } from "./routes/connectors.js"
import { secretsRoutes } from "./routes/secrets.js"
import type { GlobalSecretService } from "./services/globalSecrets.js"
import type { ConnectorService } from "./services/catalog.js"
import type { ConnectorCalls } from "./services/calls.js"
import type { ConnectorFind } from "./services/find.js"
import type { ToolNotices } from "./services/toolNotices.js"
import { AuthError, type AuthService } from "./services/auth.js"
import type { ApprovalService } from "./services/approval.js"
import type { ContentfulStatusCode } from "hono/utils/http-status"
import type { DiscoveryService } from "./services/discovery.js"
import type { DispatchService } from "./services/dispatch.js"
import type { RoomWait, SubspaceService } from "./services/subspace.js"
import type { RegistryService } from "./services/registry.js"
import type { UsageService } from "./services/usage.js"
import type { PortService } from "./services/port.js"
import type { BoardService } from "./services/board.js"
import { portRoutes } from "./routes/port.js"
import { libraryRoutes } from "./routes/library.js"
import type { LibraryService } from "./services/library.js"
import type { LibraryCheck } from "./services/libraryCheck.js"

export interface AppDeps {
  port?: PortService | undefined
  board?: BoardService | undefined
  registry: RegistryService
  discovery: DiscoveryService
  dispatch: DispatchService
  subspaces: SubspaceService
  approvals: ApprovalService
  auth: AuthService
  // LLD 11: token usage per Agent; absent in callers that do not serve it.
  usage?: UsageService | undefined
  // LLD 15: the connector catalog; absent in callers that do not serve it.
  connectors?: ConnectorService | undefined
  connectorCalls?: ConnectorCalls | undefined
  connectorFind?: ConnectorFind | undefined
  toolNotices?: ToolNotices | undefined
  // LLD 17: the registry of rules and skills; absent in callers that do not serve it.
  library?: LibraryService | undefined
  libraryCheck?: LibraryCheck | undefined
  // How rules and skills are searched now: by words, or by words and meaning when the embedding is installed.
  librarySearch?: (() => "words" | "meaning") | undefined
  // LLD 15 §9: the global secrets; absent in callers that do not serve them.
  globalSecrets?: GlobalSecretService | undefined
  // LLD 15 §8.1: MASP_SHARE_NOTICE=off stops the user's local notice of shares.
  shareNotices?: boolean | undefined
  version: string
  dispatchWaitMaxS?: number | undefined
  // MASP_ALLOW_REMOTE=1: the server is deliberately reachable under a non-loopback name, so the Host check is skipped.
  allowRemote?: boolean | undefined
  log?: (line: Record<string, unknown>) => void
  // Box 2: the MCP server, mounted at /mcp when given (routes/mcp.ts); absent when MASP_MCP=0.
  mcp?: Hono | undefined
  // LLD 12 §9.4: waiting in turn; its bound is reset by a user prompt.
  roomWait?: RoomWait | undefined
}

export const MAX_BODY_BYTES = 256 * 1024
// LLD 17 §9.1: one upload carries skill folders (a SKILL.md of up to 200,000 characters and its Markdown files).
export const CATALOGUE_BODY_BYTES = 4 * 1024 * 1024
// The hostname a request was addressed to, without port or IPv6 brackets.
const hostnameOf = (host: string | undefined): string => {
  const bracketed = (host ?? "").match(/^\[([^\]]+)\](?::\d+)?$/)
  return (bracketed ? bracketed[1]! : (host ?? "").replace(/:\d+$/, "")).toLowerCase()
}

export function createApp({ port, board, registry, discovery, dispatch, subspaces, approvals, auth, usage, connectors, connectorCalls, connectorFind, toolNotices, globalSecrets, library, libraryCheck, librarySearch, shareNotices, version, log, mcp, dispatchWaitMaxS, allowRemote, roomWait }: AppDeps): Hono {
  const app = new Hono()

  // No valid request is near this size (a room message is at most 16,000 characters, a secret 8 KB), so a larger body
  // is refused before it is buffered and parsed.
  const tooLarge = (c: { json: (body: unknown, status: 413) => Response }) => c.json({ error: "PAYLOAD_TOO_LARGE" }, 413)
  const small = bodyLimit({ maxSize: MAX_BODY_BYTES, onError: tooLarge }), catalogue = bodyLimit({ maxSize: CATALOGUE_BODY_BYTES, onError: tooLarge })
  app.use("*", (c, next) => (c.req.path === "/v1/catalogue/upload" ? catalogue(c, next) : small(c, next)))

  // Browser guard for every route. A page the user opens cannot reach MainSpace by rebinding a name to loopback
  // (the Host is not a loopback name), by a cross-site or other-port request (Sec-Fetch-Site, Origin), or by
  // presenting a foreign Origin. Command-line and adapter clients send none of these browser headers.
  app.use("*", async (c, next) => {
    const host = c.req.header("host")
    if (!allowRemote && !isLoopbackHost(hostnameOf(host))) return c.json({ error: "FORBIDDEN" }, 403)
    const site = c.req.header("sec-fetch-site")
    if (site === "cross-site" || site === "same-site") return c.json({ error: "SAME_ORIGIN_REQUIRED" }, 403)
    if (c.req.header("origin") && !auth.sameOrigin(c.req.raw)) return c.json({ error: "SAME_ORIGIN_REQUIRED" }, 403)
    await next()
  })

  app.use("*", async (c, next) => {
    await next()
    c.header("X-MASP-Version", version)
  })

  app.onError((err, c) => {
    if (err instanceof AuthError) return c.json({ error: err.code }, err.status as ContentfulStatusCode)
    const requestID = crypto.randomUUID()
    log?.({ level: "error", msg: "unhandled", request_id: requestID, path: c.req.path, error: err.message, stack: err.stack })
    return c.json({ error: "INTERNAL", request_id: requestID }, 500)
  })

  app.use("/v1/*", async (c, next) => {
    const path = c.req.path, method = c.req.method
    const who = auth.identify(c.req.raw)
    // LLD 16 §7.11: a Port acts for its thread in MASP's rooms and tools, and nowhere else: it reports no activity, usage or
    // steps, and takes no dispatch.
    if (who?.kind === "agent" && who.via === "port" && !(path.startsWith("/v1/subspaces") || path === "/v1/directory" || path === "/v1/connectors/find" || path === "/v1/connectors/call")) throw new AuthError("FORBIDDEN", 403)
    if (path === "/v1/events" || path.startsWith("/v1/secrets")) auth.human(c.req.raw)
    // LLD 17: an Agent's adapter sends the start catalogue, reads the keys of its Agent's set and fetches the texts of a
    // match (routes/library.ts binds each to the adapter's Agent). Every other rule, skill and conflict route is the owner's.
    const libraryPath = ["/v1/rules", "/v1/skills", "/v1/conflicts"].some((base) => path === base || path.startsWith(base + "/"))
    if (libraryPath &&!((path === "/v1/rules" || path === "/v1/skills") && method === "GET") && !(path === "/v1/rules/texts" && method === "POST")) auth.human(c.req.raw)
    // LLD 15: the catalog is the owner's to read and control. The share route admits an Agent through its host's adapter
    // credential, or the owner (routes/connectors.ts).
    // The share notices: only a platform's own adapter credential, for that platform (as for invitations, LLD 10 §10).
    if (path === "/v1/connectors/notices") {
      if (who?.kind !== "adapter") throw new AuthError("FORBIDDEN", 403)
      if (c.req.query("platform") !== who.platform) throw new AuthError("FORBIDDEN", 403)
    } else if (path.startsWith("/v1/connectors") && !((path === "/v1/connectors/share" || path === "/v1/connectors/call" || path === "/v1/connectors/find") && method === "POST")) auth.human(c.req.raw)
    if (path === "/v1/agents" && method === "POST") {
      if (who?.kind !== "adapter") throw new AuthError()
      const input = await c.req.raw.clone().json() as { platform?: string }
      if (input.platform !== who.platform) throw new AuthError("FORBIDDEN", 403)
    }
    // LLD 11: an Agent's adapter reports its usage; only the owner reads it. The notice worker (an adapter credential with no
    // Agent) may list and mark the warnings of its own host's Agents, nothing else.
    const usagePath = path.match(/^\/v1\/agents\/([^/]+)\/usage$/)
    if (usagePath) {
      if (method === "POST") {
        if (who?.kind === "human") throw new AuthError("FORBIDDEN", 403)
        auth.agent(c.req.raw, usagePath[1])
      } else auth.human(c.req.raw)
    }
    if (path === "/v1/usage" || path === "/v1/usage/metrics" || path === "/v1/usage/conditions") auth.human(c.req.raw)
    // LLD 12: the cache model and the held-message counts. The owner, or the adapter credential of the Agent's own platform;
    // never an Agent, so no usage figure can reach a model.
    // LLD 13 §5 and §9: the idle plan's inputs read the same way; the record of an idle action is the adapter's alone.
    const idlePath = path.match(/^\/v1\/agents\/([^/]+)\/idle$/)
    if (idlePath && method === "POST") {
      if (!who) throw new AuthError()
      if (who.kind !== "adapter") throw new AuthError("FORBIDDEN", 403)
    }
    const cachePath = path.match(/^\/v1\/agents\/([^/]+)\/(cache|idle)$/)
    if (cachePath || path === "/v1/usage/held") {
      if (!who) throw new AuthError()
      if (who.kind === "agent") throw new AuthError("FORBIDDEN", 403)
      if (who.kind === "human") auth.human(c.req.raw)
      else if (cachePath ? registry.get(cachePath[1]!)?.platform !== who.platform : c.req.query("platform") !== who.platform) throw new AuthError("FORBIDDEN", 403)
    }
    // `masp-adapter doctor`: the owner, or a platform's adapter credential asking about that platform only.
    if (path === "/v1/usage/status") {
      if (!who) throw new AuthError()
      if (who.kind === "agent" || (who.kind === "adapter" && c.req.query("platform") !== who.platform)) throw new AuthError("FORBIDDEN", 403)
      if (who.kind === "human") auth.human(c.req.raw)
    }
    if (path.startsWith("/v1/usage/warnings")) {
      if (!who) throw new AuthError()
      if (who.kind === "agent") throw new AuthError("FORBIDDEN", 403)
      if (who.kind === "human") auth.human(c.req.raw)
    }
    const ownPath = path.match(/^\/v1\/agents\/([^/]+)\/(activity|describe|whoami|dispatches|recovery)$/)
    if (ownPath) {
      if (ownPath[2] === "dispatches") {
        // The owner sends and reads an Agent's dispatches; any other caller must be that Agent.
        if (method === "POST") auth.human(c.req.raw)
        else if (who?.kind !== "human") auth.agent(c.req.raw, ownPath[1])
      } else {
        // activity, describe and whoami are the Agent's own: the owner credential never acts as the Agent, so the
        // ledger's actor is always the Agent. An unknown id still reaches the handler for its 404.
        if (who?.kind === "human") { if (registry.get(ownPath[1]!)) throw new AuthError("FORBIDDEN", 403) }
        else auth.agent(c.req.raw, ownPath[1])
      }
    }
    if (path.startsWith("/v1/dispatches")) {
      if (!who || who.kind === "human") auth.human(c.req.raw)
      else if (method === "GET" && path === "/v1/dispatches") {
        if (who.kind === "agent" && c.req.query("agent_id") !== who.agentID) throw new AuthError("FORBIDDEN", 403)
        if (who.kind === "adapter" && c.req.query("platform") !== who.platform) throw new AuthError("FORBIDDEN", 403)
      } else {
        // The raw owner of the dispatch, not the consent-filtered view: another Agent gets 403 whether or not the
        // recipient has joined the room yet, so the answer cannot reveal consent.
        const actor = auth.agent(c.req.raw, dispatch.agentOf(path.split("/")[3]!))
        if (method !== "GET") {
          const input = await c.req.raw.clone().json() as { agent_id?: string }
          if (input.agent_id !== actor.agentID) throw new AuthError("FORBIDDEN", 403)
        }
      }
    }
    // The per-Agent section (rooms, private memory) belongs to that Agent alone, not to the MainSpace owner.
    if (path === "/v1/roster" && c.req.query("agent_id")) auth.agent(c.req.raw, c.req.query("agent_id"))
    // LLD 10 §10: only a platform's own adapter credential lists its Agents' pending invitations; not the owner, not an Agent.
    // LLD 14 §4.6: new typed-confirmation codes go to that platform's adapter credential alone, for its local notice.
    if (path === "/v1/approvals/codes") {
      if (!who) throw new AuthError()
      if (who.kind !== "adapter" || c.req.query("platform") !== who.platform) throw new AuthError("FORBIDDEN", 403)
    }
    if (path === "/v1/invitations") {
      if (!who) throw new AuthError()
      if (who.kind !== "adapter" || c.req.query("platform") !== who.platform) throw new AuthError("FORBIDDEN", 403)
    }
    await next()
  })

  app.route("/v1/agents", agentsRoutes(registry, discovery, dispatch, subspaces, auth, { compacted: usage ? (id) => usage.compacted(id) : undefined, ended: (id, at) => { usage?.sessionEnded(id, at); port?.sessionEnded(id, at) }, prompt: (id) => { roomWait?.userPrompt(id); subspaces.userPrompt(id); try { toolNotices?.forAgent(id) } catch { /* a notice is never worth failing a prompt */ } } }))
  app.route("/v1/dispatches", dispatchesRoutes(dispatch, dispatchWaitMaxS ?? 30, auth))
  if (port) app.route("/v1/port", portRoutes(port, auth, (id) => registry.get(id)?.platform, board))
  app.route("/v1/roster", rosterRoutes(discovery, subspaces, auth, usage ? (id) => usage.workingRules(id) : undefined, connectorFind ? (id) => connectorFind.contextFor(id) : undefined, Boolean(port), port ? (id) => port.midturnMark(id) : undefined, libraryCheck ? (id) => libraryCheck.startFor(id) : undefined))
  app.route("/v1/subspaces", subspacesRoutes(subspaces, approvals, auth))
  app.route("/v1/invitations", invitationsRoutes(subspaces))
  app.route("/v1", approvalsRoutes(approvals, auth))
  if (usage) app.route("/v1", usageRoutes(usage, auth))
  if (connectors) app.route("/v1/connectors", connectorsRoutes(connectors, auth, connectorCalls, connectorFind, shareNotices ?? true, globalSecrets))
  if (globalSecrets) app.route("/v1/secrets", secretsRoutes(globalSecrets))
  if (library && libraryCheck) app.route("/v1", libraryRoutes(library, libraryCheck, auth, (id) => registry.get(id)))
  app.route("/v1/directory", directoryRoutes(discovery, auth))
  app.route("/v1/events", eventsRoutes(registry))
  app.route("/v1/principal", principalRoutes(registry))
  // LLD 17 §8.5: search runs on words alone until the owner installs the embedding (`masp embed install`); `doctor` says which.
  app.route("/healthz", healthRoutes(registry, version, library ? librarySearch ?? (() => "words") : undefined))
  if (mcp) app.route("/mcp", mcp)
  app.route("/", uiRoutes())

  return app
}
