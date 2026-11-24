import { Hono } from "hono"
import { IdleAction, Platform, UsageConditionGroup, UsageGroup, UsageMeasure, UsageReport } from "@masp/shared"
import type { AuthService } from "../services/auth.js"
import type { UsageService } from "../services/usage.js"
import { viewerOf } from "../services/viewer.js"

// LLD 11. The report route belongs to the Agent (its adapter); every read is the owner's, apart from the adapter's notice
// worker, which lists unnotified warnings of its own host's Agents and marks them shown. No route answers an Agent with
// usage figures, so none can reach a model. Access is decided in server.ts.

const PERIODS: Record<string, number> = { "1h": 3_600_000, "6h": 6 * 3_600_000, "24h": 24 * 3_600_000, "7d": 7 * 24 * 3_600_000, all: 0 }

export function usageRoutes(usage: UsageService, auth: AuthService): Hono {
  const r = new Hono()

  r.post("/agents/:id/usage", async (c) => {
    const parsed = UsageReport.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: "VALIDATION", issues: parsed.error.issues }, 400)
    const agent = usage.agentRow(c.req.param("id"))
    if (!agent) return c.json({ error: "NOT_FOUND" }, 404)
    const outcome = usage.record(agent, parsed.data)
    return "conflict" in outcome ? c.json({ error: "USAGE_CURSOR", expected: outcome.conflict }, 409) : c.json(outcome)
  })

  r.get("/agents/:id/usage", (c) => {
    const agent = usage.agentRow(c.req.param("id"))
    if (!agent) return c.json({ error: "NOT_FOUND" }, 404)
    const period = PERIODS[c.req.query("period") ?? "24h"]
    if (period === undefined) return c.json({ error: "VALIDATION", issues: [{ path: ["period"] }] }, 400)
    return c.json(usage.agent(agent, period))
  })

  r.get("/usage/metrics", (c) => {
    const period = PERIODS[c.req.query("period") ?? "1h"]
    const measure = UsageMeasure.safeParse(c.req.query("measure") ?? "total")
    if (!period || !measure.success) return c.json({ error: "VALIDATION", issues: [{ path: ["period", "measure"] }] }, 400)
    return c.json(usage.metrics(period, measure.data, c.req.query("rollup") === "1"))
  })

  r.get("/usage/warnings", (c) => {
    const who = auth.identify(c.req.raw)
    const unnotified = c.req.query("unnotified") === "1"
    if (who?.kind === "adapter") return c.json({ warnings: usage.warnings({ unnotified: true, platform: who.platform }) })
    return c.json({ warnings: usage.warnings({ unnotified }) })
  })

  r.post("/usage/warnings/:id/notified", (c) => {
    const who = auth.identify(c.req.raw)
    const changed = usage.notified(c.req.param("id"), who?.kind === "adapter" ? who.platform : undefined)
    return changed === undefined ? c.json({ error: "NOT_FOUND" }, 404) : c.json({ notified: changed })
  })

  // LLD 12 §12.3: what each condition counted, for the owner.
  r.get("/usage/conditions", (c) => {
    const period = PERIODS[c.req.query("period") ?? "24h"]
    const group = UsageConditionGroup.safeParse(c.req.query("group") ?? "condition")
    if (period === undefined || !group.success) return c.json({ error: "VALIDATION", issues: [{ path: ["period", "group"] }] }, 400)
    return c.json(usage.conditions(period, group.data))
  })

  // LLD 12 §9.6: recipients of one host with a held room message; for that host's notice worker or the owner. Metadata only.
  r.get("/usage/held", (c) => {
    const platform = Platform.safeParse(c.req.query("platform"))
    if (!platform.success) return c.json({ error: "VALIDATION", issues: [{ path: ["platform"] }] }, 400)
    return c.json(usage.held(platform.data, viewerOf(auth.identify(c.req.raw))))
  })

  // LLD 12 §9.1: one Agent's cache model, for the owner and that host's adapter.
  r.get("/agents/:id/cache", (c) => {
    if (!usage.agentRow(c.req.param("id"))) return c.json({ error: "NOT_FOUND" }, 404)
    return c.json(usage.cacheOf(c.req.param("id")))
  })

  // LLD 13 §5 and §9: the idle plan's inputs, for the owner and that host's adapter; the record of an idle action, for the
  // adapter only. Access is decided in server.ts.
  r.get("/agents/:id/idle", (c) => {
    const agent = usage.agentRow(c.req.param("id"))
    return agent ? c.json(usage.idleOf(agent)) : c.json({ error: "NOT_FOUND" }, 404)
  })

  r.post("/agents/:id/idle", async (c) => {
    const parsed = IdleAction.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: "VALIDATION", issues: parsed.error.issues }, 400)
    const agent = usage.agentRow(c.req.param("id"))
    if (!agent) return c.json({ error: "NOT_FOUND" }, 404)
    usage.idleAction(agent, parsed.data)
    return c.json({ recorded: true })
  })

  r.get("/usage/status", (c) => {
    const platform = Platform.safeParse(c.req.query("platform"))
    if (!platform.success) return c.json({ error: "VALIDATION", issues: [{ path: ["platform"] }] }, 400)
    return c.json(usage.status(platform.data))
  })

  r.get("/usage", (c) => {
    const now = Date.now()
    const group = UsageGroup.safeParse(c.req.query("group") ?? "agent")
    const from = c.req.query("from") === undefined ? now - 24 * 3_600_000 : Number(c.req.query("from"))
    const to = c.req.query("to") === undefined ? now + 1 : Number(c.req.query("to"))
    if (!group.success || !Number.isFinite(from) || !Number.isFinite(to) || to < from) return c.json({ error: "VALIDATION", issues: [{ path: ["group", "from", "to"] }] }, 400)
    const root = c.req.query("root")
    if (root && !usage.agentRow(root)) return c.json({ error: "NOT_FOUND" }, 404)
    return c.json(usage.rows(from, to, group.data, root))
  })

  return r
}
