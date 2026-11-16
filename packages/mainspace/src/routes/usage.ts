import { Hono } from "hono"
import { Platform, UsageGroup, UsageMeasure, UsageReport } from "@masp/shared"
import type { AuthService } from "../services/auth.js"
import type { UsageService } from "../services/usage.js"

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
