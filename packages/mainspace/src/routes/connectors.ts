import { Hono } from "hono"
import type { ContentfulStatusCode } from "hono/utils/http-status"
import { CONNECTOR_TOOLS, ConnectorCallRequest, ConnectorShareRequest, Platform } from "@masp/shared"
import type { ConnectorCalls } from "../services/calls.js"
import type { ConnectorFind } from "../services/find.js"
import type { AuthService } from "../services/auth.js"
import type { ConnectorService, ShareActor } from "../services/catalog.js"
import type { GlobalSecretService } from "../services/globalSecrets.js"

// LLD 15 §6.2. One route takes a share: from an Agent through its own host's adapter credential with the Agent's bound
// identity, or from the owner. Its body is a name and a scope (and, in the second step, the values of the variables the
// entry names): there is no route by which anyone sends MainSpace a command line or a URL to run. Every other route is
// the owner's, and none returns a credential value. Access is decided here for the share and in server.ts for the rest.

const PERIODS: Record<string, number> = { "1h": 3_600_000, "24h": 24 * 3_600_000, "7d": 7 * 24 * 3_600_000, "30d": 30 * 24 * 3_600_000 }
const STATUS: Record<string, ContentfulStatusCode> = { NOT_REGISTERED: 404, SHARE_LIMIT: 429, HOST_FILES_UNREADABLE: 503, CONNECTOR_UNAVAILABLE: 502 }
const OUTCOME: Record<string, ContentfulStatusCode> = { NOT_FOUND: 404, RETIRED: 409, VALIDATION: 400 }

