import { Hono } from "hono"
import { agentsRoutes } from "./routes/agents.js"
import { eventsRoutes } from "./routes/events.js"
import { healthRoutes } from "./routes/health.js"
import { principalRoutes } from "./routes/principal.js"
import { dispatchesRoutes } from "./routes/dispatches.js"
import { directoryRoutes, rosterRoutes } from "./routes/roster.js"
import { subspacesRoutes } from "./routes/subspaces.js"
import { uiRoutes } from "./routes/ui.js"
import type { DiscoveryService } from "./services/discovery.js"
import type { DispatchService } from "./services/dispatch.js"
import type { SubspaceService } from "./services/subspace.js"
import type { RegistryService } from "./services/registry.js"

export interface AppDeps {
  registry: RegistryService
  discovery: DiscoveryService
  dispatch: DispatchService
  subspaces: SubspaceService
  version: string
  dispatchWaitMaxS?: number | undefined
  log?: (line: Record<string, unknown>) => void
  // Box 2: the MCP server, mounted at /mcp when given (routes/mcp.ts); absent when MASP_MCP=0.
  mcp?: Hono | undefined
}

export function createApp({ registry, discovery, dispatch, subspaces, version, log, mcp, dispatchWaitMaxS }: AppDeps): Hono {
  const app = new Hono()

  app.use("*", async (c, next) => {
    await next()
    c.header("X-MASP-Version", version)
  })

  app.onError((err, c) => {
    const requestID = crypto.randomUUID()
    log?.({ level: "error", msg: "unhandled", request_id: requestID, path: c.req.path, error: err.message, stack: err.stack })
    return c.json({ error: "INTERNAL", request_id: requestID }, 500)
  })

  app.route("/v1/agents", agentsRoutes(registry, discovery, dispatch))
  app.route("/v1/dispatches", dispatchesRoutes(dispatch, dispatchWaitMaxS ?? 30))
  app.route("/v1/roster", rosterRoutes(discovery, subspaces))
  app.route("/v1/subspaces", subspacesRoutes(subspaces))
  app.route("/v1/directory", directoryRoutes(discovery))
  app.route("/v1/events", eventsRoutes(registry))
  app.route("/v1/principal", principalRoutes(registry))
  app.route("/healthz", healthRoutes(registry, version))
  if (mcp) app.route("/mcp", mcp)
  app.route("/", uiRoutes())

  return app
}