export function connectorsRoutes(catalog: ConnectorService, auth: AuthService, calls?: ConnectorCalls, finder?: ConnectorFind, shareNotices = true, globals?: GlobalSecretService): Hono {
  const r = new Hono()
  const done = (c: { json: (body: unknown, status?: ContentfulStatusCode) => Response }, outcome: string | object) =>
    typeof outcome === "string" && outcome !== "ok" ? c.json({ error: outcome }, OUTCOME[outcome] ?? 409) : c.json(typeof outcome === "string" ? { ok: true } : outcome)

  r.post("/share", async (c) => {
    const who = auth.identify(c.req.raw)
    const parsed = ConnectorShareRequest.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: "VALIDATION", issues: parsed.error.issues }, 400)
    const { platform, via: _via, ...request } = parsed.data
    let actor: ShareActor | undefined
    if (who?.kind === "human") {
      const from = Platform.safeParse(platform)
      if (!from.success || request.env_values) return c.json({ error: "VALIDATION", issues: [{ path: ["platform"] }] }, 400)
      actor = { kind: "owner", platform: from.data }
    } else {
      // The Agent is the one its host's adapter is bound to; nothing in the body names the sharer.
      const bound = auth.adapterAgent(c.req.raw)
      actor = catalog.actorOf(bound.actor.agentID)
      if (!actor || actor.kind !== "agent" || actor.agent.platform !== bound.platform) return c.json({ error: "FORBIDDEN" }, 403)
      if (parsed.data.via === "port") actor = { ...actor, via: "port" }
    }
    const outcome = await catalog.share(actor, request)
    if (outcome.status === "refused") return c.json({ error: outcome.error, ...(outcome.hint ? { hint: outcome.hint } : {}), ...(outcome.failed ? { failed: outcome.failed } : {}), ...(outcome.name ? { name: outcome.name } : {}) }, STATUS[outcome.error] ?? 409)
    return c.json(outcome)
  })

  // §6.4: one tool call by the Agent its own host's adapter is bound to (the operation behind masp_tool_call). The owner
  // has no call route: connectors are used by Agents.
  r.post("/call", async (c) => {
    if (!calls) return c.json({ error: "NOT_ENABLED" }, 404)
    // LLD 16 §7.4: a Port's own key stands for its thread here, for read-only tools.
    const port = auth.port(c.req.raw)
    const bound = port ? undefined : auth.adapterAgent(c.req.raw)
    const parsed = ConnectorCallRequest.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: "VALIDATION", issues: parsed.error.issues }, 400)
    const actor = catalog.actorOf(port ? port.agentID : bound!.actor.agentID)
    if (!actor || actor.kind !== "agent" || (bound && actor.agent.platform !== bound.platform)) return c.json({ error: "FORBIDDEN" }, 403)
    const outcome = await calls.call(actor.agent, parsed.data, port ? "port" : undefined)
    if (outcome.status === "ok") return c.json(outcome.result)
    const status = outcome.error === "CONNECTOR_NOT_AVAILABLE" || outcome.error === "TOOL_NOT_FOUND" ? 404 : outcome.error === "INVALID_ARGUMENTS" ? 400 : outcome.error === "TOOL_NOT_ALLOWED" || outcome.error === "RESTRICTED_BY_USER" ? 403 : outcome.error === "TOOL_TIMEOUT" ? 504 : 502
    return c.json({ error: outcome.error, ...(outcome.hint ? { hint: outcome.hint } : {}), ...(outcome.issues ? { issues: outcome.issues } : {}) }, status)
  })

  // §6.1: the operation behind masp_tool_find, for the Agent its own host's adapter is bound to. Starts no connector.
  r.post("/find", async (c) => {
    if (!finder) return c.json({ error: "NOT_ENABLED" }, 404)
    const port = auth.port(c.req.raw)
    const bound = port ? undefined : auth.adapterAgent(c.req.raw)
    const parsed = CONNECTOR_TOOLS.masp_tool_find.input.omit({ agent_id: true }).strict().safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: "VALIDATION", issues: parsed.error.issues }, 400)
    const actor = catalog.actorOf(port ? port.agentID : bound!.actor.agentID)
    if (!actor || actor.kind !== "agent" || (bound && actor.agent.platform !== bound.platform)) return c.json({ error: "FORBIDDEN" }, 403)
    const answer = finder.find(actor.agent, { ...parsed.data, vector: await finder.meaningOf(parsed.data) })
    return "error" in answer ? c.json(answer, 404) : c.json(answer)
  })

  // §8.1: the shares of one host's Agents, for that host's adapter to raise the user's local notice. MASP_SHARE_NOTICE=off: none.
  r.get("/notices", (c) => {
    const platform = Platform.safeParse(c.req.query("platform"))
    if (!platform.success) return c.json({ error: "VALIDATION", issues: [{ path: ["platform"] }] }, 400)
    // LLD 15 §9.1: a global secret put by one of the platform's Agents is announced the same way (action "secret").
    return c.json(shareNotices ? { shares: [...catalog.notices(platform.data).shares, ...(globals?.notices(platform.data) ?? [])] } : { shares: [] })
  })

  r.get("/", (c) => c.json(catalog.list()))
  r.get("/shares", (c) => {
    const period = PERIODS[c.req.query("since") ?? "7d"]
    return period === undefined ? c.json({ error: "VALIDATION", issues: [{ path: ["since"] }] }, 400) : c.json(catalog.shares(period))
  })
  r.get("/inventory", (c) => c.json(catalog.inventory()))
  // D16: the user's restrictions. `{connector?, tool?, platform?, space?}` sets one; `{clear: id}` clears it.
  r.get("/restrictions", (c) => c.json(catalog.restrictions()))
  r.put("/restrictions", async (c) => {
    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>
    if (typeof body.clear === "number") return done(c, catalog.unrestrict(body.clear))
    const field = (k: string) => (body[k] === undefined ? undefined : typeof body[k] === "string" && (body[k] as string).length > 0 && (body[k] as string).length <= 1024 ? body[k] as string : null)
    const set = { connector: field("connector"), tool: field("tool"), platform: field("platform"), space: field("space") }
    if (Object.values(set).some((v) => v === null) || Object.values(set).every((v) => v === undefined)) return c.json({ error: "VALIDATION", issues: [{ path: ["connector", "tool", "platform", "space"] }] }, 400)
    if (set.platform !== undefined && !Platform.safeParse(set.platform).success) return c.json({ error: "VALIDATION", issues: [{ path: ["platform"] }] }, 400)
    return c.json(catalog.restrict({ connector: set.connector ?? undefined, tool: set.tool ?? undefined, platform: set.platform ?? undefined, space: set.space ?? undefined }))
  })

  r.post("/:name/off", (c) => done(c, catalog.setBlock(c.req.param("name"), true)))
  r.post("/:name/on", (c) => done(c, catalog.setBlock(c.req.param("name"), false)))
  r.post("/:name/retire", (c) => done(c, catalog.retire(c.req.param("name"))))
  r.post("/:name/restore/:revision", (c) => {
    const revision = Number(c.req.param("revision"))
    return Number.isInteger(revision) && revision > 0 ? done(c, catalog.restore(c.req.param("name"), revision)) : c.json({ error: "VALIDATION", issues: [{ path: ["revision"] }] }, 400)
  })
  // Phase 2 step 2: the owner replaces one sealed value (a rotated key). The value comes in the body and is never
  // answered, logged or put in the ledger; the slot is one path segment, URL-encoded (`env%3AGITHUB_TOKEN`).
  r.put("/:name/credentials/:slot", async (c) => {
    const body = await c.req.json().catch(() => ({})) as { value?: unknown }
    if (typeof body.value !== "string") return c.json({ error: "VALIDATION", issues: [{ path: ["value"] }] }, 400)
    const outcome = await catalog.replaceCredential(c.req.param("name"), c.req.param("slot"), body.value)
    if (typeof outcome === "object") return c.json({ ok: true, ...outcome })
    return c.json({ error: outcome }, outcome === "NOT_FOUND" ? 404 : outcome === "VALIDATION" ? 400 : outcome === "CONNECTOR_UNAVAILABLE" ? 502 : 409)
  })
  // The set is one path segment, URL-encoded: `host%2Fcodex`, `space%2F<key>`.
  r.put("/:name/override/:scope", async (c) => {
    const body = await c.req.json().catch(() => ({})) as { off?: unknown; from_platform?: unknown; from_name?: unknown }
    // D15: another definition, read from a host's own entry (never a command line or URL).
    if (body.from_platform !== undefined || body.from_name !== undefined) {
      const platform = Platform.safeParse(body.from_platform)
      if (!platform.success || typeof body.from_name !== "string" || body.from_name.length === 0) return c.json({ error: "VALIDATION", issues: [{ path: ["from_platform", "from_name"] }] }, 400)
      const outcome = await catalog.overrideWith(c.req.param("name"), c.req.param("scope"), { platform: platform.data, name: body.from_name })
      return outcome === "ok" ? c.json({ ok: true }) : c.json({ error: outcome }, outcome === "NOT_FOUND" || outcome === "NOT_REGISTERED" ? 404 : outcome === "VALIDATION" ? 400 : outcome === "CONNECTOR_UNAVAILABLE" ? 502 : 409)
    }
    if (typeof body.off !== "boolean") return c.json({ error: "VALIDATION", issues: [{ path: ["off"] }] }, 400)
    return done(c, catalog.override(c.req.param("name"), c.req.param("scope"), body.off))
  })
  r.patch("/:name", async (c) => {
    const body = await c.req.json().catch(() => ({})) as { category?: unknown; ceiling?: unknown }
    const category = typeof body.category === "string" && /^[a-z]{1,20}$/.test(body.category) ? body.category : undefined
    const ceiling = body.ceiling === null || typeof body.ceiling === "string" ? body.ceiling : undefined
    if ((body.category !== undefined && category === undefined) || (body.ceiling !== undefined && ceiling === undefined) || (category === undefined && ceiling === undefined)) return c.json({ error: "VALIDATION", issues: [{ path: ["category", "ceiling"] }] }, 400)
    return done(c, catalog.patch(c.req.param("name"), { ...(category !== undefined ? { category } : {}), ...(ceiling !== undefined ? { ceiling } : {}) }))
  })

  return r
}
